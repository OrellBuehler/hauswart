import Foundation

/// The folder the app shares with its extensions. Only a signed build has it: the entitlement is part of the signature.
enum AppGroup {
    static let identifier = "group.ch.orellbuehler.hauswart"

    static var folder: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier)
    }
}
