import AVFoundation
import shared
import SwiftUI
import UIKit
import VisionKit

/// What the camera read: the content of a barcode or QR code, or a text it recognised.
struct ScannedItem {
    let value: String
    let isCode: Bool
}

/// A button that opens the scanner and hands over what was scanned. Not shown where scanning is impossible (the simulator,
/// an iPhone from before 2018).
///
/// `texts` also lets the person pick a printed number; then they tap what they mean. Without it the scanner takes the only
/// barcode in the picture by itself.
struct ScanButton: View {
    let texts: Bool
    var startsOpen = false
    let onScan: (ScannedItem) -> Void
    @State private var scanning = false
    @State private var started = false

    var body: some View {
        if DataScannerViewController.isSupported {
            Button {
                scanning = true
            } label: {
                Image(systemName: "barcode.viewfinder")
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(tr("m_scan_action"))
            .fullScreenCover(isPresented: $scanning) {
                ScanScreen(texts: texts, onScan: onScan)
            }
            .onAppear {
                guard startsOpen, !started else { return }
                started = true
                scanning = true
            }
        }
    }
}

/// A text field with the scanner next to it.
struct ScanEntry: View {
    let label: String
    @Binding var text: String
    var error: String? = nil
    let texts: Bool
    let onScan: (ScannedItem) -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            TextEntry(label: label, text: $text, error: error, keyboard: .asciiCapable, capitalization: .never)
            ScanButton(texts: texts, onScan: onScan)
        }
    }
}

/// The camera picture with what can be scanned in it, as a full screen.
struct ScanScreen: View {
    let texts: Bool
    /// What to point the camera at, where it is not a device.
    var hint: String? = nil
    let onScan: (ScannedItem) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var permission = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var failed = false
    @State private var delivered = false

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(tr("m_scan_title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("common_cancel")) { dismiss() }
                    }
                }
        }
        .onAppear { askForCamera() }
    }

    @ViewBuilder
    private var content: some View {
        if failed {
            EmptyStateView(
                title: tr("m_scan_failed_title"),
                message: tr("m_scan_failed_body"),
                systemImage: "exclamationmark.triangle"
            )
        } else if permission == .authorized {
            ScannerView(texts: texts, onScan: deliver, onFailure: { failed = true })
                .ignoresSafeArea(edges: .bottom)
                .overlay(alignment: .bottom) {
                    Text(hint ?? (texts ? tr("m_scan_hint_number") : tr("m_scan_hint_code")))
                        .font(.callout)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                        .padding(24)
                }
        } else if permission == .notDetermined {
            ProgressView()
        } else {
            VStack(spacing: 0) {
                EmptyStateView(
                    title: tr("m_scan_denied_title"),
                    message: tr("m_scan_denied_body"),
                    systemImage: "camera"
                )
                Button(tr("m_scan_open_settings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                .padding(.bottom, 32)
            }
        }
    }

    private func askForCamera() {
        guard permission == .notDetermined else { return }
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                permission = granted ? .authorized : .denied
            }
        }
    }

    private func deliver(_ item: ScannedItem) {
        guard !delivered else { return }
        delivered = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        onScan(item)
        dismiss()
    }
}

/// VisionKit's scanner. It runs from the moment its view is on screen until it goes away.
private struct ScannerView: UIViewControllerRepresentable {
    let texts: Bool
    let onScan: (ScannedItem) -> Void
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(texts: texts, onScan: onScan, onFailure: onFailure)
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let types: Set<DataScannerViewController.RecognizedDataType> = texts ? [.barcode(), .text()] : [.barcode()]
        let controller = DataScannerViewController(
            recognizedDataTypes: types,
            qualityLevel: .accurate,
            recognizesMultipleItems: true,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: true,
            isHighlightingEnabled: true
        )
        controller.delegate = context.coordinator
        context.coordinator.start(controller, attempt: 0)
        return controller
    }

    func updateUIViewController(_: DataScannerViewController, context _: Context) {}

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        coordinator.stop(controller)
    }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let texts: Bool
        private let onScan: (ScannedItem) -> Void
        private let onFailure: () -> Void
        private var ended = false

        private static let maxAttempts = 20

        init(texts: Bool, onScan: @escaping (ScannedItem) -> Void, onFailure: @escaping () -> Void) {
            self.texts = texts
            self.onScan = onScan
            self.onFailure = onFailure
        }

        /// Scanning cannot start before the scanner's view is on screen, and nothing tells when it is: tried again for two seconds.
        func start(_ controller: DataScannerViewController, attempt: Int) {
            guard !ended, !controller.isScanning else { return }
            if attempt > 0 {
                do {
                    try controller.startScanning()
                    return
                } catch {
                    if attempt >= Self.maxAttempts {
                        NSLog("the scanner did not start: %@", error.localizedDescription)
                        onFailure()
                        return
                    }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self, weak controller] in
                MainActor.assumeIsolated {
                    guard let self, let controller else { return }
                    self.start(controller, attempt: attempt + 1)
                }
            }
        }

        func stop(_ controller: DataScannerViewController) {
            ended = true
            controller.stopScanning()
        }

        func dataScanner(_: DataScannerViewController, didTapOn item: RecognizedItem) {
            forward(item)
        }

        func dataScanner(_: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !texts, allItems.count == 1, let item = addedItems.first else { return }
            forward(item)
        }

        func dataScanner(
            _: DataScannerViewController,
            becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
        ) {
            NSLog("the scanner stopped: %@", String(describing: error))
            onFailure()
        }

        private func forward(_ item: RecognizedItem) {
            switch item {
            case let .barcode(barcode):
                guard let value = barcode.payloadStringValue, !value.isEmpty else { return }
                onScan(ScannedItem(value: value, isCode: true))
            case let .text(text):
                guard !text.transcript.isEmpty else { return }
                onScan(ScannedItem(value: text.transcript, isCode: false))
            @unknown default:
                return
            }
        }
    }
}
