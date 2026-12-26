import shared
import SwiftUI

/// The floor plan, or one room of it with the devices in it. The picture stays at the top while the list below it scrolls: a device
/// that is placed is chosen in the list and then put on the picture.
///
/// A room of the whole plan is pushed as a screen of its own, so the back button leads to the plan.
struct FloorPlanScreen: View {
    @StateObject private var model: Observed<FloorPlanStore, FloorPlanState>
    @Environment(\.pushRoute) private var pushRoute
    @State private var scanning = false
    @State private var assigning = false
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmingDelete = false
    @State private var confirmingRemove = false

    init(shapeId: String?, roomId: String?, assetId: String?) {
        _model = StateObject(
            wrappedValue: Observed(FloorPlanStore(app: AppEnv.app, shapeId: shapeId, roomId: roomId, assetId: assetId))
        )
    }

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(state.room?.name ?? tr("floorplan_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { actions(state) }
            .overlay(alignment: .bottom) {
                if let notice = state.notice {
                    PlanNoticeBar(text: notice) { model.store.dismissNotice() }
                }
            }
            .fullScreenCover(isPresented: $scanning) {
                RoomScanScreen(roomId: state.room?.roomId, planId: state.planId) { planId in
                    model.store.choosePlan(id: planId)
                }
            }
            .sheet(isPresented: $assigning) {
                AssignRoomSheet(rooms: state.roomChoices) { roomId in
                    if let shapeId = model.state.selectedId { model.store.assignRoom(shapeId: shapeId, roomId: roomId) }
                }
            }
            .confirmDelete(
                tr("floorplan_delete"),
                message: tr("floorplan_delete_body", ["name": state.planName]),
                isPresented: $confirmingDelete
            ) {
                model.store.deletePlan()
            }
            .alert(tr("floorplan_rename"), isPresented: $renaming) {
                TextField(tr("floorplan_name"), text: $newName)
                Button(tr("common_save")) { model.store.rename(name: newName) }
                Button(tr("common_cancel"), role: .cancel) {}
            }
    }

    @ToolbarContentBuilder
    private func actions(_ state: FloorPlanState) -> some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            if state.arranging {
                Button(tr("floorplan_arrange_done")) { model.store.stopArranging() }
            } else if state.planId != nil, state.room == nil {
                Menu {
                    Button {
                        model.store.startArranging()
                    } label: {
                        Label(tr("floorplan_arrange"), systemImage: "arrow.up.and.down.and.arrow.left.and.right")
                    }
                    if RoomScan.isSupported {
                        Button {
                            scanning = true
                        } label: {
                            Label(tr("m_floorplan_scan"), systemImage: "viewfinder")
                        }
                    }
                    Button {
                        newName = state.planName
                        renaming = true
                    } label: {
                        Label(tr("floorplan_rename"), systemImage: "pencil")
                    }
                    Button(role: .destructive) {
                        confirmingDelete = true
                    } label: {
                        Label(tr("floorplan_delete"), systemImage: "trash")
                    }
                } label: {
                    Label(tr("floorplan_actions"), systemImage: "ellipsis.circle")
                }
                .disabled(state.busy)
            }
        }
    }

    @ViewBuilder
    private func content(_ state: FloorPlanState) -> some View {
        if state.loading {
            LoadingView()
        } else if let error = state.error, state.plans.isEmpty {
            ErrorView(error: error) { model.store.refresh() }
        } else if let picture = state.picture {
            GeometryReader { proxy in
                VStack(spacing: 0) {
                    placingHint(state)
                    canvas(picture, state)
                        .frame(height: max(200, proxy.size.height * 0.45))
                        .background(Color(.systemGroupedBackground))
                    Divider()
                    list(picture, state)
                }
            }
        } else {
            List {
                messages(state)
                if state.unsupported {
                    EmptyStateView(
                        title: tr("m_floorplan_unsupported_title"),
                        message: tr("m_floorplan_unsupported_body"),
                        systemImage: "map"
                    )
                } else {
                    if state.plans.count > 1 {
                        Section { planChoice(state) }
                    }
                    EmptyStateView(title: tr("floorplan_empty_title"), message: tr("floorplan_empty_body"), systemImage: "map")
                    scanSection
                }
            }
            .pullToRefresh { model.store.refresh() }
        }
    }

    private func canvas(_ picture: PlanPicture, _ state: FloorPlanState) -> some View {
        PlanCanvas(
            picture: picture,
            label: tr("floorplan_picture", ["name": state.room?.name ?? state.planName]),
            labels: state.room == nil,
            numbers: state.room != nil,
            selectedId: state.selectedId,
            onTap: { x, y in
                if state.arranging || state.room != nil {
                    model.store.tap(x: x, y: y)
                } else if let shape = picture.shapeAt(x: x, y: y) {
                    pushRoute?(Route.floorPlan(shape.id, nil, nil))
                }
            },
            onMove: !state.arranging ? nil : { id, dx, dy in
                model.store.select(id: id)
                model.store.moveSelected(dx: dx, dy: dy)
            }
        )
    }

    @ViewBuilder
    private func placingHint(_ state: FloorPlanState) -> some View {
        if let text = state.placingText {
            HStack(spacing: 12) {
                Text(text)
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if state.busy {
                    ProgressView()
                }
                Button(tr("common_cancel")) { model.store.cancelPlacing() }
                    .buttonStyle(.bordered)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color.accentColor.opacity(0.15))
        }
    }

    private func list(_ picture: PlanPicture, _ state: FloorPlanState) -> some View {
        List {
            messages(state)
            if let room = state.room {
                roomSections(room, state)
            } else if state.arranging {
                arrangeSections(picture, state)
            } else {
                planSections(picture, state)
            }
        }
        .pullToRefresh { model.store.refresh() }
    }

    @ViewBuilder
    private func messages(_ state: FloorPlanState) -> some View {
        if state.offlineText != nil || state.waitingText != nil || state.refusedText != nil {
            Section {
                OfflineNote(text: state.offlineText)
                PendingHints(
                    waitingText: state.waitingText == nil ? nil : tr("m_floorplan_waiting"),
                    refusedText: state.refusedText
                )
            }
        }
        if state.actionError != nil {
            Section {
                ErrorBanner(error: state.actionError)
            }
        }
    }

    // MARK: The whole plan

    @ViewBuilder
    private func planSections(_ picture: PlanPicture, _ state: FloorPlanState) -> some View {
        Section {
            if state.plans.count > 1 {
                planChoice(state)
            }
            ForEach(picture.shapes, id: \.id) { shape in
                NavigationLink(value: Route.floorPlan(shape.id, nil, nil)) {
                    LabeledContent(shape.name, value: shape.area)
                }
            }
        } footer: {
            Text(state.summary)
        }
        scanSection
    }

    private func planChoice(_ state: FloorPlanState) -> some View {
        ChoiceEntry(
            label: tr("floorplan_plan_choice"),
            selection: Binding(get: { state.planId ?? "" }, set: { model.store.choosePlan(id: $0) }),
            options: choices(state.plans)
        )
    }

    @ViewBuilder
    private var scanSection: some View {
        Section {
            if RoomScan.isSupported {
                Button {
                    scanning = true
                } label: {
                    Label(tr("m_floorplan_scan"), systemImage: "viewfinder")
                }
            } else {
                Text(tr("m_floorplan_scan_no_lidar"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: Arranging

    @ViewBuilder
    private func arrangeSections(_ picture: PlanPicture, _ state: FloorPlanState) -> some View {
        Section {
            if let name = state.selectedName {
                Button {
                    model.store.turnSelected()
                } label: {
                    Label(tr("floorplan_turn"), systemImage: "rotate.right")
                }
                Button {
                    assigning = true
                } label: {
                    Label(tr("floorplan_assign"), systemImage: "door.left.hand.open")
                }
                .disabled(state.busy)
                Button(role: .destructive) {
                    confirmingRemove = true
                } label: {
                    Label(tr("floorplan_remove_room"), systemImage: "trash")
                        .foregroundStyle(Tone.red)
                }
                .disabled(state.busy)
                .confirmDelete(
                    tr("floorplan_remove_room"),
                    message: tr("floorplan_remove_room_body", ["name": name]),
                    isPresented: $confirmingRemove
                ) {
                    if let id = model.state.selectedId { model.store.removeRoom(shapeId: id) }
                }
            }
        } header: {
            if let name = state.selectedName { Text(name) }
        } footer: {
            Text(tr("floorplan_arrange_hint"))
        }
        Section {
            ForEach(picture.shapes, id: \.id) { shape in
                Button {
                    model.store.select(id: shape.id)
                } label: {
                    HStack {
                        LabeledContent(shape.name, value: shape.area)
                        Image(systemName: "checkmark")
                            .foregroundStyle(Color.accentColor)
                            .opacity(shape.id == state.selectedId ? 1 : 0)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .selectedTrait(shape.id == state.selectedId)
                .accessibilityActions {
                    if shape.id == state.selectedId {
                        steps { step in model.store.moveSelected(dx: step.dx, dy: step.dy) }
                    }
                }
            }
        }
    }

    // MARK: One room

    @ViewBuilder
    private func roomSections(_ room: PlanRoomDetail, _ state: FloorPlanState) -> some View {
        if !room.placed.isEmpty {
            Section(tr("floorplan_placed")) {
                ForEach(room.placed, id: \.assetId) { device in
                    placedRow(device, busy: state.busy)
                }
            }
        }
        if !room.unplaced.isEmpty {
            Section(tr("floorplan_not_placed")) {
                ForEach(room.unplaced, id: \.assetId) { device in
                    HStack(spacing: 12) {
                        deviceButton(device)
                        Button(tr("floorplan_place")) { model.store.startPlacing(assetId: device.assetId) }
                            .buttonStyle(.bordered)
                            .disabled(state.busy)
                            .accessibilityLabel(tr("floorplan_place_named", ["name": device.name]))
                            .accessibilityAction(named: Text(tr("m_floorplan_place_middle"))) {
                                model.store.placeInMiddle(assetId: device.assetId)
                            }
                    }
                }
            }
        }
        if room.placed.isEmpty, room.unplaced.isEmpty {
            Section {
                Text(tr("floorplan_no_devices"))
                    .foregroundStyle(.secondary)
            }
        }
        Section {
            if let roomId = room.roomId {
                NavigationLink(value: Route.room(roomId)) {
                    Label(tr("floorplan_open_room"), systemImage: "door.left.hand.open")
                }
            }
            Button {
                model.store.closeRoom()
            } label: {
                Label(tr("floorplan_whole"), systemImage: "map")
            }
        } footer: {
            Text(room.facts)
        }
    }

    private func placedRow(_ device: PlanDevice, busy: Bool) -> some View {
        HStack(spacing: 12) {
            Text(String(device.number))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.white)
                .frame(width: 26, height: 26)
                .background(device.highlighted ? Color.accentColor : Color(.systemGray), in: Circle())
            deviceButton(device)
                .accessibilityActions {
                    steps { step in model.store.stepDevice(assetId: device.assetId, dx: step.dx, dy: step.dy) }
                }
            Menu {
                Button {
                    model.store.startPlacing(assetId: device.assetId)
                } label: {
                    Label(tr("floorplan_move"), systemImage: "arrow.up.and.down.and.arrow.left.and.right")
                }
                Button {
                    model.store.takeOff(assetId: device.assetId)
                } label: {
                    Label(tr("floorplan_take_off"), systemImage: "mappin.slash")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .iconButtonTarget()
            }
            .disabled(busy)
            .accessibilityLabel(tr("floorplan_device_actions", ["name": device.name]))
        }
    }

    /// Steps in the four directions as actions of VoiceOver: a drag or a tap on the plan needs eyes.
    private func steps(_ onStep: @escaping (PlanStep) -> Void) -> some View {
        ForEach(FloorPlanStoreKt.planSteps(), id: \.label) { step in
            Button(step.label) { onStep(step) }
        }
    }

    /// Opens the device. Not a `NavigationLink`: the row has a second button.
    private func deviceButton(_ device: PlanDevice) -> some View {
        Button {
            pushRoute?(Route.asset(device.assetId))
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(device.name)
                    .foregroundStyle(Color.primary)
                    .lineLimit(2)
                if !device.detail.isEmpty {
                    Text(device.detail)
                        .font(.footnote)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Which room a shape stands for. A room that is on a plan already cannot be chosen again.
private struct AssignRoomSheet: View {
    let rooms: [PlanRoomChoice]
    let onChoose: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    row(tr("floorplan_no_room"), id: "", taken: false, chosen: !rooms.contains { $0.chosen })
                    ForEach(rooms, id: \.id) { room in
                        row(room.name, id: room.id, taken: room.taken, chosen: room.chosen)
                    }
                } header: {
                    Text(tr("floorplan_assign_hint"))
                        .textCase(nil)
                }
            }
            .navigationTitle(tr("floorplan_assign"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("common_cancel")) { dismiss() }
                }
            }
        }
    }

    private func row(_ name: String, id: String, taken: Bool, chosen: Bool) -> some View {
        Button {
            onChoose(id)
            dismiss()
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name)
                        .foregroundStyle(taken ? Color.secondary : Color.primary)
                    if taken {
                        Text(tr("floorplan_room_taken"))
                            .font(.footnote)
                            .foregroundStyle(Color.secondary)
                    }
                }
                Spacer()
                if chosen {
                    Image(systemName: "checkmark")
                        .foregroundStyle(Color.accentColor)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(taken)
        .selectedTrait(chosen)
    }
}

/// A bar at the bottom that tells what was done; it goes away by itself.
private struct PlanNoticeBar: View {
    let text: String
    let onDismiss: () -> Void

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.white)
            .lineLimit(3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(Color.toastBackground, in: RoundedRectangle(cornerRadius: 12))
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            .task(id: text) {
                try? await _Concurrency.Task.sleep(for: .seconds(6))
                if !_Concurrency.Task.isCancelled { onDismiss() }
            }
    }
}
