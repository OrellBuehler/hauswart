import shared
import UIKit

/// The folder the cars' 3D models are kept in: the app's cache folder, which no other app can read. The system may empty it; a
/// missing file is downloaded again.
private func modelDirectory() -> String {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
    return base.appendingPathComponent("car-models", isDirectory: true).path
}

/// The folder for what the app keeps to work without the server: the outbox of entries not sent yet and the last answers.
/// Application Support, because the system never empties it (it would lose entries); left out of the backup, because the
/// entries belong to the server and the signed-in person, not to a copy on another device.
private func offlineDirectory() -> String {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
    var folder = base.appendingPathComponent("offline", isDirectory: true)
    do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
    } catch {
        NSLog("offline folder could not be prepared: %@", error.localizedDescription)
    }
    return folder.path
}

/// The one `HauswartApp` of the process. Stores take it as their first argument.
@MainActor
enum AppEnv {
    static let app: HauswartApp = {
        let app = HauswartApp(
            secure: SecureStorage(),
            settings: PlainStorage(),
            device: DeviceInfo(
                name: UIDevice.current.name,
                platform: "ios",
                language: Locale.current.language.languageCode?.identifier ?? "en"
            ),
            modelDirectory: modelDirectory(),
            offlineDirectory: offlineDirectory()
        )
        app.outbox.handover = ShareFiles.outboxFolder
        ScreenshotRun.start(app: app)
        return app
    }()
}
