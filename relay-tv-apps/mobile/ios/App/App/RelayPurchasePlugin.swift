import Capacitor
import StoreKit

/// Relay Pro, the one-time purchase (shell/pro-store.js), its app icons, and Apple's rating question. Apple's signed
/// receipts on the device are the only record of the purchase; the price always comes from the App Store.
@objc(RelayPurchasePlugin)
final class RelayPurchasePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RelayPurchasePlugin"
    let jsName = "RelayPurchase"
    let pluginMethods: [CAPPluginMethod] = ["status", "price", "buy", "restore", "askRating", "setIcon"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    static let productId = "com.relaytv.mobile.removeads"
    /// The same list as shell/pro-looks.js.
    private static let icons = ["Standard", "Blue", "Purple", "Pink", "Sunset", "Green", "Light", "Night"]
    private var updates: Task<Void, Never>?

    override func load() {
        // Purchases approved later (Ask to Buy), made on another device, or refunded.
        updates = Task { [weak self] in
            for await update in Transaction.updates {
                if case .verified(let transaction) = update { await transaction.finish() }
                let isOwned = await Self.isOwned()
                self?.notifyListeners("owned", data: ["owned": isOwned])
            }
        }
    }
    deinit { updates?.cancel() }

    private static func isOwned() async -> Bool {
        for await one in Transaction.currentEntitlements {
            if case .verified(let transaction) = one, transaction.productID == productId, transaction.revocationDate == nil { return true }
        }
        return false
    }

    @objc func status(_ call: CAPPluginCall) {
        Task {
            call.resolve(["owned": await Self.isOwned()]) // kept on the device: answers at once, offline too
        }
    }
    @objc func price(_ call: CAPPluginCall) {
        Task {
            let product = try? await Product.products(for: [Self.productId]).first
            call.resolve(["price": product?.displayPrice ?? ""])
        }
    }
    @objc func buy(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                guard let product = try await Product.products(for: [Self.productId]).first else { call.reject("This purchase is not available in the App Store right now."); return }
                switch try await product.purchase() {
                case .success(.verified(let transaction)):
                    await transaction.finish()
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    call.resolve(["owned": true])
                case .success(.unverified): call.reject("The App Store could not confirm this purchase.")
                case .pending: call.resolve(["isPending": true])
                case .userCancelled: call.resolve([:])
                @unknown default: call.resolve([:])
                }
            } catch { call.reject(error.localizedDescription) }
        }
    }
    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do { try await AppStore.sync() } catch StoreKitError.userCancelled { call.resolve(["isCancelled": true]); return } catch { call.reject(error.localizedDescription); return }
            call.resolve(["owned": await Self.isOwned()])
        }
    }
    /// The icon on the Home Screen: "Standard", or one of the AppIcon-… sets (scripts/build-pro-icons.mjs).
    @objc func setIcon(_ call: CAPPluginCall) {
        // iOS stops changing icons until a restart once it is asked for one that does not exist.
        guard let name = call.getString("name"), Self.icons.contains(name) else { call.reject("Choose one of the icons."); return }
        DispatchQueue.main.async {
            guard UIApplication.shared.supportsAlternateIcons else { call.reject("This device cannot change the icon."); return }
            let file = name == "Standard" ? nil : "AppIcon-" + name
            if UIApplication.shared.alternateIconName == file { call.resolve(); return }
            Self.changeIcon(to: file, triesLeft: 4) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }
    /// iOS answers "temporarily unavailable" (EAGAIN) when it is still busy with icons: tries again shortly.
    private static func changeIcon(to file: String?, triesLeft: Int, done: @escaping (Error?) -> Void) {
        UIApplication.shared.setAlternateIconName(file) { error in
            guard let error = error as NSError?, error.domain == NSPOSIXErrorDomain, error.code == Int(EAGAIN), triesLeft > 1 else { done(error); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { changeIcon(to: file, triesLeft: triesLeft - 1, done: done) }
        }
    }
    /// iOS decides whether the question appears: at most three times a year, and never in TestFlight.
    @objc func askRating(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let scene = self.webView?.window?.windowScene { SKStoreReviewController.requestReview(in: scene) }
            call.resolve()
        }
    }
}
