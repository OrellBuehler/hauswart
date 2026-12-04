import shared
import UIKit

/// The folder the cars' 3D models are kept in: the app's cache folder, which no other app can read. The system may empty it; a
/// missing file is downloaded again.
private func modelDirectory() -> String {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
    return base.appendingPathComponent("car-models", isDirectory: true).path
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
            modelDirectory: modelDirectory()
        )
        ScreenshotRun.start(app: app)
        return app
    }()
}
