import Capacitor

class RelayBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(RelayStorePlugin())
        bridge?.registerPluginInstance(RelayDownloadsPlugin())
        bridge?.registerPluginInstance(RelayMediaProxyPlugin())
        bridge?.registerPluginInstance(RelayVideoPlugin())
        bridge?.registerPluginInstance(RelayPurchasePlugin())
        bridge?.registerPluginInstance(RelayAdsPlugin())
    }
}
