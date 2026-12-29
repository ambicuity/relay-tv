import Capacitor

/// Gives the web layer the address of the loopback relay (RelayMediaProxy.swift).
@objc(RelayMediaProxyPlugin)
public class RelayMediaProxyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RelayMediaProxyPlugin"
    public let jsName = "RelayMediaProxy"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "base", returnType: CAPPluginReturnPromise)
    ]
    private let proxy = RelayMediaProxy()

    @objc func base(_ call: CAPPluginCall) {
        proxy.base(restart: call.getBool("restart") ?? false) { base in
            guard let base = base else { call.reject("The media relay could not start."); return }
            call.resolve(["base": base])
        }
    }
}
