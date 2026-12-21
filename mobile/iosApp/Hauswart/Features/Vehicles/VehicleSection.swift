import shared
import SwiftUI

/// The vehicle's facts (plate, VIN, registration, fuel, tire sizes, location, cost book, notes) as a card, and the
/// way to the form that edits them. Shows nothing for an asset that is no vehicle.
struct VehicleDetailsCard: View {
    private let assetId: String
    @StateObject private var model: Observed<VehicleSectionStore, VehicleSectionState>
    @State private var editing = false

    init(assetId: String) {
        self.assetId = assetId
        _model = StateObject(wrappedValue: Observed(VehicleSectionStore(app: AppEnv.app, assetId: assetId)))
    }

    var body: some View {
        let state = model.state
        if !state.notVehicle {
            CardSection(title: tr("vehicle_card_title")) {
                content(state)
            }
            .sheet(isPresented: $editing) {
                VehicleEditScreen(assetId: assetId)
            }
        }
    }

    @ViewBuilder
    private func content(_ state: VehicleSectionState) -> some View {
        if state.loading {
            ProgressView()
        } else if let error = state.error {
            ErrorBanner(error: error)
            Button(tr("common_retry")) { model.store.refresh() }
        } else {
            OfflineNote(text: state.offlineText)
            ValueRow(label: tr("vehicle_plate"), value: state.plate)
            if state.facts.isEmpty {
                Text(tr("vehicle_facts_empty"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            ForEach(state.facts, id: \.label) { fact in
                VehicleFactRow(fact: fact)
            }
            ValueRow(label: tr("vehicle_notes"), value: state.notes, markdown: true)
            Button {
                editing = true
            } label: {
                Label(tr("m_vehicle_edit_action"), systemImage: "pencil")
            }
        }
    }
}
