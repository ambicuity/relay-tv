import Capacitor
import Foundation
import NetworkExtension

// In-app VPN tunnel bridge behind `window.relayShell.vpn` (see shell/vpn.js): status/connect/
// disconnect plus importConfig, which the renderer calls once at save time with the pasted
// WireGuard configuration. The configuration is written to the shared App Group container with
// complete-until-first-authentication protection (and excluded from backup); the
// RelayVpnTunnel packet tunnel reads it when the tunnel starts. Keys are never synced, backed
// up, or sent to other devices — the slot in the app Keychain stays the source of truth and the
// container file is deleted when the setup is removed.
//
// SCAFFOLD — not yet compiled or wired: this machine has only the Xcode Command Line Tools,
// so the steps in docs/IOS-VPN-WIRING.md (extension target, entitlements, wireguard-apple)
// still have to be done on a Mac with Xcode before this file can ship.
@objc(RelayVpnPlugin)
public class RelayVpnPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RelayVpnPlugin"
    public let jsName = "RelayVpn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importConfig", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeConfig", returnType: CAPPluginReturnPromise)
    ]
    private static let operations = DispatchQueue(label: "com.relaytv.vpn")
    // Must match the tunnel target's bundle id and the App Group in both entitlements files.
    static let tunnelBundleId = "com.relaytv.mobile.RelayVpnTunnel"
    static let appGroupId = "group.com.relaytv.mobile.vpn"
    static let tunnelName = "Relay TV"
    static let configFileName = "relay-tv.conf"

    private enum VpnError: Error { case missingConfig }

    private func containerURL() throws -> URL {
        guard let base = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: Self.appGroupId) else {
            throw VpnError.missingConfig
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = base
        try? url.setResourceValues(values)
        return url.appendingPathComponent(Self.configFileName)
    }

    private func loadManager() async throws -> NETunnelProviderManager {
        let managers = try await NETunnelProviderManager.loadAllFromPreferences()
        if let existing = managers.first(where: { $0.protocolConfiguration is NETunnelProviderProtocol }) {
            return existing
        }
        let manager = NETunnelProviderManager()
        manager.localizedDescription = Self.tunnelName
        let proto = NETunnelProviderProtocol()
        proto.providerBundleIdentifier = Self.tunnelBundleId
        proto.serverAddress = Self.tunnelName
        manager.protocolConfiguration = proto
        manager.isEnabled = true
        try await manager.saveToPreferences()
        return manager
    }

    private func snapshot(_ manager: NETunnelProviderManager?) -> [String: Any] {
        let connected: Bool
        switch manager?.connection.status {
        case .connected, .connecting, .reasserting: connected = true
        default: connected = false
        }
        return ["backend": manager != nil, "up": connected, "tunnel": Self.tunnelName]
    }

    @objc func status(_ call: CAPPluginCall) {
        Self.operations.async {
            Task {
                do {
                    let manager = try await self.loadManager()
                    call.resolve(self.snapshot(manager))
                } catch {
                    // No tunnel configured yet (or preferences unavailable): report honestly so
                    // the shell falls back to "managed outside Relay".
                    call.resolve(["backend": false, "up": false, "tunnel": Self.tunnelName])
                }
            }
        }
    }

    @objc func connect(_ call: CAPPluginCall) {
        Self.operations.async {
            Task {
                do {
                    let manager = try await self.loadManager()
                    guard FileManager.default.fileExists(atPath: (try? self.containerURL().path) ?? "") else {
                        call.reject("Finish VPN setup first: the WireGuard configuration has not been imported.", "VPN_NO_CONFIG")
                        return
                    }
                    try manager.connection.startVPNTunnel()
                    call.resolve(self.snapshot(manager))
                } catch {
                    call.reject("The VPN connection could not be started.", "VPN_CONNECT_FAILED")
                }
            }
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        Self.operations.async {
            Task {
                do {
                    let manager = try await self.loadManager()
                    manager.connection.stopVPNTunnel()
                    call.resolve(self.snapshot(manager))
                } catch {
                    call.reject("The VPN connection could not be stopped.", "VPN_DISCONNECT_FAILED")
                }
            }
        }
    }

    @objc func importConfig(_ call: CAPPluginCall) {
        Self.operations.async {
            do {
                guard let config = call.getString("config"), !config.isEmpty else {
                    call.reject("The WireGuard configuration is empty.", "VPN_INVALID_CONFIG")
                    return
                }
                let url = try self.containerURL()
                try config.write(to: url, atomically: true, encoding: .utf8)
                try? FileManager.default.setAttributes(
                    [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                    ofItemAtPath: url.path)
                call.resolve()
            } catch {
                call.reject("The WireGuard configuration could not be stored.", "VPN_STORE_FAILED")
            }
        }
    }

    @objc func removeConfig(_ call: CAPPluginCall) {
        Self.operations.async {
            if let url = try? self.containerURL() {
                try? FileManager.default.removeItem(at: url)
            }
            call.resolve()
        }
    }
}
