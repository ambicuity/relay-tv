import AppTrackingTransparency
import Capacitor
import GoogleMobileAds
import UserMessagingPlatform

/// Google's ads on iPhone (rules and timing: shell/ios-ads.js). The banner sits below the page, which leaves
/// room for it; full-screen ads are loaded ahead and shown only when the page asks.
@objc(RelayAdsPlugin)
final class RelayAdsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RelayAdsPlugin"
    let jsName = "RelayAds"
    let pluginMethods: [CAPPluginMethod] = ["start", "showBanner", "hideBanner", "showFull", "cancelFull", "showRewarded", "showChoices"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private var isReady = false
    private var bar: AdBar?
    private lazy var full = FullScreenAds { [weak self] in self?.notifyListeners("shown", data: [:]) }

    // ---- consent, then the SDK ----
    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.isReady { self.answer(call); return }
            let consent = ConsentInformation.shared
            consent.requestConsentInfoUpdate(with: RequestParameters()) { _ in
                // An error leaves the last known answer, which canRequestAds reports.
                guard let screen = self.bridge?.viewController else { call.reject("The app is closing."); return }
                ConsentForm.loadAndPresentIfRequired(from: screen) { _ in
                    guard consent.canRequestAds else { self.answer(call); return }
                    self.askTracking { self.startSdk { self.answer(call) } }
                }
            }
        }
    }
    private func answer(_ call: CAPPluginCall) {
        let consent = ConsentInformation.shared
        call.resolve(["canRequest": isReady && consent.canRequestAds, "hasChoices": consent.privacyOptionsRequirementStatus == .required])
    }
    /// Apple's own question. Refusing it leaves ads that are not based on what someone does elsewhere.
    private func askTracking(then: @escaping () -> Void) {
        guard ATTrackingManager.trackingAuthorizationStatus == .notDetermined, UIApplication.shared.applicationState == .active else { then(); return }
        ATTrackingManager.requestTrackingAuthorization { _ in DispatchQueue.main.async(execute: then) }
    }
    private func startSdk(then: @escaping () -> Void) {
        MobileAds.shared.start { _ in
            DispatchQueue.main.async {
                self.isReady = true
                self.full.prepare()
                then()
            }
        }
    }
    @objc func showChoices(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let screen = self.bridge?.viewController else { call.reject("The app is closing."); return }
            ConsentForm.presentPrivacyOptionsForm(from: screen) { error in if let error { call.reject(error.localizedDescription) } else { call.resolve() } }
        }
    }

    // ---- the banner ----
    @objc func showBanner(_ call: CAPPluginCall) {
        let isDark = call.getBool("isDark") ?? false
        DispatchQueue.main.async {
            guard self.isReady, let screen = self.bridge?.viewController, let page = self.webView else { call.reject("Ads have not started."); return }
            let bar = self.bar ?? AdBar(on: page, screen: screen) { [weak self] height in self?.notifyListeners("banner", data: ["height": Double(height)]) }
            self.bar = bar
            bar.show(isDark: isDark)
            call.resolve()
        }
    }
    @objc func hideBanner(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.bar?.hide(); call.resolve() }
    }

    // ---- full screen ----
    @objc func showFull(_ call: CAPPluginCall) {
        let kind: FullScreenAds.Kind = call.getString("kind") == "open" ? .open : .pause
        let wait = min(10, max(0, (call.getDouble("wait") ?? 0) / 1000))
        DispatchQueue.main.async {
            guard self.isReady, let screen = self.bridge?.viewController else { call.resolve(["shown": false]); return }
            self.full.show(kind, from: screen, wait: wait) { call.resolve(["shown": $0]) }
        }
    }
    /// The person moved on while an ad was still loading: it must not appear over what they opened.
    @objc func cancelFull(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.full.cancelWaiting(); call.resolve() }
    }
    @objc func showRewarded(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.isReady, let screen = self.bridge?.viewController else { call.reject("Ads have not started."); return }
            self.full.showRewarded(from: screen) { result in
                switch result {
                case .success(let earned): call.resolve(["earned": earned])
                case .failure(let error): call.reject(error.localizedDescription)
                }
            }
        }
    }
}

/// The ad unit of each kind. A debug build always uses Google's public test units: tapping one's own real ads
/// gets an AdMob account closed. Release builds read RelayAdUnits from Info.plist.
enum AdUnit: String {
    case banner, interstitial, open, rewarded

    var id: String {
        #if DEBUG
        return test
        #else
        let units = Bundle.main.object(forInfoDictionaryKey: "RelayAdUnits") as? [String: String]
        return units?[rawValue] ?? test
        #endif
    }
    private var test: String {
        switch self {
        case .banner: return "ca-app-pub-3940256099942544/2435281174"
        case .interstitial: return "ca-app-pub-3940256099942544/4411468910"
        case .open: return "ca-app-pub-3940256099942544/5575463023"
        case .rewarded: return "ca-app-pub-3940256099942544/1712485313"
        }
    }
}

/// The strip at the bottom of the screen. It has no height, and the page keeps it all, until an ad arrives.
private final class AdBar: NSObject, BannerViewDelegate {
    private let strip = UIView(), banner: BannerView
    private let report: (CGFloat) -> Void
    private var isShown = false, hasAd = false, isLoaded = false

    init(on page: UIView, screen: UIViewController, report: @escaping (CGFloat) -> Void) {
        self.report = report
        banner = BannerView(adSize: currentOrientationAnchoredAdaptiveBanner(width: page.bounds.width))
        super.init()
        banner.adUnitID = AdUnit.banner.id
        banner.rootViewController = screen
        banner.delegate = self
        strip.isHidden = true
        strip.addSubview(banner)
        // The page is the view controller's own view, so the strip lies inside it, above its content.
        page.addSubview(strip)
        strip.translatesAutoresizingMaskIntoConstraints = false
        banner.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            strip.leadingAnchor.constraint(equalTo: page.leadingAnchor), strip.trailingAnchor.constraint(equalTo: page.trailingAnchor), strip.bottomAnchor.constraint(equalTo: page.bottomAnchor),
            banner.topAnchor.constraint(equalTo: strip.topAnchor), banner.centerXAnchor.constraint(equalTo: strip.centerXAnchor), banner.bottomAnchor.constraint(equalTo: page.safeAreaLayoutGuide.bottomAnchor),
        ])
    }
    func show(isDark: Bool) {
        strip.backgroundColor = isDark ? .black : UIColor(red: 242 / 255, green: 242 / 255, blue: 247 / 255, alpha: 1)
        isShown = true
        if !isLoaded { isLoaded = true; banner.load(Request()) } // AdMob refreshes it from here on
        place()
    }
    func hide() { isShown = false; strip.isHidden = true }
    private func place() {
        guard isShown, hasAd, let page = strip.superview else { return }
        strip.isHidden = false
        page.layoutIfNeeded()
        report(strip.bounds.height)
    }
    func bannerViewDidReceiveAd(_ bannerView: BannerView) { hasAd = true; place() }
    func bannerView(_ bannerView: BannerView, didFailToReceiveAdWithError error: Error) {
        // A failed refresh keeps the ad already shown.
        CAPLog.print("[relay-ads] no banner:", error.localizedDescription)
        if !hasAd { DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in guard let self, !self.hasAd else { return }; self.banner.load(Request()) } }
    }
}
