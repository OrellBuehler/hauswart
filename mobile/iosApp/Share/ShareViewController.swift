import shared
import SwiftUI
import UIKit

/// The entry of hauswart in the share sheet of the system: a PDF or photo from another app goes to the receipts, a device or a defect.
/// It is a process of its own, so it has a shared app of its own (`ShareSheetStore`) with the sign-in the app left for it.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let incoming = IncomingFiles()

    override func viewDidLoad() {
        super.viewDidLoad()
        let store = ShareSheetStore(
            access: ShareKeychain.read(),
            places: ShareFiles.readPlaces(),
            directory: ShareFiles.outboxFolder,
            device: DeviceInfo(
                name: UIDevice.current.name,
                platform: "ios",
                language: Locale.current.language.languageCode?.identifier ?? "en"
            )
        )
        show(ShareScreen(store: store) { [weak self] in self?.finish() })
        let items = extensionContext?.inputItems ?? []
        _Concurrency.Task { await incoming.read(items, into: store) }
    }

    /// Also when the person swipes the sheet away.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        incoming.remove()
    }

    private func show(_ screen: ShareScreen) {
        let host = UIHostingController(rootView: screen)
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        host.didMove(toParent: self)
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}
