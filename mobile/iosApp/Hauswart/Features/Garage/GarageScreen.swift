import shared
import SwiftUI

/// The household's cars: plate, odometer, mounted tires and the next task of each; a car opens its screen.
struct GarageScreen: View {
    @StateObject private var model = Observed(GarageListStore(app: AppEnv.app))
    @State private var creating: AssetCreation?
    @State private var openedCarId: String?

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(tr("nav_garage"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        creating = AssetCreation(kind: "vehicle", roomId: nil)
                    } label: {
                        Label(tr("vehicle_create"), systemImage: "plus")
                    }
                }
            }
            .sheet(item: $creating) { creation in
                AssetEditScreen(
                    id: nil,
                    kind: creation.kind,
                    roomId: creation.roomId,
                    parentId: creation.parentId,
                    onSaved: { savedId in openedCarId = savedId }
                )
            }
            .navigationDestination(item: $openedCarId) { carId in
                CarScreen(id: carId)
            }
    }

    @ViewBuilder
    private func content(_ state: GarageListState) -> some View {
        if state.loading {
            LoadingView()
        } else if let error = state.error, state.carCount == 0 {
            ErrorView(error: error) { model.store.refresh() }
        } else if state.carCount == 0 {
            List {
                if let text = state.offlineText {
                    Section {
                        OfflineNote(text: text)
                    }
                }
                ContentUnavailableView {
                    Label(tr("garage_empty_title"), systemImage: "car")
                } description: {
                    Text(tr("garage_empty_body"))
                } actions: {
                    Button(tr("vehicle_create")) {
                        creating = AssetCreation(kind: "vehicle", roomId: nil)
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
            .pullToRefresh { model.store.refresh() }
        } else {
            List {
                if let text = state.offlineText {
                    Section {
                        OfflineNote(text: text)
                    }
                }
                if state.error != nil {
                    Section {
                        ErrorBanner(error: state.error)
                    }
                }
                if state.hasArchived {
                    Section {
                        Toggle(tr("garage_show_archived"), isOn: archivedBinding)
                    }
                }
                Section {
                    if state.onlyArchived {
                        EmptyStateView(
                            title: tr("garage_archived_only_title"),
                            message: tr("garage_archived_only_body"),
                            systemImage: "archivebox"
                        )
                    }
                    ForEach(state.cars, id: \.id) { car in
                        NavigationLink(value: Route.car(car.id)) {
                            CarRowView(car: car)
                        }
                    }
                } footer: {
                    Text(state.countText)
                }
            }
            .pullToRefresh { model.store.refresh() }
        }
    }

    private var archivedBinding: Binding<Bool> {
        Binding(
            get: { model.state.showArchived },
            set: { model.store.setShowArchived(value: $0) }
        )
    }
}

private struct CarRowView: View {
    let car: CarRow

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "car")
                .frame(width: 28)
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(car.name)
                    .lineLimit(1)
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                if let nextTask = car.nextTask {
                    Text(nextTask)
                        .font(.footnote)
                        .foregroundStyle(Tone.color(car.nextTaskTone ?? ""))
                        .lineLimit(2)
                }
                if car.statsFailed {
                    Text(tr("m_garage_stats_failed"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if car.archived {
                    Badge(text: tr("asset_archived"))
                }
            }
        }
    }

    private var detail: String {
        var parts: [String] = []
        if let plate = car.plate {
            parts.append(plate)
        }
        parts.append(car.odometer)
        if let tire = car.tire {
            parts.append(tire)
        }
        return parts.joined(separator: " · ")
    }
}
