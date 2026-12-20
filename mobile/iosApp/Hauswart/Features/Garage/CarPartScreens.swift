import shared
import SwiftUI

/// Engine and service: the odometer history, the service log and the notes for the next appointment.
struct CarServiceScreen: View {
    let id: String

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                CardSection(title: "") {
                    LinkRow(route: Route.vehicleOdometer(id)) {
                        Label(tr("m_vehicle_link_odometer"), systemImage: "gauge")
                    }
                }
                AssetServiceLogSection(assetId: id)
                AssetNotesSection(assetId: id)
            }
            .padding()
        }
        .background(Color(.systemGroupedBackground))
        .navigationTitle(tr("garage_part_service"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Body and papers: the vehicle's details, its insurance policies, care hints, contacts and parts; files, linked
/// documents and comments are one row away (the shared sections are `List` sections).
struct CarPapersScreen: View {
    let id: String

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                VehicleDetailsCard(assetId: id)
                CarPoliciesCard(assetId: id)
                AssetHintsSection(assetId: id)
                AssetContactsSection(assetId: id)
                AssetPartsSection(assetId: id)
                CardSection(title: "") {
                    NavigationLink {
                        CarFilesScreen(assetId: id)
                    } label: {
                        HStack {
                            Label(tr("m_car_files"), systemImage: "paperclip")
                                .lineLimit(2)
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
            .padding()
        }
        .background(Color(.systemGroupedBackground))
        .navigationTitle(tr("garage_part_papers"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct CarPoliciesCard: View {
    @StateObject private var model: Observed<AssetPoliciesStore, AssetPoliciesState>

    init(assetId: String) {
        _model = StateObject(wrappedValue: Observed(AssetPoliciesStore(app: AppEnv.app, assetId: assetId)))
    }

    var body: some View {
        let state = model.state
        CardSection(title: tr("insurance_title")) {
            OfflineNote(text: state.offlineText)
            if let error = state.error {
                ErrorBanner(error: error)
                Button(tr("common_retry")) { model.store.refresh() }
            } else if state.loading {
                ProgressView()
            } else if state.rows.isEmpty {
                Text(tr("garage_status_policies_none"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            ForEach(state.rows, id: \.id) { row in
                LinkRow(route: Route.insurancePolicy(row.id)) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.title)
                            .lineLimit(1)
                        Text(row.subtitle)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        if let deadline = row.deadline {
                            Text(deadline)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Text(row.premium)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                Divider()
            }
        }
    }
}

/// The planned appointments of the car (the shared section is a `List` section).
struct CarAppointmentsScreen: View {
    let assetId: String

    var body: some View {
        List {
            AppointmentsSection(assetId: assetId)
        }
        .navigationTitle(tr("appointments_card_title"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The car's files, linked documents and comments.
private struct CarFilesScreen: View {
    let assetId: String

    var body: some View {
        List {
            AttachmentsSection(ownerType: "asset", ownerId: assetId)
            DocumentLinksSection(ownerType: "asset", ownerId: assetId)
            CommentsSection(ownerType: "asset", ownerId: assetId)
        }
        .navigationTitle(tr("m_car_files"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
