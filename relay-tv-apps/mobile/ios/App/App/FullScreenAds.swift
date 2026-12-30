import Capacitor
import GoogleMobileAds

/// Loads full-screen ads ahead of time and shows one at a time. Everything runs on the main thread.
final class FullScreenAds: NSObject, FullScreenContentDelegate {
    enum Kind { case open, pause }
    private struct Loaded { let ad: FullScreenPresentingAd, at = Date() }
    private static let freshFor: TimeInterval = 55 * 60, openFreshFor: TimeInterval = 4 * 3600, retryAfter: TimeInterval = 90, rewardedWait: TimeInterval = 5

    private var ready: [AdUnit: Loaded] = [:], loading = Set<AdUnit>(), resting = Set<AdUnit>()
    private var closed: (() -> Void)?
    private var showing: FullScreenPresentingAd? // Google keeps no reference of its own to an ad on screen
    private var waiting = 0 // counts requests; an older one gives up

    private let shown: () -> Void
    /// `shown` is called as an ad appears, before anyone can leave it.
    init(shown: @escaping () -> Void) { self.shown = shown }

    func prepare() { [.interstitial, .open, .rewarded].forEach(load) }

    private func isFresh(_ unit: AdUnit) -> Bool {
        guard let one = ready[unit] else { return false }
        return Date().timeIntervalSince(one.at) < (unit == .open ? Self.openFreshFor : Self.freshFor)
    }
    private func load(_ unit: AdUnit) {
        guard !isFresh(unit), !loading.contains(unit), !resting.contains(unit) else { return }
        loading.insert(unit)
        let done: (FullScreenPresentingAd?, Error?) -> Void = { [weak self] ad, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.loading.remove(unit)
                if let ad { self.ready[unit] = Loaded(ad: ad); return }
                CAPLog.print("[relay-ads] no", unit.rawValue, "ad:", error?.localizedDescription ?? "")
                self.resting.insert(unit)
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.retryAfter) { [weak self] in self?.resting.remove(unit); self?.load(unit) }
            }
        }
        switch unit {
        case .interstitial: InterstitialAd.load(with: unit.id, request: Request()) { done($0, $1) }
        case .open: AppOpenAd.load(with: unit.id, request: Request()) { done($0, $1) }
        case .rewarded: RewardedAd.load(with: unit.id, request: Request()) { done($0, $1) }
        case .banner: loading.remove(unit)
        }
    }
    private func take(_ unit: AdUnit) -> FullScreenPresentingAd? {
        let one = isFresh(unit) ? ready[unit]?.ad : nil
        ready[unit] = nil
        return one
    }

    /// `done(true)` once the ad was closed; `done(false)` when none was ready within `wait` seconds.
    func show(_ kind: Kind, from screen: UIViewController, wait: TimeInterval, done: @escaping (Bool) -> Void) {
        let unit: AdUnit = kind == .open ? .open : .interstitial
        waiting += 1
        whenReady(unit, within: wait, turn: waiting) { [weak self] isReady in
            guard let self, isReady else { done(false); return }
            self.showNow(unit, from: screen, done: done)
        }
    }
    func cancelWaiting() { waiting += 1 }

    private func whenReady(_ unit: AdUnit, within wait: TimeInterval, turn: Int, then: @escaping (Bool) -> Void) {
        if turn != waiting { then(false); return }
        if isFresh(unit) { then(true); return }
        load(unit)
        guard wait > 0, loading.contains(unit) else { then(false); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.whenReady(unit, within: wait - 0.25, turn: turn, then: then) }
    }
    private func showNow(_ unit: AdUnit, from screen: UIViewController, done: @escaping (Bool) -> Void) {
        guard canPresent(on: screen), let ad = take(unit) else { done(false); return }
        present(ad) { done(true) }
        switch ad {
        case let ad as InterstitialAd: ad.present(from: screen)
        case let ad as AppOpenAd: ad.present(from: screen)
        default: finish()
        }
    }
    func showRewarded(from screen: UIViewController, done: @escaping (Result<Bool, Error>) -> Void) {
        waiting += 1
        whenReady(.rewarded, within: Self.rewardedWait, turn: waiting) { [weak self] _ in
            guard let self, self.canPresent(on: screen), let ad = self.take(.rewarded) as? RewardedAd else {
                done(.failure(NSError(domain: "RelayAds", code: 1, userInfo: [NSLocalizedDescriptionKey: "No video is ready."])))
                return
            }
            var isEarned = false
            self.present(ad) { done(.success(isEarned)) }
            ad.present(from: screen) { isEarned = true }
        }
    }
    private func canPresent(on screen: UIViewController) -> Bool { closed == nil && screen.presentedViewController == nil && UIApplication.shared.applicationState == .active }
    private func present(_ ad: FullScreenPresentingAd, then: @escaping () -> Void) { closed = then; showing = ad; ad.fullScreenContentDelegate = self }
    private func finish() { let then = closed; closed = nil; showing = nil; then?(); prepare() }

    func adWillPresentFullScreenContent(_ ad: FullScreenPresentingAd) { shown() }
    func adDidDismissFullScreenContent(_ ad: FullScreenPresentingAd) { finish() }
    func ad(_ ad: FullScreenPresentingAd, didFailToPresentFullScreenContentWithError error: Error) {
        CAPLog.print("[relay-ads] could not show the ad:", error.localizedDescription)
        finish()
    }
}
