import Foundation
import Capacitor
import CryptoKit
import Security

@objc(RelayStorePlugin)
public class RelayStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RelayStorePlugin"
    public let jsName = "RelayStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readSlot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeSlot", returnType: CAPPluginReturnPromise)
    ]
    private static let operations = DispatchQueue(label: "com.relaytv.provider.storage")
    private enum StoreError: Error { case unavailable }

    private func location() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true)
        var directory = base.appendingPathComponent("RelayStore", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appendingPathComponent("provider.v1.enc")
    }

    private func key(create: Bool) throws -> SymmetricKey {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.relaytv.mobile.provider.v1",
            kSecAttrAccount as String: "encryption-key"]
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data, data.count == 32 {
            return SymmetricKey(data: data)
        }
        guard status == errSecItemNotFound && create else { throw StoreError.unavailable }
        let generated = SymmetricKey(size: .bits256)
        var insertion = query
        insertion[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        insertion[kSecValueData as String] = generated.withUnsafeBytes { Data($0) }
        guard SecItemAdd(insertion as CFDictionary, nil) == errSecSuccess else { throw StoreError.unavailable }
        return generated
    }

    @objc func read(_ call: CAPPluginCall) {
        Self.operations.async {
            do {
                let url = try self.location()
                guard FileManager.default.fileExists(atPath: url.path) else {
                    call.resolve(["value": NSNull()]); return
                }
                let encrypted = try Data(contentsOf: url)
                let plaintext = try AES.GCM.open(AES.GCM.SealedBox(combined: encrypted), using: self.key(create: false))
                guard let value = String(data: plaintext, encoding: .utf8) else { throw StoreError.unavailable }
                call.resolve(["value": value])
            } catch { call.reject("Encrypted account read failed", "STORE_READ_FAILED") }
        }
    }

    @objc func write(_ call: CAPPluginCall) {
        guard let value = call.getString("value") else {
            call.reject("value must be a string", "STORE_INVALID_VALUE"); return
        }
        Self.operations.async {
            do {
                let url = try self.location()
                let key = try self.key(create: !FileManager.default.fileExists(atPath: url.path))
                guard let encrypted = try AES.GCM.seal(Data(value.utf8), using: key).combined else {
                    throw StoreError.unavailable
                }
                // Atomic replacement leaves the previous account intact if writing fails.
                // Backup exclusion is inherited from the containing directory.
                try encrypted.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                call.resolve()
            } catch { call.reject("Encrypted account write failed", "STORE_WRITE_FAILED") }
        }
    }

    // ---- named secret slots (integration keys, Trakt tokens) ---------------------------------------
    // One Keychain item per slot, separate from the account's key: clearing a slot never touches it.
    private static let secretsService = "com.relaytv.mobile.secrets.v1"
    private static let maxSlotValue = 64 * 1024

    private func validSlot(_ slot: String) -> Bool {
        return slot.range(of: "^[a-z][a-z0-9-]{0,31}$", options: .regularExpression) != nil
    }

    private func slotQuery(_ slot: String) -> [String: Any] {
        return [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.secretsService,
            kSecAttrAccount as String: slot]
    }

    @objc func readSlot(_ call: CAPPluginCall) {
        let slot = call.getString("slot") ?? ""
        guard validSlot(slot) else { call.reject("Unknown secret slot", "STORE_INVALID_SLOT"); return }
        Self.operations.async {
            var lookup = self.slotQuery(slot)
            lookup[kSecReturnData as String] = true
            lookup[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(lookup as CFDictionary, &result)
            if status == errSecItemNotFound { call.resolve(["value": NSNull()]); return }
            guard status == errSecSuccess, let data = result as? Data, let value = String(data: data, encoding: .utf8) else {
                call.reject("Secret read failed", "STORE_READ_FAILED"); return
            }
            call.resolve(["value": value])
        }
    }

    @objc func writeSlot(_ call: CAPPluginCall) {
        let slot = call.getString("slot") ?? ""
        let value = call.getString("value") ?? ""
        guard validSlot(slot) else { call.reject("Unknown secret slot", "STORE_INVALID_SLOT"); return }
        guard value.utf8.count <= Self.maxSlotValue else { call.reject("Value too large", "STORE_INVALID_VALUE"); return }
        Self.operations.async {
            let query = self.slotQuery(slot)
            let removed = SecItemDelete(query as CFDictionary)
            guard removed == errSecSuccess || removed == errSecItemNotFound else { call.reject("Secret write failed", "STORE_WRITE_FAILED"); return }
            if value.isEmpty { call.resolve(); return }
            var insertion = query
            insertion[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            insertion[kSecValueData as String] = Data(value.utf8)
            guard SecItemAdd(insertion as CFDictionary, nil) == errSecSuccess else { call.reject("Secret write failed", "STORE_WRITE_FAILED"); return }
            call.resolve()
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        Self.operations.async {
            do {
                let url = try self.location()
                if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                // Delete the key only after ciphertext removal succeeds; Forget can recover invalidated keys.
                let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: "com.relaytv.mobile.provider.v1",
                    kSecAttrAccount as String: "encryption-key"]
                let status = SecItemDelete(query as CFDictionary)
                guard status == errSecSuccess || status == errSecItemNotFound else { throw StoreError.unavailable }
                call.resolve()
            } catch { call.reject("Encrypted account removal failed", "STORE_CLEAR_FAILED") }
        }
    }
}
