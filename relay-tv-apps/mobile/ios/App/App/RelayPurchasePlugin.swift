import Capacitor
import StoreKit

/// The one-time purchase that removes ads, and Apple's rating question (shell/ios-ads.js). Apple's signed
/// receipts on the device are the only record of the purchase; the price always comes from the App Store.
@objc(RelayPurchasePlugin)
final class RelayPurchasePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RelayPurchasePlugin"
    let jsName = "RelayPurchase"
    let pluginMethods: [CAPPluginMethod] = ["status", "price", "buy", "restore", "askRating"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    static let productId = "com.relaytv.mobile.removeads"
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
    /// iOS decides whether the question appears: at most three times a year, and never in TestFlight.
    @objc func askRating(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let scene = self.webView?.window?.windowScene { SKStoreReviewController.requestReview(in: scene) }
            call.resolve()
        }
    }
}
