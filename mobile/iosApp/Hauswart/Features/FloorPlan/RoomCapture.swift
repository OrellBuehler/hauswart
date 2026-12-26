import Combine
import shared
import SwiftUI
import UIKit

/// Whether this iPhone can measure rooms: RoomPlan needs the LiDAR scanner of an iPhone Pro.
@MainActor
enum RoomScan {
    static var isSupported: Bool {
        #if canImport(RoomPlan) && !targetEnvironment(simulator)
        return RoomCaptureController.isSupported
        #else
        return false
        #endif
    }
}

// The simulator has no camera and no LiDAR: there the scan is never offered.
#if canImport(RoomPlan) && !targetEnvironment(simulator)
import RoomPlan
import simd

enum RoomCapturePhase: Equatable {
    case scanning
    /// The scan has ended, RoomPlan works out the room.
    case working
    /// The room is on the screen as a model.
    case measured
    case failed(String)
}

/// RoomPlan's own scanner, one room after the other. Rooms that are scanned without a break share the system of the AR session, so they
/// lie beside each other as in the home; their recordings carry the same group. After a break (an error, the app in the background) the
/// phone no longer knows where it was: the next room starts a new session and a new group.
final class RoomCaptureController: UIViewController, ObservableObject, RoomCaptureViewDelegate {
    static var isSupported: Bool { RoomCaptureSession.isSupported }

    @Published private(set) var phase = RoomCapturePhase.scanning
    /// The room that was measured last; what becomes of it is decided with the buttons below it.
    private(set) var recording: RoomRecording?

    private var scanView: RoomCaptureView?
    private var group: Int32 = 0
    private var broken = false

    /// Counts over all scans of the app: a scanner that is opened again never continues an earlier group.
    private static var groups: Int32 = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(wentToBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        UIApplication.shared.isIdleTimerDisabled = true
        if scanView == nil { start() }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        UIApplication.shared.isIdleTimerDisabled = false
        dropView()
    }

    /// Scans a room: the first, the next one, or the same one again.
    func start() {
        recording = nil
        if broken { dropView() }
        let scanner = scanView ?? makeView()
        scanner.captureSession.run(configuration: RoomCaptureSession.Configuration())
        phase = .scanning
    }

    /// The person has seen all of the room.
    func finishRoom() {
        guard phase == .scanning, let scanView else { return }
        phase = .working
        scanView.captureSession.stop(pauseARSession: false)
    }

    private func makeView() -> RoomCaptureView {
        let scanner = RoomCaptureView(frame: view.bounds)
        scanner.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        scanner.delegate = self
        view.addSubview(scanner)
        scanView = scanner
        Self.groups += 1
        group = Self.groups
        broken = false
        return scanner
    }

    private func dropView() {
        guard let scanner = scanView else { return }
        scanner.delegate = nil
        scanner.captureSession.stop()
        scanner.removeFromSuperview()
        scanView = nil
    }

    private func fail(_ text: String) {
        broken = true
        phase = .failed(text)
    }

    @objc private func wentToBackground() {
        broken = true
        guard phase == .scanning else { return }
        dropView()
        fail(tr("m_floorplan_scan_failed"))
    }

    // MARK: RoomCaptureViewDelegate

    func captureView(shouldPresent _: CapturedRoomData, error: Error?) -> Bool {
        guard let error else { return true }
        NSLog("the room scan ended: %@", String(describing: error))
        fail(Self.text(of: error))
        return false
    }

    func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
        if let error {
            NSLog("the room could not be worked out: %@", String(describing: error))
            fail(Self.text(of: error))
            return
        }
        let result = Self.recording(of: processedResult, group: group)
        guard result.usable else {
            phase = .failed(tr("m_floorplan_scan_empty_room"))
            return
        }
        recording = result
        phase = .measured
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    private static func text(of error: Error) -> String {
        guard let error = error as? RoomCaptureSession.CaptureError else { return tr("m_floorplan_scan_failed") }
        switch error {
        case .deviceTooHot: return tr("m_floorplan_scan_too_hot")
        case .exceedSceneSizeLimit: return tr("m_floorplan_scan_too_large")
        case .worldTrackingFailure: return tr("m_floorplan_scan_lost")
        default: return tr("m_floorplan_scan_failed")
        }
    }

    // MARK: From RoomPlan to the shared code

    /// RoomPlan measures in metres with y pointing up; the plan is what one sees from above, x to the right and z down.
    private static func recording(of room: CapturedRoom, group: Int32) -> RoomRecording {
        let recording = RoomRecording(group: group)
        for floor in room.floors {
            recording.floor()
            let half = floor.dimensions / 2
            let corners = floor.polygonCorners.isEmpty
                ? [
                    simd_float3(-half.x, -half.y, 0),
                    simd_float3(half.x, -half.y, 0),
                    simd_float3(half.x, half.y, 0),
                    simd_float3(-half.x, half.y, 0),
                ]
                : floor.polygonCorners
            for corner in corners {
                let point = floor.transform * simd_float4(corner.x, corner.y, corner.z, 1)
                recording.corner(x: Double(point.x), y: Double(point.z))
            }
        }
        add(room.walls, as: RoomRecordingKt.SCAN_WALL, to: recording)
        add(room.doors, as: RoomRecordingKt.SCAN_DOOR, to: recording)
        add(room.windows, as: RoomRecordingKt.SCAN_WINDOW, to: recording)
        add(room.openings, as: RoomRecordingKt.SCAN_OPENING, to: recording)
        for object in room.objects {
            let across = object.transform.columns.0
            let center = object.transform.columns.3
            recording.thing(
                kind: kindName(of: object.category),
                x: Double(center.x),
                y: Double(center.z),
                width: Double(object.dimensions.x),
                depth: Double(object.dimensions.z),
                turn: atan2(Double(across.z), Double(across.x)) * 180 / Double.pi
            )
        }
        for section in room.sections {
            guard let label = labelName(of: section.label) else { continue }
            recording.section(label: label, x: Double(section.center.x), y: Double(section.center.z))
        }
        return recording
    }

    private static func add(_ surfaces: [CapturedRoom.Surface], as kind: String, to recording: RoomRecording) {
        for surface in surfaces {
            let half = surface.dimensions.x / 2
            let from = surface.transform * simd_float4(-half, 0, 0, 1)
            let to = surface.transform * simd_float4(half, 0, 0, 1)
            recording.surface(
                kind: kind,
                x1: Double(from.x),
                y1: Double(from.z),
                x2: Double(to.x),
                y2: Double(to.z),
                height: Double(surface.dimensions.y)
            )
        }
    }

    private static func kindName(of category: CapturedRoom.Object.Category) -> String {
        switch category {
        case .refrigerator: return "refrigerator"
        case .stove: return "stove"
        case .oven: return "oven"
        case .dishwasher: return "dishwasher"
        case .washerDryer: return "washer_dryer"
        case .television: return "television"
        case .fireplace: return "fireplace"
        case .toilet: return "toilet"
        case .bathtub: return "bathtub"
        case .sink: return "sink"
        case .storage: return "storage"
        case .bed: return "bed"
        case .table: return "table"
        case .sofa: return "sofa"
        case .chair: return "chair"
        case .stairs: return "stairs"
        @unknown default: return "other"
        }
    }

    private static func labelName(of label: CapturedRoom.Section.Label) -> String? {
        switch label {
        case .kitchen: return "kitchen"
        case .bathroom: return "bathroom"
        case .bedroom: return "bedroom"
        case .livingRoom: return "livingRoom"
        case .diningRoom: return "diningRoom"
        default: return nil
        }
    }
}

private struct RoomCaptureHost: UIViewControllerRepresentable {
    let controller: RoomCaptureController

    func makeUIViewController(context _: Context) -> RoomCaptureController { controller }

    func updateUIViewController(_: RoomCaptureController, context _: Context) {}
}

/// Scans room after room. `count` rooms are done already; every room the person keeps goes to `onRoom`.
struct RoomCaptureStep: View {
    let count: Int
    /// There is a measured room that would be lost.
    @Binding var pending: Bool
    let onRoom: (RoomRecording) -> Void
    let onDone: () -> Void
    @StateObject private var scanner = RoomCaptureController()

    var body: some View {
        RoomCaptureHost(controller: scanner)
            .ignoresSafeArea()
            .overlay(alignment: .bottom) { controls }
            .navigationTitle(count > 0 ? tr("m_floorplan_scan_rooms", ["count": count]) : tr("m_floorplan_scan_title"))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    if scanner.phase == .scanning {
                        Button(tr("m_floorplan_scan_finish_room")) { scanner.finishRoom() }
                    }
                }
            }
            .toolbarBackground(.visible, for: .navigationBar)
            .onChange(of: scanner.phase) { _, phase in
                pending = phase == .measured
            }
    }

    @ViewBuilder
    private var controls: some View {
        switch scanner.phase {
        case .scanning:
            EmptyView()
        case .working:
            panel {
                ProgressView()
                Text(tr("m_floorplan_scan_working"))
                    .font(.callout)
            }
        case .measured:
            panel {
                Button {
                    keep()
                    scanner.start()
                } label: {
                    Text(tr("m_floorplan_scan_next"))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                Button {
                    keep()
                    onDone()
                } label: {
                    Text(tr("m_floorplan_scan_done"))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                Button(tr("m_floorplan_scan_again")) { scanner.start() }
                    .font(.callout)
                    .frame(minHeight: 44)
            }
        case let .failed(text):
            panel {
                Text(text)
                    .font(.callout)
                    .multilineTextAlignment(.center)
                Button {
                    scanner.start()
                } label: {
                    Text(tr("m_floorplan_scan_again"))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                if count > 0 {
                    Button {
                        onDone()
                    } label: {
                        Text(tr("m_floorplan_scan_done"))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                }
            }
        }
    }

    private func keep() {
        if let recording = scanner.recording { onRoom(recording) }
    }

    private func panel<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 12) { content() }
            .controlSize(.large)
            .padding(16)
            .frame(maxWidth: 420)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
            .padding(16)
    }
}
#endif
