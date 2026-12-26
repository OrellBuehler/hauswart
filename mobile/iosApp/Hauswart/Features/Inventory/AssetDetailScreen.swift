import shared
import SwiftUI

struct AssetDetailScreen: View {
    private let id: String
    private let part: String?
    @StateObject private var model: Observed<AssetDetailStore, AssetDetailState>
    @Environment(\.dismiss) private var dismiss
    @State private var editing: AssetEditRequest?
    @State private var confirmingDelete = false

    init(id: String, part: String?) {
        self.id = id
        self.part = part
        _model = StateObject(wrappedValue: Observed(AssetDetailStore(app: AppEnv.app, id: id)))
    }

    var body: some View {
        if model.state.asset?.isVehicle == true {
            if let partName = part, let route = partRoute(partName, id: id) {
                destination(for: route)
            } else {
                CarScreen(id: id)
            }
        } else {
            detail(model.state)
        }
    }

    @ViewBuilder
    private func detail(_ state: AssetDetailState) -> some View {
        content(state)
            .navigationTitle(state.asset?.name ?? tr("nav_inventory"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let asset = state.asset {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Button {
                                editing = AssetEditRequest()
                            } label: {
                                Label(tr("common_edit"), systemImage: "pencil")
                            }
                            Button {
                                model.store.toggleArchive()
                            } label: {
                                Label(
                                    asset.archived ? tr("asset_restore") : tr("asset_archive"),
                                    systemImage: asset.archived ? "tray.and.arrow.up" : "archivebox"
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
                AssetEditScreen(id: id, kind: "device", roomId: nil, parentId: nil)
            }
            .confirmDelete(
                tr("asset_delete_title"),
                message: tr("asset_delete_description", ["name": state.asset?.name ?? ""]),
                isPresented: $confirmingDelete
            ) {
                model.store.delete()
            }
            .onChange(of: state.deleted) { _, deleted in
                if deleted { dismiss() }
            }
    }

    @ViewBuilder
    private func content(_ state: AssetDetailState) -> some View {
        if let asset = state.asset {
            ScrollView {
                VStack(spacing: 16) {
                    OfflineNote(text: state.offlineText)
                    if state.waitingText != nil || state.refusedText != nil {
                        CardSection(title: "") {
                            PendingHints(waitingText: state.waitingText, refusedText: state.refusedText)
                        }
                    }
                    if state.notice != nil && !state.deleted {
                        CardSection(title: "") {
                            NoticeBanner(notice: state.notice, dismiss: { model.store.dismissNotice() })
                        }
                    }
                    if state.actionError != nil {
                        CardSection(title: "") {
                            ErrorBanner(error: state.actionError)
                        }
                    }
                    header(asset)
                    accessoryOf(asset)
                    AssetOnPlanCard(assetId: id)
                    if asset.hasFacts {
                        facts(asset)
                    }
                    tasks(state)
                    AssetNotesSection(assetId: id)
                    AssetHintsSection(assetId: id)
                    AssetContactsSection(assetId: id)
                    AssetPartsSection(assetId: id)
                    AssetServiceLogSection(assetId: id)
                    AssetExtras(assetId: id)
                }
                .padding()
            }
            .background(Color(.systemGroupedBackground))
            .pullToRefresh { model.store.refresh() }
        } else if let error = state.error {
            ErrorView(error: error) { model.store.refresh() }
        } else {
            LoadingView()
        }
    }

    private func header(_ asset: AssetView) -> some View {
        CardSection(title: "") {
            Label(asset.name, systemImage: assetKindSymbol(asset.kind))
                .font(.headline)
            LabeledContent(tr("asset_kind"), value: asset.plate == nil ? asset.kindLabel : asset.kindLabel + " · " + (asset.plate ?? ""))
            if let roomId = asset.roomId, let roomName = asset.roomName {
                LinkRow(route: Route.room(roomId)) {
                    LabeledContent(tr("asset_room"), value: roomName)
                }
            }
            if asset.archived {
                Badge(text: tr("asset_archived"))
            }
        }
    }

    @ViewBuilder
    private func accessoryOf(_ asset: AssetView) -> some View {
        if let parentId = asset.parentId, let parentName = asset.parentName {
            CardSection(title: "") {
                LinkRow(route: Route.carAccessories(parentId)) {
                    Label(tr("asset_accessory_of", ["name": parentName]), systemImage: "car")
                }
            }
        }
    }

    private func facts(_ asset: AssetView) -> some View {
        CardSection(title: tr("asset_facts_title")) {
            if let warranty = asset.warranty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(tr("asset_warranty"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Badge(text: warranty.label, color: Tone.color(warranty.tone))
                    if let daysText = warranty.daysText {
                        Text(daysText)
                            .font(.footnote)
                    }
                    if let detail = asset.warrantyDetail {
                        Text(detail)
                            .font(.footnote)
                    }
                    if asset.warrantyFromDocument {
                        Text(tr("asset_warranty_from_document"))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            ForEach(asset.facts, id: \.label) { fact in
                ValueRow(label: fact.label, value: fact.value)
            }
            if asset.showOnEmergency {
                LabeledContent(tr("asset_emergency_short"), value: tr("common_yes"))
            }
            ValueRow(label: tr("asset_notes"), value: asset.notes, markdown: true)
        }
    }

    private func tasks(_ state: AssetDetailState) -> some View {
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
        }
    }
}

private struct AssetEditRequest: Identifiable {
    let id = UUID()
}
