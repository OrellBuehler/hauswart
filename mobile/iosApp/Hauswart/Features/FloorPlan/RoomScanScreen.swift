import AVFoundation
import shared
import SwiftUI
import UIKit

private enum RoomScanStep {
    case intro
    case denied
    case scan
    case review
}

/// From the first room to the saved plan: what to look out for, the scan of each room, and the check of what was found. Nothing is
/// saved before the end of the review, so leaving earlier asks.
struct RoomScanScreen: View {
    /// The plan the scan was saved to.
    let onSaved: (String) -> Void
    @StateObject private var model: Observed<RoomScanStore, RoomScanState>
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var step = RoomScanStep.intro
    @State private var measuredRoom = false
    @State private var confirmingDiscard = false

    init(roomId: String?, planId: String?, onSaved: @escaping (String) -> Void) {
        self.onSaved = onSaved
        _model = StateObject(wrappedValue: Observed(RoomScanStore(app: AppEnv.app, roomId: roomId, startPlan: planId)))
    }

    var body: some View {
        NavigationStack {
            content(model.state)
                .navigationBarTitleDisplayMode(.inline)
                .confirmationDialog(
                    tr("m_floorplan_scan_discard_title"), isPresented: $confirmingDiscard, titleVisibility: .visible
                ) {
                    Button(tr("m_floorplan_scan_discard"), role: .destructive) { dismiss() }
                    Button(tr("common_cancel"), role: .cancel) {}
                } message: {
                    Text(tr("m_floorplan_scan_discard_body"))
                }
        }
        .environment(\.locale, AppLocale.current)
        .onChange(of: model.state.savedPlanId) { _, planId in
            guard let planId else { return }
            onSaved(planId)
            dismiss()
        }
    }

    @ViewBuilder
    private func content(_ state: RoomScanState) -> some View {
        switch step {
        case .intro:
            intro(state)
                .navigationTitle(tr("m_floorplan_scan_title"))
                .toolbar { cancelItem }
        case .denied:
            denied
                .navigationTitle(tr("m_floorplan_scan_title"))
                .toolbar { cancelItem }
        case .scan:
            scan(state)
                .toolbar { cancelItem }
        case .review:
            RoomScanReview(
                state: state,
                store: model.store,
                onMore: { step = .scan },
                onCancel: cancel,
                onClose: { dismiss() }
            )
            .navigationTitle(tr("m_floorplan_review_title"))
        }
    }

    private var cancelItem: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button {
                cancel()
            } label: {
                Label(tr("common_cancel"), systemImage: "xmark")
                    .labelStyle(.iconOnly)
            }
        }
    }

    private func cancel() {
        if (model.state.rooms.isEmpty && !measuredRoom) || model.state.queued {
            dismiss()
        } else {
            confirmingDiscard = true
        }
    }

    // MARK: Before the scan

    @ViewBuilder
    private func intro(_ state: RoomScanState) -> some View {
        if state.unsupported {
            EmptyStateView(
                title: tr("m_floorplan_unsupported_title"),
                message: tr("m_floorplan_unsupported_body"),
                systemImage: "map"
            )
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    hint(tr("m_floorplan_scan_intro_1"), systemImage: "lightbulb")
                    hint(tr("m_floorplan_scan_intro_2"), systemImage: "figure.walk")
                    hint(tr("m_floorplan_scan_intro_3"), systemImage: "door.left.hand.open")
                    Divider()
                    hint(tr("m_floorplan_scan_privacy"), systemImage: "lock.iphone")
                        .foregroundStyle(.secondary)
                }
                .padding(24)
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    askForCamera()
                } label: {
                    Text(tr("m_floorplan_scan_start"))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(state.loading)
                .padding(24)
            }
        }
    }

    private func hint(_ text: String, systemImage: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Image(systemName: systemImage)
                .foregroundStyle(Color.accentColor)
                .frame(width: 28)
                .accessibilityHidden(true)
            Text(text)
        }
    }

    private var denied: some View {
        VStack(spacing: 0) {
            EmptyStateView(title: tr("m_scan_denied_title"), message: tr("m_scan_denied_body"), systemImage: "camera")
            Button(tr("m_scan_open_settings")) {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
            .padding(.bottom, 32)
        }
    }

    private func askForCamera() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            step = .scan
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    step = granted ? .scan : .denied
                }
            }
        default:
            step = .denied
        }
    }

    // MARK: The scan

    @ViewBuilder
    private func scan(_ state: RoomScanState) -> some View {
        #if canImport(RoomPlan) && !targetEnvironment(simulator)
        RoomCaptureStep(
            count: state.rooms.count,
            pending: $measuredRoom,
            onRoom: { recording in _ = model.store.addRoom(recording: recording) },
            onDone: {
                measuredRoom = false
                step = .review
            }
        )
        #else
        EmptyStateView(title: tr("m_floorplan_scan_title"), message: tr("m_floorplan_scan_no_lidar"), systemImage: "viewfinder")
        #endif
    }
}

/// What was found, room by room: which room of the household it is and which devices stand in it.
private struct RoomScanReview: View {
    let state: RoomScanState
    let store: RoomScanStore
    let onMore: () -> Void
    let onCancel: () -> Void
    let onClose: () -> Void

    var body: some View {
        content
            .formToolbar(
                saving: state.saving,
                canSave: !state.loading && state.error == nil && !state.rooms.isEmpty && !state.queued,
                saveLabel: tr("m_floorplan_review_save"),
                onCancel: onCancel,
                onSave: { store.save() }
            )
    }

    @ViewBuilder
    private var content: some View {
        if state.queued {
            QueuedNotice(text: tr("m_floorplan_waiting"), onClose: onClose)
        } else if state.loading {
            LoadingView()
        } else if let error = state.error {
            ErrorView(error: error) { store.refresh() }
        } else {
            Form {
                if state.saveError != nil {
                    Section {
                        ErrorBanner(error: state.saveError)
                    }
                }
                plan
                ForEach(state.rooms, id: \.id) { room in
                    ScannedRoomSection(room: room, store: store)
                }
                Section {
                    if state.missing > 0 {
                        Button {
                            store.createMissing()
                        } label: {
                            Label(
                                tr("m_floorplan_review_create_missing", ["count": state.missing]),
                                systemImage: "plus.square.on.square"
                            )
                        }
                    }
                    Button {
                        onMore()
                    } label: {
                        Label(tr("m_floorplan_review_more"), systemImage: "viewfinder")
                    }
                }
            }
            .disabled(state.saving)
        }
    }

    private var plan: some View {
        Section {
            if let preview = state.preview {
                PlanCanvas(picture: preview, label: tr("floorplan_title"), labels: true)
                    .frame(height: 260)
            }
            ChoiceEntry(
                label: tr("m_floorplan_review_plan"),
                selection: Binding(get: { state.planChoice }, set: { store.choosePlan(choice: $0) }),
                options: choices(state.planOptions)
            )
            if state.planChoice == RoomScanStoreKt.SCAN_CHOICE_NEW {
                ScanNameEntry(label: tr("floorplan_name"), start: state.planName, error: state.planNameError) { name in
                    store.namePlan(name: name)
                }
            }
        } footer: {
            Text(tr("m_floorplan_review_plan_hint"))
        }
    }
}

private struct ScannedRoomSection: View {
    let room: ScannedRoom
    let store: RoomScanStore

    var body: some View {
        Section {
            HStack(spacing: 16) {
                PlanCanvas(picture: room.picture, label: room.facts)
                    .frame(width: 112, height: 112)
                    .accessibilityHidden(true)
                Text(room.facts)
                    .foregroundStyle(.secondary)
            }
            ChoiceEntry(
                label: tr("m_floorplan_review_room"),
                selection: Binding(get: { room.choice }, set: { store.chooseRoom(id: room.id, choice: $0) }),
                options: choices(room.options)
            )
            if room.choice == RoomScanStoreKt.SCAN_CHOICE_NEW {
                ScanNameEntry(label: tr("m_floorplan_review_room_name"), start: room.newName, error: room.nameError) { name in
                    store.nameRoom(id: room.id, name: name)
                }
            }
            if room.replaces {
                Text(tr("m_floorplan_review_replaces"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if !room.devices.isEmpty {
                Text(tr("m_floorplan_review_devices"))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            ForEach(room.devices, id: \.index) { device in
                deviceRow(device)
            }
            Button(role: .destructive) {
                store.removeRoom(id: room.id)
            } label: {
                Text(tr("m_floorplan_review_remove"))
                    .foregroundStyle(Tone.red)
            }
        }
    }

    @ViewBuilder
    private func deviceRow(_ device: ScannedDevice) -> some View {
        ChoiceEntry(
            label: device.label,
            selection: Binding(
                get: { device.choice },
                set: { store.chooseDevice(id: room.id, index: device.index, choice: $0) }
            ),
            options: choices(device.options)
        )
        if device.choice == RoomScanStoreKt.SCAN_CHOICE_NEW {
            ScanNameEntry(label: tr("m_floorplan_review_device_name"), start: device.newName, error: device.nameError) { name in
                store.nameDevice(id: room.id, index: device.index, name: name)
            }
        }
    }
}

/// A name the store keeps; the field holds what is typed itself, so the cursor stays where it is.
private struct ScanNameEntry: View {
    let label: String
    let error: String?
    let onChange: (String) -> Void
    @State private var text: String

    init(label: String, start: String, error: String?, onChange: @escaping (String) -> Void) {
        self.label = label
        self.error = error
        self.onChange = onChange
        _text = State(initialValue: start)
    }

    var body: some View {
        TextEntry(label: label, text: $text, error: error, capitalization: .words)
            .onChange(of: text) { _, value in onChange(value) }
    }
}
