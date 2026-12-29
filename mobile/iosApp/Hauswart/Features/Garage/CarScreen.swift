import shared
import SwiftUI

/// One car: header, the part menu and, below it, its appointments, tasks, notes and latest bills.
struct CarScreen: View {
    private let id: String
    @StateObject private var model: Observed<GarageCarStore, GarageCarState>
    @StateObject private var carModel: Observed<CarModelStore, CarModelState>
    @Environment(\.dismiss) private var dismiss
    @State private var editing: CarEditRequest?
    @State private var recording = false
    @State private var settingUp = false
    @State private var confirmingDelete = false
    @State private var modelApplied = false

    init(id: String) {
        self.id = id
        _model = StateObject(wrappedValue: Observed(GarageCarStore(app: AppEnv.app, id: id)))
        _carModel = StateObject(wrappedValue: Observed(CarModelStore(app: AppEnv.app, id: id)))
    }

    var body: some View {
        let state = model.state
        if state.notVehicle {
            AssetDetailScreen(id: id, part: nil)
        } else {
            screen(state)
        }
    }

    @ViewBuilder
    private func screen(_ state: GarageCarState) -> some View {
        content(state)
            .navigationTitle(state.car?.name ?? tr("nav_garage"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let car = state.car {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Button {
                                editing = CarEditRequest()
                            } label: {
                                Label(tr("common_edit"), systemImage: "pencil")
                            }
                            Button {
                                model.store.toggleArchive()
                            } label: {
                                Label(
                                    car.archived ? tr("asset_restore") : tr("asset_archive"),
                                    systemImage: car.archived ? "tray.and.arrow.up" : "archivebox"
                                )
                            }
                            .disabled(state.busy)
                            Button(role: .destructive) {
                                confirmingDelete = true
                            } label: {
                                Label(tr("common_delete"), systemImage: "trash")
                            }
                            .disabled(state.busy)
                        } label: {
                            Label(tr("asset_actions"), systemImage: "ellipsis.circle")
                        }
                    }
                }
            }
            .sheet(item: $editing) { _ in
                AssetEditScreen(id: id, kind: "vehicle", roomId: nil, parentId: nil)
            }
            .sheet(isPresented: $recording) {
                RecordOdometerSheet(assetId: id)
            }
            .sheet(isPresented: $settingUp) {
                VehicleSetupScreen(assetId: id)
            }
            .confirmDelete(
                tr("asset_delete_title"),
                message: tr("asset_delete_description", ["name": state.car?.name ?? ""]),
                isPresented: $confirmingDelete
            ) {
                model.store.delete()
            }
            .onChange(of: state.left) { _, left in
                if left { dismiss() }
            }
            .onAppear {
                // once, like the Android screen: later appears (back from a part's screen) change nothing
                if !modelApplied {
                    applyModel(state)
                }
            }
            .onChange(of: state.car?.model?.key) { _, _ in applyModel(state) }
            .onDisappear { carModel.store.clearSelection() }
    }

    /// Tells the model's store what the car's details say about the model (it reads the file only when that changed).
    private func applyModel(_ state: GarageCarState) {
        if let car = state.car {
            modelApplied = true
            carModel.store.setModel(next: car.model)
        }
    }

    @ViewBuilder
    private func content(_ state: GarageCarState) -> some View {
        if let car = state.car {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 16) {
                        OfflineNote(text: state.offlineText)
                        if state.waitingText != nil || state.refusedText != nil {
                            CardSection(title: "") {
                                PendingHints(waitingText: state.waitingText, refusedText: state.refusedText)
                            }
                        }
                        if state.notice != nil && !state.left {
                            CardSection(title: "") {
                                NoticeBanner(notice: state.notice, dismiss: { model.store.dismissNotice() })
                            }
                        }
                        if state.actionError != nil {
                            CardSection(title: "") {
                                ErrorBanner(error: state.actionError)
                            }
                        }
                        if state.error != nil {
                            CardSection(title: "") {
                                ErrorBanner(error: state.error)
                            }
                        }
                        headerCard(car)
                        partMenu(state, car: car)
                        appointments(state)
                        tasks(state)
                        AssetNotesSection(assetId: id)
                        bills(state)
                        CardSection(title: "") {
                            LinkRow(route: Route.vehicleStats(id)) {
                                Label(tr("m_vehicle_link_stats"), systemImage: "chart.bar")
                            }
                            if ActivityLink.available {
                                Divider()
                                LinkRow(route: Route.activity("asset", id)) {
                                    ActivityLink.label
                                }
                            }
                        }
                    }
                    .padding()
                }
                .scrollDisabled(carModel.state.free)
                .background(Color(.systemGroupedBackground))
                .pullToRefresh { model.store.refresh() }
                .onChange(of: carModel.state.selectedMenuPart) { _, part in
                    if let part {
                        withAnimation { proxy.scrollTo(part) }
                    }
                }
            }
        } else if let error = state.error {
            ErrorView(error: error) { model.store.refresh() }
        } else {
            LoadingView()
        }
    }

    /// The top of the car screen: the 3D view when the car has a model, then name, plate, odometer and the way to record a reading.
    private func headerCard(_ car: CarHeader) -> some View {
        CardSection(title: "") {
            CarModelView(store: carModel.store, state: carModel.state, name: car.name)
            HStack(spacing: 8) {
                Text(car.name)
                    .font(.title2.weight(.semibold))
                    .lineLimit(2)
                if let plate = car.plate {
                    Badge(text: plate, color: .primary)
                }
                if car.archived {
                    Badge(text: tr("asset_archived"))
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(tr("vehicle_odometer_title"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if let odometer = car.odometer {
                    Text(odometer)
                        .font(.title.weight(.semibold))
                    if let date = car.odometerDate {
                        Text(date)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                } else {
                    Text(tr("vehicle_odometer_none"))
                        .font(.headline)
                    Text(tr("vehicle_odometer_none_hint"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            Button {
                recording = true
            } label: {
                Label(tr("vehicle_record_odometer"), systemImage: "gauge")
                    .labelStyle(.filledButton)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
        }
    }

    private func partMenu(_ state: GarageCarState, car: CarHeader) -> some View {
        let selected = carModel.state.selectedMenuPart
        return CardSection(title: "") {
            ForEach(state.parts, id: \.part) { row in
                if let route = partRoute(row.part, id: id) {
                    LinkRow(route: route) {
                        PartRowContent(row: row, battery: GaragePartsKt.hasBattery(fuelType: car.fuelType))
                    }
                    .id(row.part)
                    .background(selected == row.part ? Color.accentColor.opacity(0.15) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                    Divider()
                }
            }
        }
    }

    private func appointments(_ state: GarageCarState) -> some View {
        CardSection(title: "") {
            NavigationLink {
                CarAppointmentsScreen(assetId: id)
            } label: {
                HStack {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(tr("appointments_card_title"))
                            if let next = state.nextAppointment {
                                Text(next)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    } icon: {
                        Image(systemName: "calendar")
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private func tasks(_ state: GarageCarState) -> some View {
        CardSection(title: tr("asset_tasks_title")) {
            NavigationLink(value: Route.taskNew(id)) {
                AddIcon(label: tr("asset_add_task"))
            }
        } content: {
            if state.tasks.isEmpty {
                Text(tr("asset_tasks_empty_title"))
                    .foregroundStyle(.secondary)
            }
            ForEach(state.tasks, id: \.id) { line in
                LinkRow(route: Route.task(line.id)) {
                    TaskLineRow(line: line)
                }
                Divider()
            }
            Button {
                settingUp = true
            } label: {
                Label(tr("vehicle_setup_open"), systemImage: "calendar.badge.plus")
            }
        }
    }

    private func bills(_ state: GarageCarState) -> some View {
        CardSection(title: tr("garage_bills_title")) {
            if let unavailable = state.billsUnavailable {
                Text(unavailable)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else if state.bills.isEmpty {
                Text(tr("garage_bills_empty_title"))
                    .foregroundStyle(.secondary)
            }
            ForEach(state.bills, id: \.id) { bill in
                LinkRow(route: Route.cost(bill.id)) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(bill.title)
                                .lineLimit(1)
                            Text(bill.meta)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer()
                        Text(bill.amount)
                            .foregroundStyle(bill.refund ? Tone.green : Color.primary)
                    }
                }
                Divider()
            }
        }
    }
}

/// The route a part of the car opens; nil for one this app does not know.
func partRoute(_ part: String, id: String) -> Route? {
    switch part {
    case "tires": return Route.vehicleTires(id)
    case "service": return Route.carService(id)
    case "energy": return Route.vehicleFuel(id)
    case "papers": return Route.carPapers(id)
    case "accessories": return Route.carAccessories(id)
    default: return nil
    }
}

private func partSymbol(_ part: String, battery: Bool) -> String {
    switch part {
    case "tires": return "circle.dotted"
    case "service": return "wrench.and.screwdriver"
    case "energy": return battery ? "bolt.car" : "fuelpump"
    case "papers": return "doc.text"
    case "accessories": return "shippingbox"
    default: return "gauge.with.dots.needle.bottom.50percent"
    }
}

private struct PartRowContent: View {
    let row: GaragePartRow
    let battery: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: partSymbol(row.part, battery: battery))
                .frame(width: 28)
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.label)
                    .lineLimit(1)
                Text(row.status)
                    .font(.footnote)
                    .foregroundStyle(Tone.color(row.tone))
                    .lineLimit(2)
            }
        }
        .contentShape(Rectangle())
    }
}

private struct CarEditRequest: Identifiable {
    let id = UUID()
}
