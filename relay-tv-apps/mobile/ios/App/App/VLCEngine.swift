import AVFoundation
import MobileVLCKit
import UIKit

/// VLC's own messages name the address it opens, which holds the viewer's login: they go nowhere.
private final class Silence: NSObject, VLCLogging {
    var level: VLCLogLevel = .error
    func handleMessage(_ message: String, logLevel level: VLCLogLevel, context: VLCLogContext?) {}
}

/// One opened video in VLC. Reports to the page as events { type, … } (shell/native-video.js). Main thread only.
final class VLCEngine: NSObject, VLCMediaPlayerDelegate {
    struct Source { let url: URL, isLive: Bool, userAgent: String, bufferSeconds: Int, start: Double }

    private static let offTrack = -1 // VLC's "no track"
    private static let hundredPercent: Int32 = 100
    private static let seekTolerance = 1500 // ms
    private static let seekDeadline: TimeInterval = 3
    private static let releaseDelay: TimeInterval = 1
    private static let isQuiet: Bool = { VLCLibrary.shared().loggers = [Silence()]; return true }()

    private let player = VLCMediaPlayer()
    private let stage: VideoStage
    private let report: ([String: Any]) -> Void
    private let isLive: Bool
    private var isReady = false, isClosed = false, wantsPlay = true, hasEnded = false
    private var volume: Int32 = 100
    private var knownTracks = ""
    private var rate: Float = 1
    private var seekTarget: Int?
    private var seekEnd: DispatchWorkItem?
    private var chosenText = VLCEngine.offTrack
    private var aspectText: UnsafeMutablePointer<CChar>?

    init(_ source: Source, stage: VideoStage, report: @escaping ([String: Any]) -> Void) {
        self.stage = stage
        self.report = report
        isLive = source.isLive
        super.init()
        _ = Self.isQuiet
        Self.takeSound()
        let media = VLCMedia(url: source.url)
        media.addOption(":http-user-agent=\(source.userAgent)")
        media.addOption(":network-caching=\(max(1, source.bufferSeconds) * 1000)")
        if source.start > 0 { media.addOption(":start-time=\(source.start)") }
        player.media = media
        player.delegate = self
        player.drawable = stage.surface
        stage.onResize = { [weak self] size in self?.stretch(to: size) }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
        center.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    }

    func play() {
        wantsPlay = true
        Self.takeSound() // a call may have ended our turn
        if hasEnded { hasEnded = false; player.stop() }
        player.play()
    }
    func pause() { wantsPlay = false; if player.canPause || isReady { player.pause() } }
    func seek(to seconds: Double) {
        seekTarget = Int(seconds * 1000)
        if hasEnded { play() }
        player.time = VLCTime(int: Int32(clamping: Int(seconds * 1000)))
        // Paused, or in a file that cannot jump, VLC may never name the new time.
        seekEnd?.cancel()
        let end = DispatchWorkItem { [weak self] in self?.finishSeek(isLate: true) }
        seekEnd = end
        DispatchQueue.main.asyncAfter(deadline: .now() + (wantsPlay ? Self.seekDeadline : 0.3), execute: end)
    }
    private func finishSeek(isLate: Bool) {
        guard !isClosed, let target = seekTarget else { return }
        seekTarget = nil
        seekEnd?.cancel()
        // While paused the clock may still show the old place although the jump is made.
        let at = isLate && !wantsPlay && player.isSeekable ? target : Int(player.time.intValue)
        report(["type": "seeked", "position": Double(at) / 1000])
    }
    func setRate(_ rate: Float) { self.rate = rate; player.rate = rate }
    func setVolume(_ value: Double) { volume = Int32(value * Double(Self.hundredPercent)); player.audio?.volume = volume }
    func selectAudio(_ id: String) { if let index = Int32(id) { player.currentAudioTrackIndex = index } }
    func selectText(_ id: String) { chosenText = Int(id) ?? Self.offTrack; player.currentVideoSubTitleIndex = Int32(chosenText) }

    func close() {
        isClosed = true
        NotificationCenter.default.removeObserver(self)
        player.delegate = nil
        seekEnd?.cancel()
        player.stop()
        player.drawable = nil
        // Letting go of a player waits for its threads, which a stalled stream can hold up: not on this thread.
        let last = player
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Self.releaseDelay) { withExtendedLifetime(last) {} }
        UIApplication.shared.isIdleTimerDisabled = false
        free(aspectText)
        aspectText = nil
    }

    private static func takeSound() {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
            try AVAudioSession.sharedInstance().setActive(true)
        } catch { NSLog("[relay-video] sound: \(error.localizedDescription)") }
    }
    /// Nothing plays any more: music from another app may go on.
    static func giveSoundBack() {
        DispatchQueue.global(qos: .utility).async { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) } // refused while something still plays: fine
    }

    // MARK: - VLCMediaPlayerDelegate

    func mediaPlayerStateChanged(_ notification: Notification) {
        guard !isClosed else { return }
        switch player.state {
        case .playing: becameReady(); report(["type": "playing"])
        case .buffering: if isReady, wantsPlay, !player.isPlaying { report(["type": "waiting"]) }
        case .esAdded: tracksChanged()
        case .error: report(["type": "failed", "message": "VLC could not open it"])
        case .ended:
            if isReady { hasEnded = true; report(["type": "ended"]) } else { report(["type": "failed", "message": "VLC found nothing to play"]) }
        default: break
        }
        UIApplication.shared.isIdleTimerDisabled = player.isPlaying
    }

    func mediaPlayerTimeChanged(_ notification: Notification) {
        guard !isClosed else { return }
        becameReady()
        sizeChanged()
        tracksChanged()
        let now = Int(player.time.intValue)
        if let target = seekTarget {
            // VLC says nothing when a jump is done: it is, once time runs near the target.
            guard abs(now - target) < Self.seekTolerance || player.isPlaying && now > target && now - target < Self.seekTolerance * 4 else { return }
            finishSeek(isLate: false)
        }
        report(["type": "time", "position": Double(now) / 1000, "duration": duration, "buffered": 0])
    }

    private var duration: Double { isLive ? 0 : Double(player.media?.length.intValue ?? 0) / 1000 }

    private func becameReady() {
        guard !isReady, player.isPlaying else { return }
        isReady = true
        player.audio?.volume = volume
        if rate != 1 { player.rate = rate }
        report(["type": "ready", "position": Double(player.time.intValue) / 1000, "duration": duration])
        if !wantsPlay { player.pause() }
    }

    private func sizeChanged() {
        let size = player.videoSize
        guard size.width > 0, size.height > 0 else { return }
        let aspect = size.width * pixelShape / size.height
        guard stage.aspect != aspect else { return }
        stage.aspect = aspect
        report(["type": "size", "width": size.width, "height": size.height])
    }

    private var trackDetails: [[String: Any]] { (player.media?.tracksInformation as? [[String: Any]]) ?? [] }
    private var languages: [Int: String] {
        let known = trackDetails.compactMap { track -> (Int, String)? in
            guard let id = (track[VLCMediaTracksInformationId] as? NSNumber)?.intValue, let language = track[VLCMediaTracksInformationLanguage] as? String, language != "und" else { return nil }
            return (id, language)
        }
        return Dictionary(known) { first, _ in first }
    }

    /// Broadcast pictures often have pixels that are not square: 720×576 shown as 16:9.
    private var pixelShape: CGFloat {
        guard let video = trackDetails.first(where: { $0[VLCMediaTracksInformationType] as? String == VLCMediaTracksInformationTypeVideo }),
              let across = (video[VLCMediaTracksInformationSourceAspectRatio] as? NSNumber)?.doubleValue, across > 0,
              let down = (video[VLCMediaTracksInformationSourceAspectRatioDenominator] as? NSNumber)?.doubleValue, down > 0 else { return 1 }
        return CGFloat(across / down)
    }

    /// VLC keeps the picture's shape by itself; only "stretch" has to override it.
    private func stretch(to size: CGSize) {
        free(aspectText)
        aspectText = stage.stretches ? strdup("\(Int(size.width)):\(Int(size.height))") : nil
        player.videoAspectRatio = aspectText
    }

    private func tracksChanged() {
        let audio = Self.list(player.audioTrackNames, player.audioTrackIndexes, selected: Int(player.currentAudioTrackIndex), languages)
        let text = Self.list(player.videoSubTitlesNames, player.videoSubTitlesIndexes, selected: chosenText, languages)
        let key = (audio + text).map { "\($0["id"] ?? "")\($0["label"] ?? "")\($0["selected"] ?? "")" }.joined(separator: "|")
        // Subtitles start off, as in the page's own player; the viewer or the page chooses one.
        if player.currentVideoSubTitleIndex != Int32(chosenText) { player.currentVideoSubTitleIndex = Int32(chosenText) }
        guard key != knownTracks else { return }
        knownTracks = key
        report(["type": "tracks", "audio": audio, "text": text])
    }

    private static func list(_ names: [Any]?, _ indexes: [Any]?, selected: Int, _ languages: [Int: String]) -> [[String: Any]] {
        zip(names ?? [], indexes ?? []).compactMap { name, index in
            guard let id = (index as? NSNumber)?.intValue, id != offTrack else { return nil }
            // VLC names a track without a title "Track 1 - [English]".
            let label = (name as? String ?? "").replacingOccurrences(of: #"^Track \d+ - \[(.+)\]$"#, with: "$1", options: .regularExpression)
            return ["id": String(id), "label": label, "language": languages[id] ?? "", "selected": id == selected]
        }
    }

    // MARK: - calls and headphones

    @objc private func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
        DispatchQueue.main.async { self.pausedBySystem() }
    }

    @objc private func routeChanged(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt, AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        DispatchQueue.main.async { self.pausedBySystem() }
    }

    private func pausedBySystem() {
        guard !isClosed, wantsPlay else { return }
        pause()
        report(["type": "paused", "position": Double(player.time.intValue) / 1000])
    }
}
