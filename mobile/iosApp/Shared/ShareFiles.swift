import Foundation
import Security

// What the app leaves for its share sheet, and the sheet for the app (`feature/sharing` in the shared module says what is in it).

/// The devices and defects the sheet offers, and the folder for what it could not send. Both are in the app group's folder and left
/// out of the backup: they belong to the server and the signed-in person, not to a copy on another device.
enum ShareFiles {
    private static var folder: URL? {
        guard var folder = AppGroup.folder?.appendingPathComponent("sharing", isDirectory: true) else { return nil }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
        } catch {
            NSLog("the folder of the share sheet could not be prepared: %@", error.localizedDescription)
        }
        return folder
    }

    private static var placesFile: URL? { folder?.appendingPathComponent("places.json") }

    /// Where the sheet keeps what it could not send; the app takes it over (`Outbox.handover`). Nil in a build without the app group.
    static var outboxFolder: String? { folder?.appendingPathComponent("outbox", isDirectory: true).path }

    /// Nil deletes the file.
    static func writePlaces(_ text: String?) {
        guard let url = placesFile else { return }
        do {
            if let text {
                try Data(text.utf8).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            } else if FileManager.default.fileExists(atPath: url.path) {
                try FileManager.default.removeItem(at: url)
            }
        } catch {
            NSLog("the share sheet's file could not be written: %@", error.localizedDescription)
        }
    }

    static func readPlaces() -> String? {
        guard let url = placesFile, let data = try? Data(contentsOf: url) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

/// The sign-in for the share sheet, in the keychain like the app's own. The app group is also a keychain access group, so only the
/// app and its extensions can read it.
enum ShareKeychain {
    private static var item: [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "ch.orellbuehler.hauswart.share",
            kSecAttrAccount: "access",
            kSecAttrAccessGroup: AppGroup.identifier,
        ]
    }

    /// Nil deletes it.
    static func write(_ text: String?) {
        guard AppGroup.folder != nil, text != read() else { return }
        SecItemDelete(item as CFDictionary)
        guard let text else { return }
        var added = item
        added[kSecValueData] = Data(text.utf8)
        added[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(added as CFDictionary, nil)
        if status != errSecSuccess {
            NSLog("the sign-in for the share sheet could not be stored: %d", status)
        }
    }

    static func read() -> String? {
        var query = item
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
