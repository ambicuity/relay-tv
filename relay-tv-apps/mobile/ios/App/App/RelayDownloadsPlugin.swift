import Foundation
import Capacitor

/// Offline downloads on iOS (same JavaScript API as the Android RelayDownloads plugin). Bytes go
/// from the provider straight to Documents/Relay TV (visible in the Files app); progress,
/// completion and errors arrive as events. Finished files play through Capacitor's file URL, whose
/// iOS handler serves byte ranges correctly.
@objc(RelayDownloadsPlugin)
public class RelayDownloadsPlugin: CAPPlugin, CAPBridgedPlugin, URLSessionDataDelegate {
    public let identifier = "RelayDownloadsPlugin"
    public let jsName = "RelayDownloads"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stat", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playUrl", returnType: CAPPluginReturnPromise)
    ]

    private struct Job {
        let id: String
        let location: URL
        var handle: FileHandle?
        var received: Int64
        var total: Int64
        var lastEvent: Date
        var lastBytes: Int64
    }
    private static let progressInterval: TimeInterval = 0.5
    private static let folderName = "Relay TV"
    private var session: URLSession?
    private var jobs: [Int: Job] = [:]          // task identifier -> job
    private var tasks: [String: URLSessionDataTask] = [:]
    private let lock = NSLock()

    private func downloadsDir() throws -> URL {
        let docs = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = docs.appendingPathComponent(RelayDownloadsPlugin.folderName, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        // Videos can be downloaded again, so they must not fill the user's iCloud backup.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        do { try dir.setResourceValues(values) } catch {
            // On a full disk this can fail; deleting downloads must still work then.
            CAPLog.print("[relay-downloads] backup exclusion failed: \(error.localizedDescription)")
        }
        return dir
    }

    private static func sanitize(_ text: String) -> String {
        let bad = CharacterSet(charactersIn: "\\/:*?\"<>|").union(.controlCharacters)
        let cleaned = text.components(separatedBy: bad).joined(separator: " ").split(separator: " ").joined(separator: " ")
        let trimmed = String(cleaned.prefix(120)).trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? "Download" : trimmed
    }

    private func fileURL(_ location: String) -> URL? {
        guard location.hasPrefix("file:"), let root = try? downloadsDir() else { return nil }
        return RelayDownloadsPlugin.resolve(path: String(location.dropFirst(5)), root: root)
    }

    /// iOS moves the app's container to a new path on every update and device restore, so a saved
    /// absolute path goes stale. Only the part below Documents/Relay TV is trusted; it is resolved
    /// against today's folder, and anything that would leave that folder is refused.
    static func resolve(path: String, root: URL) -> URL? {
        guard let marker = path.range(of: "/Documents/\(folderName)/") else { return nil }
        let base = root.standardizedFileURL.path + "/"
        let url = root.appendingPathComponent(String(path[marker.upperBound...])).standardizedFileURL
        return url.path.hasPrefix(base) && url.path.count > base.count ? url : nil
    }

    private func sizeOf(_ url: URL) -> Int64 {
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        return (attrs?[.size] as? NSNumber)?.int64Value ?? -1
    }

    @objc func prepare(_ call: CAPPluginCall) {
        let dest = call.getObject("dest") ?? [:]
        let name = RelayDownloadsPlugin.sanitize(dest["name"] as? String ?? "Download.mp4")
        let subdir = (dest["subdir"] as? String).map(RelayDownloadsPlugin.sanitize) ?? ""
        do {
            var dir = try downloadsDir()
            if !subdir.isEmpty {
                dir = dir.appendingPathComponent(subdir, isDirectory: true)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            }
            var target = dir.appendingPathComponent(name)
            let stem = target.deletingPathExtension().lastPathComponent, ext = target.pathExtension
            var n = 2
            while FileManager.default.fileExists(atPath: target.path) {
                target = dir.appendingPathComponent("\(stem) (\(n))" + (ext.isEmpty ? "" : ".\(ext)"))
                n += 1
            }
            call.resolve(["location": "file:" + target.path])
        } catch {
            call.reject("The download file cannot be created.")
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let urlString = call.getString("url"), let url = URL(string: urlString),
              let location = call.getString("location"), let file = fileURL(location),
              url.scheme == "http" || url.scheme == "https" else {
            call.reject("Bad download request.")
            return
        }
        let offset = max(0, sizeOf(file))
        var request = URLRequest(url: url, timeoutInterval: 60)
        for (key, value) in call.getObject("headers") ?? [:] { if let v = value as? String { request.setValue(v, forHTTPHeaderField: key) } }
        if offset > 0 { request.setValue("bytes=\(offset)-", forHTTPHeaderField: "Range") }
        lock.lock()
        if session == nil { session = URLSession(configuration: .default, delegate: self, delegateQueue: nil) }
        let task = session!.dataTask(with: request)
        jobs[task.taskIdentifier] = Job(id: id, location: file, handle: nil, received: offset, total: -1, lastEvent: Date(), lastBytes: offset)
        tasks[id] = task
        lock.unlock()
        task.resume()
        call.resolve()
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        lock.lock(); defer { lock.unlock() }
        guard var job = jobs[dataTask.taskIdentifier], let http = response as? HTTPURLResponse else { completionHandler(.cancel); return }
        if http.statusCode == 416 && job.received > 0 {
            finish(job); drop(dataTask, job); completionHandler(.cancel); return
        }
        guard http.statusCode == 200 || http.statusCode == 206 else {
            fail(job, "The provider answered HTTP \(http.statusCode).", status: http.statusCode, permanent: [401, 403, 404].contains(http.statusCode))
            drop(dataTask, job); completionHandler(.cancel); return
        }
        if http.statusCode == 200 { job.received = 0; FileManager.default.createFile(atPath: job.location.path, contents: nil) }
        if !FileManager.default.fileExists(atPath: job.location.path) { FileManager.default.createFile(atPath: job.location.path, contents: nil) }
        job.handle = try? FileHandle(forWritingTo: job.location)
        if http.statusCode == 200 { try? job.handle?.truncate(atOffset: 0) }
        _ = try? job.handle?.seekToEnd()
        let length = response.expectedContentLength
        job.total = length >= 0 ? job.received + length : -1
        jobs[dataTask.taskIdentifier] = job
        guard job.handle != nil else {
            fail(job, "The download file cannot be written.", status: 0, permanent: true)
            drop(dataTask, job); completionHandler(.cancel); return
        }
        completionHandler(.allow)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock(); defer { lock.unlock() }
        guard var job = jobs[dataTask.taskIdentifier], let handle = job.handle else { return }
        do {
            try handle.write(contentsOf: data)
        } catch {
            // Usually a full disk. The partial file stays, so Resume continues once there is space.
            fail(job, "Not enough space to save the download.", status: 0, permanent: true)
            drop(dataTask, job); try? handle.close(); dataTask.cancel(); return
        }
        job.received += Int64(data.count)
        let now = Date()
        let elapsed = now.timeIntervalSince(job.lastEvent)
        if elapsed >= RelayDownloadsPlugin.progressInterval {
            let speed = Int64(Double(job.received - job.lastBytes) / elapsed)
            notifyListeners("downloadProgress", data: ["id": job.id, "received": job.received, "total": job.total, "speed": speed])
            job.lastEvent = now; job.lastBytes = job.received
        }
        jobs[dataTask.taskIdentifier] = job
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); defer { lock.unlock() }
        guard let job = jobs[task.taskIdentifier] else { return }
        drop(task, job)
        try? job.handle?.close()
        if let error = error as NSError? {
            if error.code != NSURLErrorCancelled { fail(job, "Could not reach the provider (\(error.code)).", status: 0, permanent: false) }
            return
        }
        if job.total >= 0 && job.received < job.total { fail(job, "The connection ended before the download finished.", status: 0, permanent: false); return }
        finish(job)
    }

    /// Forgets a task (the lock is held). A newer task for the same download is left alone.
    private func drop(_ task: URLSessionTask, _ job: Job) {
        jobs[task.taskIdentifier] = nil
        if tasks[job.id] === task { tasks[job.id] = nil }
    }

    private func finish(_ job: Job) {
        notifyListeners("downloadDone", data: ["id": job.id, "location": "file:" + job.location.path, "size": max(job.received, sizeOf(job.location))])
    }

    private func fail(_ job: Job, _ message: String, status: Int, permanent: Bool) {
        notifyListeners("downloadError", data: ["id": job.id, "message": message, "status": status, "permanent": permanent])
    }

    @objc func cancel(_ call: CAPPluginCall) {
        lock.lock()
        let task = tasks.removeValue(forKey: call.getString("id") ?? "")
        lock.unlock()
        task?.cancel()
        call.resolve()
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let file = fileURL(call.getString("location") ?? ""), let dir = try? downloadsDir() else { call.resolve(); return }
        // Only files inside the app's Relay TV folder are deleted.
        let path = file.standardizedFileURL.path
        if path.hasPrefix(dir.standardizedFileURL.path + "/") {
            try? FileManager.default.removeItem(at: file)
            let parent = file.deletingLastPathComponent()
            if parent.standardizedFileURL.path != dir.standardizedFileURL.path, (try? FileManager.default.contentsOfDirectory(atPath: parent.path))?.isEmpty == true {
                try? FileManager.default.removeItem(at: parent)
            }
        }
        call.resolve()
    }

    @objc func stat(_ call: CAPPluginCall) {
        guard let file = fileURL(call.getString("location") ?? "") else { call.resolve(["size": -1]); return }
        call.resolve(["size": sizeOf(file)])
    }

    @objc func info(_ call: CAPPluginCall) {
        var free: Int64 = -1
        if let dir = try? downloadsDir(), let values = try? dir.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]), let capacity = values.volumeAvailableCapacityForImportantUsage {
            free = capacity
        }
        call.resolve(["defaultLabel": "Files ▸ On My iPhone ▸ Relay TV", "defaultPath": (try? downloadsDir().path) ?? "", "free": free, "canPickFolder": false])
    }

    @objc func playUrl(_ call: CAPPluginCall) {
        guard let file = fileURL(call.getString("location") ?? ""), sizeOf(file) >= 0 else { call.reject("The downloaded file is missing."); return }
        // The web layer converts this with Capacitor.convertFileSrc (range-capable on iOS).
        call.resolve(["path": file.path])
    }
}
