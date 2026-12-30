import Foundation
import Network

/// A loopback-only HTTP relay between the WebView and the provider, for the two streams WKWebView
/// cannot open by itself (shell/media-proxy.js decides when to use it):
///  - live MPEG-TS, which mpegts.js reads with fetch() and providers serve without CORS headers;
///  - movies on single-connection accounts: AVPlayer probes two bytes and reconnects at once, while
///    the provider still counts the first connection and refuses the second.
/// URLs carry a random secret, so other apps on the device cannot use the relay.
final class RelayMediaProxy: NSObject, URLSessionDataDelegate {
    private final class Exchange {
        let connection: NWConnection
        let sequence: Int
        var request: URLRequest?
        var task: URLSessionDataTask?
        var attempts = 0
        var pendingBytes = 0
        var isPaused = false
        init(_ connection: NWConnection, sequence: Int) { self.connection = connection; self.sequence = sequence }
    }

    private static let busyStatuses: Set<Int> = [406, 429, 503]
    private static let maxAttempts = 12
    private static let retryDelay: DispatchTimeInterval = .milliseconds(400)
    private static let maxHeadBytes = 16 * 1024
    private static let highWater = 2 * 1024 * 1024, lowWater = 512 * 1024
    private static let passedHeaders = ["Content-Type", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag"]

    // Everything below is only touched on this queue.
    private let queue = DispatchQueue(label: "com.relaytv.media-proxy")
    private let secret = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    private var listener: NWListener?
    private var port: NWEndpoint.Port = .any
    private var isRestarting = false
    private var lastSequence = 0
    private var exchanges: [ObjectIdentifier: Exchange] = [:]
    private var waiting: [(String?) -> Void] = []
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.urlCache = nil
        let delegateQueue = OperationQueue()
        delegateQueue.underlyingQueue = queue
        delegateQueue.maxConcurrentOperationCount = 1
        return URLSession(configuration: config, delegate: self, delegateQueue: delegateQueue)
    }()

    /// The base URL, starting the listener if needed. `restart` replaces the listener, whose socket iOS
    /// may reclaim while the app is suspended. The port stays the same, so a loaded movie keeps
    /// working, and open streams are not touched.
    func base(restart: Bool, completion: @escaping (String?) -> Void) {
        queue.async {
            if !restart, let listener = self.listener, listener.state == .ready { completion(self.baseURL(listener)); return }
            self.waiting.append(completion)
            if self.isRestarting { return }
            guard let old = self.listener else { self.listen(); return }
            guard restart else { return } // still starting: its state handler answers
            self.isRestarting = true
            self.listener = nil
            old.stateUpdateHandler = { [weak self] state in
                guard case .cancelled = state, let self = self else { return }
                self.isRestarting = false
                self.listen()
            }
            old.cancel()
        }
    }

    private func baseURL(_ listener: NWListener) -> String? {
        guard let port = listener.port else { return nil }
        return "http://127.0.0.1:\(port.rawValue)/m/\(secret)/"
    }

    private func answer(_ base: String?) {
        let callbacks = waiting
        waiting = []
        callbacks.forEach { $0(base) }
    }

    private func listen() {
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
        guard let listener = try? NWListener(using: parameters) else { listenFailed(); return }
        self.listener = listener
        var wasReady = false
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self = self, let listener = listener, self.listener === listener else { return }
            switch state {
            case .ready:
                wasReady = true
                self.port = listener.port ?? .any
                self.answer(self.baseURL(listener))
            case .failed, .waiting:
                self.listener = nil
                listener.cancel()
                // A working listener that iOS reclaimed gets its port back: a loaded movie points at it.
                if wasReady { self.listen() } else { self.listenFailed() }
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        listener.start(queue: queue)
    }

    /// The previous port may have been taken meanwhile: any free one is the fallback.
    private func listenFailed() {
        if port == .any { answer(nil) } else { port = .any; listen() }
    }

    // MARK: - client side

    private func accept(_ connection: NWConnection) {
        lastSequence += 1
        let exchange = Exchange(connection, sequence: lastSequence)
        exchanges[ObjectIdentifier(exchange)] = exchange
        connection.stateUpdateHandler = { [weak self, weak exchange] state in
            guard let self = self, let exchange = exchange else { return }
            switch state {
            case .failed, .cancelled: self.close(exchange)
            default: break
            }
        }
        connection.start(queue: queue)
        readHead(exchange, Data())
    }

    private func readHead(_ exchange: Exchange, _ soFar: Data) {
        exchange.connection.receive(minimumIncompleteLength: 1, maximumLength: Self.maxHeadBytes) { [weak self, weak exchange] data, _, ended, error in
            guard let self = self, let exchange = exchange else { return }
            let head = soFar + (data ?? Data())
            if let end = head.range(of: Data("\r\n\r\n".utf8)) {
                self.open(exchange, String(decoding: head[..<end.lowerBound], as: UTF8.self))
            } else if ended || error != nil || head.count > Self.maxHeadBytes {
                self.close(exchange)
            } else {
                self.readHead(exchange, head)
            }
        }
    }

    /// The player closing its connection must free the provider's connection at once.
    private func watchForClose(_ exchange: Exchange) {
        exchange.connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [weak self, weak exchange] _, _, ended, error in
            guard let self = self, let exchange = exchange else { return }
            if ended || error != nil { self.close(exchange) } else { self.watchForClose(exchange) }
        }
    }

    private func open(_ exchange: Exchange, _ head: String) {
        let lines = head.components(separatedBy: "\r\n")
        let parts = lines[0].split(separator: " ")
        guard parts.count == 3, parts[0] == "GET" || parts[0] == "HEAD" else { refuse(exchange, "405 Method Not Allowed"); return }
        guard let target = URLComponents(string: "http://127.0.0.1" + parts[1]), target.path.hasPrefix("/m/\(secret)/"),
              let value = target.queryItems?.first(where: { $0.name == "u" })?.value, let url = URL(string: value),
              url.scheme == "http" || url.scheme == "https", url.host != nil else { refuse(exchange, "404 Not Found"); return }
        var request = URLRequest(url: url)
        request.httpMethod = String(parts[0])
        let agent = target.queryItems?.first(where: { $0.name == "a" })?.value ?? ""
        request.setValue(Self.isHeaderText(agent) ? agent : "RelayTV/2.0", forHTTPHeaderField: "User-Agent")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        for line in lines.dropFirst() where line.lowercased().hasPrefix("range:") {
            request.setValue(line.dropFirst(6).trimmingCharacters(in: .whitespaces), forHTTPHeaderField: "Range")
        }
        exchange.request = request
        watchForClose(exchange)
        fetch(exchange)
    }

    /// One line of printable ASCII, so a value from the page cannot add headers.
    static func isHeaderText(_ text: String) -> Bool {
        return !text.isEmpty && text.utf8.count <= 200 && text.utf8.allSatisfy { $0 >= 0x20 && $0 <= 0x7e }
    }

    private func refuse(_ exchange: Exchange, _ status: String) {
        send(exchange, Data("HTTP/1.1 \(status)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8), isLast: true)
    }

    private func send(_ exchange: Exchange, _ data: Data?, isLast: Bool) {
        exchange.connection.send(content: data, contentContext: isLast ? .finalMessage : .defaultMessage, isComplete: isLast,
                                 completion: .contentProcessed { [weak self] error in
            guard let self = self else { return }
            exchange.pendingBytes -= data?.count ?? 0
            if error != nil || isLast { self.close(exchange); return }
            if exchange.isPaused && exchange.pendingBytes < Self.lowWater { exchange.isPaused = false; exchange.task?.resume() }
        })
    }

    private func close(_ exchange: Exchange) {
        guard exchanges.removeValue(forKey: ObjectIdentifier(exchange)) != nil else { return }
        exchange.task?.cancel()
        exchange.task = nil
        exchange.connection.cancel()
    }

    // MARK: - provider side

    private func fetch(_ exchange: Exchange) {
        guard let request = exchange.request, exchanges[ObjectIdentifier(exchange)] != nil else { return }
        exchange.attempts += 1
        let task = session.dataTask(with: request)
        exchange.task = task
        task.resume()
    }

    private func exchange(for task: URLSessionTask) -> Exchange? {
        return exchanges.values.first { $0.task === task }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let exchange = exchange(for: dataTask), let http = response as? HTTPURLResponse else { completionHandler(.cancel); return }
        if Self.busyStatuses.contains(http.statusCode) && exchange.attempts < Self.maxAttempts {
            exchange.task = nil
            completionHandler(.cancel)
            // The player's newest request wins the account's only connection.
            let rivals = exchanges.values.filter { $0 !== exchange && $0.request?.url?.host == exchange.request?.url?.host }
            if rivals.contains(where: { $0.sequence > exchange.sequence }) { close(exchange); return }
            rivals.forEach { close($0) }
            queue.asyncAfter(deadline: .now() + Self.retryDelay) { [weak self] in self?.fetch(exchange) }
            return
        }
        var head = "HTTP/1.1 \(http.statusCode) Relay\r\nConnection: close\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n"
        for name in Self.passedHeaders {
            if let value = http.value(forHTTPHeaderField: name) { head += "\(name): \(value)\r\n" }
        }
        if http.value(forHTTPHeaderField: "Content-Encoding") == nil, let length = http.value(forHTTPHeaderField: "Content-Length") {
            head += "Content-Length: \(length)\r\n"
        }
        send(exchange, Data((head + "\r\n").utf8), isLast: false)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let exchange = exchange(for: dataTask) else { return }
        exchange.pendingBytes += data.count
        send(exchange, data, isLast: false)
        if !exchange.isPaused && exchange.pendingBytes > Self.highWater { exchange.isPaused = true; dataTask.suspend() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let exchange = exchange(for: task) else { return }
        exchange.task = nil
        // A dropped connection (not a clean end) tells the player that the stream broke off.
        if error == nil { send(exchange, nil, isLast: true) } else { close(exchange) }
    }
}
