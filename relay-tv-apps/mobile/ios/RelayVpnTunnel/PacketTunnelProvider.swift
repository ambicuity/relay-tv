import NetworkExtension
import os
// WireGuard endpoint for the Relay TV packet tunnel (target: RelayVpnTunnel).
//
// SCAFFOLD — not yet compiled: needs the wireguard-apple Swift package
// (https://github.com/WireGuard/wireguard-apple, WireGuardKit product) added to this target
// plus the App Group and Network Extension entitlements, all done in Xcode — see
// docs/IOS-VPN-WIRING.md. The structure below follows wireguard-apple's adapter example;
// verify method names against the vendored WireGuardKit version when wiring.
import WireGuardKit

class PacketTunnelProvider: NEPacketTunnelProvider {
    private var adapter: WireGuardAdapter?
    private static let appGroupId = "group.com.relaytv.mobile.vpn"
    private static let configFileName = "relay-tv.conf"

    private static func loadConfiguration() throws -> TunnelConfiguration {
        guard let base = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroupId) else {
            throw TunnelError.missingConfig
        }
        let conf = try String(
            contentsOf: base.appendingPathComponent(configFileName), encoding: .utf8)
        return try TunnelConfiguration(fromWgQuickConfig: conf, called: "Relay TV")
    }

    private enum TunnelError: Error { case missingConfig }

    override func startTunnel(options: [String: NSObject]?,
                              completionHandler: @escaping (Error?) -> Void) {
        do {
            let tunnelConfiguration = try Self.loadConfiguration()
            let adapter = WireGuardAdapter(with: self) { _, message in
                os_log("%{public}@", log: OSLog.default, type: .info, message)
            }
            self.adapter = adapter
            adapter.start(tunnelConfiguration: tunnelConfiguration) { error in
                completionHandler(error)
            }
        } catch {
            completionHandler(error)
        }
    }

    override func stopTunnel(with reason: NEProviderStopReason,
                             completionHandler: @escaping () -> Void) {
        adapter?.stop { _ in completionHandler() }
    }
}
