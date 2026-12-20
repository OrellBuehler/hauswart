import shared
import SwiftUI

/// The accessories of a car: devices linked to it. Add one, link an existing one, unlink.
struct AccessoriesScreen: View {
    private let carId: String
    @StateObject private var model: Observed<AccessoriesStore, AccessoriesState>
    @State private var creating: AssetCreation?
    @State private var editingId: AccessoryEditRequest?
    @State private var linking = false

    init(carId: String) {
        self.carId = carId
        _model = StateObject(wrappedValue: Observed(AccessoriesStore(app: AppEnv.app, carId: carId)))
    }

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(tr("garage_part_accessories"))
            .navigationBarTitleDisplayMode(.inline)
            .sheet(item: $creating) { creation in
                AssetEditScreen(id: nil, kind: creation.kind, roomId: creation.roomId, parentId: creation.parentId)
            }
            .sheet(item: $editingId) { request in
                AssetEditScreen(id: request.assetId, kind: "device", roomId: nil, parentId: nil)
            }
            .sheet(isPresented: $linking) {
                LinkAccessorySheet(state: model.state, store: model.store)
            }
    }

    @ViewBuilder
    private func content(_ state: AccessoriesState) -> some View {
        if state.loading {
            LoadingView()
        } else if let error = state.error, state.carName.isEmpty {
            ErrorView(error: error) { model.store.refresh() }
        } else {
            List {
                if let text = state.offlineText {
                    Section {
                        OfflineNote(text: text)
                    }
                }
                if state.notice != nil {
                    Section {
                        NoticeBanner(notice: state.notice, undo: { model.store.undo() }, dismiss: { model.store.dismissNotice() })
                    }
                }
                if state.error != nil {
                    Section {
                        ErrorBanner(error: state.error)
                    }
                }
                if state.actionError != nil {
                    Section {
                        ErrorBanner(error: state.actionError)
                    }
                }
                Section {
                    Button {
                        creating = AssetCreation(kind: "device", roomId: nil, parentId: carId)
                    } label: {
                        Label(tr("garage_accessories_add"), systemImage: "plus")
                    }
                    Button {
                        model.store.openLinker()
                        linking = true
                    } label: {
                        Label(tr("garage_accessories_link"), systemImage: "link")
                    }
                }
                if state.total == 0 {
                    EmptyStateView(
                        title: tr("garage_accessories_empty_title"),
                        message: tr("garage_accessories_empty_body"),
                        systemImage: "shippingbox"
                    )
                } else {
                    if state.hasArchived {
                        Section {
                            Toggle(tr("garage_show_archived"), isOn: archivedBinding)
                        }
                    }
                    Section {
                        if state.onlyArchived {
                            Text(tr("garage_accessories_all_archived"))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        ForEach(state.rows, id: \.id) { row in
                            NavigationLink(value: Route.asset(row.id)) {
                                AccessoryRowView(row: row)
                            }
                            .opacity(state.busyId == row.id || row.archived ? 0.6 : 1)
                            .disabled(state.busyId == row.id)
                            .swipeActions(edge: .trailing) {
                                Button {
                                    model.store.unlink(id: row.id)
                                } label: {
                                    Label(tr("garage_accessory_unlink"), systemImage: "link.badge.minus")
                                }
                                .tint(.orange)
                                Button {
                                    editingId = AccessoryEditRequest(assetId: row.id)
                                } label: {
                                    Label(tr("common_edit"), systemImage: "pencil")
                                }
                            }
                            .contextMenu {
                                Button {
                                    editingId = AccessoryEditRequest(assetId: row.id)
                                } label: {
                                    Label(tr("common_edit"), systemImage: "pencil")
                                }
                                Button {
                                    model.store.unlink(id: row.id)
                                } label: {
                                    Label(tr("garage_accessory_unlink"), systemImage: "link.badge.minus")
                                }
                            }
                        }
                    } footer: {
                        Text(tr("garage_accessories_count", ["count": String(state.rows.count)]))
                    }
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

private struct AccessoryEditRequest: Identifiable {
    let id = UUID()
    let assetId: String
}

private struct AccessoryRowView: View {
    let row: AccessoryRow

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: assetKindSymbol(row.kind))
                .frame(width: 28)
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.name)
                    .lineLimit(1)
                if !row.subtitle.isEmpty {
                    Text(row.subtitle)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if let purchased = row.purchased {
                    Text(purchased)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if row.archived {
                    Badge(text: tr("asset_archived"))
                } else if let warranty = row.warranty {
                    Badge(text: warranty.label, color: Tone.color(warranty.tone))
                }
            }
        }
    }
}

/// The picker that links an existing device to the car. The store and its state belong to the accessories screen.
private struct LinkAccessorySheet: View {
    let state: AccessoriesState
    let store: AccessoriesStore
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var selected = ""
    @State private var chooseHint = false

    var body: some View {
        SheetForm(
            title: tr("garage_accessory_link_title"),
            saveLabel: tr("garage_accessory_link_submit"),
            saving: state.linking,
            draft: state.candidatesLoading ? nil : AnyHashable(selected),
            onSave: {
                if selected.isEmpty {
                    chooseHint = true
                } else {
                    store.link(id: selected)
                }
            }
        ) {
            Section {
                Text(tr("garage_accessory_link_description", ["vehicle": state.carName]))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if state.candidatesLoading {
                Section {
                    ProgressView()
                }
            } else if let error = state.candidatesError {
                Section {
                    ErrorBanner(error: error)
                }
            } else if state.candidates.isEmpty {
                Section {
                    Text(tr("garage_accessory_link_empty"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } else {
                Section(tr("garage_accessory_link_list")) {
                    if state.candidates.count >= 7 {
                        TextField(tr("picker_search"), text: $query)
                            .autocorrectionDisabled()
                    }
                    ForEach(shown, id: \.id) { candidate in
                        Button {
                            selected = candidate.id
                            chooseHint = false
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(candidate.name)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    if !candidate.detail.isEmpty {
                                        Text(candidate.detail)
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    if let hint = candidate.moveHint {
                                        Text(hint)
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(3)
                                    }
                                }
                                Spacer()
                                if selected == candidate.id {
                                    Image(systemName: "checkmark")
                                        .foregroundStyle(.tint)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .selectedTrait(selected == candidate.id)
                    }
                    if chooseHint {
                        FieldError(text: tr("garage_accessory_link_choose"))
                    }
                }
            }
            if state.linkError != nil {
                Section {
                    ErrorBanner(error: state.linkError)
                }
            }
        }
        .onChange(of: state.linkedId) { _, linkedId in
            if linkedId != nil { dismiss() }
        }
    }

    private var shown: [LinkCandidate] {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        if needle.isEmpty { return state.candidates }
        return state.candidates.filter {
            $0.name.lowercased().contains(needle) || $0.detail.lowercased().contains(needle)
        }
    }
}
