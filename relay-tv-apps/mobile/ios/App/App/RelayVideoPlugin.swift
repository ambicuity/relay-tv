import Capacitor
import WebKit

/// The second video engine on iPhone (shell/native-video.js): VLC behind the page. One video at a time; every
/// call carries the page's id for it, so late calls for a closed one do nothing.
@objc(RelayVideoPlugin)
final class RelayVideoPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RelayVideoPlugin"
    let jsName = "RelayVideo"
    let pluginMethods: [CAPPluginMethod] = ["open", "close", "play", "pause", "seek", "setRate", "setVolume", "selectAudio", "selectText", "place"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private static let defaultAgent = "RelayTV/2.0"
    private static let filePath = "/_capacitor_file_"
    private static let soundDelay: TimeInterval = 1

    private var engine: VLCEngine?
    private var stage: VideoStage?
    private var openId = 0
    private var navigation: NSKeyValueObservation?

    override func load() {
        // A reloaded page has forgotten its video.
        DispatchQueue.main.async { self.navigation = self.webView?.observe(\.isLoading, options: [.new]) { [weak self] _, change in if change.newValue == true { self?.closeNow() } } }
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let url = Self.playable(call.getString("url") ?? "") else { call.reject("This address cannot be played."); return }
        let id = call.getInt("id") ?? 0, wanted = call.getString("userAgent") ?? ""
        let isHeaderText = !wanted.isEmpty && wanted.count <= 200 && wanted.unicodeScalars.allSatisfy { (0x20...0x7e).contains($0.value) }
        let source = VLCEngine.Source(url: url, isLive: call.getBool("live") ?? false, userAgent: isHeaderText ? wanted : Self.defaultAgent, bufferSeconds: call.getInt("buffer") ?? 4, start: call.getDouble("position") ?? 0)
        DispatchQueue.main.async {
            self.closeNow()
            guard let web = self.webView else { call.reject("The app is closing."); return }
            self.openId = id
            let stage = VideoStage(behind: web)
            self.stage = stage
            self.engine = VLCEngine(source, stage: stage) { [weak self] event in
                guard let self, self.openId == id else { return }
                self.notifyListeners("video", data: event.merging(["id": id]) { $1 })
            }
            call.resolve()
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        onOpen(call) { _, _ in
            self.closeNow()
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.soundDelay) { if self.engine == nil { VLCEngine.giveSoundBack() } }
        }
    }
    @objc func play(_ call: CAPPluginCall) { onOpen(call) { engine, _ in engine.play() } }
    @objc func pause(_ call: CAPPluginCall) { onOpen(call) { engine, _ in engine.pause() } }
    @objc func seek(_ call: CAPPluginCall) { let at = call.getDouble("position") ?? 0; onOpen(call) { engine, _ in engine.seek(to: max(0, at)) } }
    @objc func setRate(_ call: CAPPluginCall) { let rate = call.getDouble("rate") ?? 1; onOpen(call) { engine, _ in engine.setRate(Float(min(4, max(0.25, rate)))) } }
    @objc func setVolume(_ call: CAPPluginCall) { let volume = call.getDouble("volume") ?? 1; onOpen(call) { engine, _ in engine.setVolume(min(1, max(0, volume))) } }
    @objc func selectAudio(_ call: CAPPluginCall) { let id = call.getString("track") ?? ""; onOpen(call) { engine, _ in engine.selectAudio(id) } }
    @objc func selectText(_ call: CAPPluginCall) { let id = call.getString("track") ?? ""; onOpen(call) { engine, _ in engine.selectText(id) } }

    @objc func place(_ call: CAPPluginCall) {
        let number = { (name: String) in call.getDouble(name) ?? 0 }
        let place = VideoStage.Place(center: CGPoint(x: number("x"), y: number("y")), size: CGSize(width: number("width"), height: number("height")), turn: number("turn"), zoom: call.getDouble("zoom") ?? 1, fit: call.getString("fit") ?? "contain")
        onOpen(call) { _, stage in stage.move(to: place) }
    }

    /// Web addresses, and downloads the page names through Capacitor's file path inside this app's folder.
    static func playable(_ address: String) -> URL? {
        guard let url = URL(string: address), let scheme = url.scheme?.lowercased() else { return nil }
        if scheme == "http" || scheme == "https" { return url }
        guard scheme == "capacitor", url.path.hasPrefix(filePath + "/") else { return nil }
        let file = URL(fileURLWithPath: String(url.path.dropFirst(filePath.count))).resolvingSymlinksInPath().standardizedFileURL
        let home = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().standardizedFileURL.path
        return file.path.hasPrefix(home + "/") ? file : nil
    }

    private func onOpen(_ call: CAPPluginCall, _ work: @escaping (VLCEngine, VideoStage) -> Void) {
        let id = call.getInt("id") ?? 0
        DispatchQueue.main.async {
            if id == self.openId, let engine = self.engine, let stage = self.stage { work(engine, stage) }
            call.resolve()
        }
    }

    private func closeNow() {
        openId = 0
        engine?.close()
        engine = nil
        stage?.remove()
        stage = nil
    }
}
