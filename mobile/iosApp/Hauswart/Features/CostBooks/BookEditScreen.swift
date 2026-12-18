import shared
import SwiftUI

/// What the book form holds, as Swift values the fields bind to; `kotlin` is the form the store takes.
struct BookFields {
    var name = ""
    var icon = ""
    var defaultSplitMode = "ownership"
    var taxRelevant = false
    var ownPeople = false
    var people: [BookPersonForm] = []

    init() {}

    init(_ form: BookForm) {
        name = form.name
        icon = form.icon
        defaultSplitMode = form.defaultSplitMode
        taxRelevant = form.taxRelevant
        ownPeople = form.ownPeople
        people = form.people
    }

    var kotlin: BookForm {
        BookForm(
            name: name,
            icon: icon,
            defaultSplitMode: defaultSplitMode,
            taxRelevant: taxRelevant,
            ownPeople: ownPeople,
            people: people
        )
    }
}

/// Makes a cost book (`id` nil) or changes one. Presented as a sheet.
struct BookEditScreen: View {
    @StateObject private var model: Observed<BookEditStore, BookEditState>
    @Environment(\.dismiss) private var dismiss

    @State private var loaded = false
    @State private var fields = BookFields()

    init(id: String?) {
        _model = StateObject(wrappedValue: Observed(BookEditStore(app: AppEnv.app, id: id)))
    }

    var body: some View {
        let state = model.state
        NavigationStack {
            content(state)
                .navigationTitle(state.isNew ? tr("costbook_create_title") : tr("costbook_edit_title"))
                .navigationBarTitleDisplayMode(.inline)
                .formToolbar(
                    saving: state.saving,
                    canSave: loaded,
                    draft: loaded ? AnyHashable(fields.kotlin) : nil,
                    onCancel: { dismiss() },
                    onSave: { model.store.save(form: fields.kotlin) }
                )
        }
        .onAppear { fill(state.initial) }
        .onChange(of: state.initial) { _, initial in
            fill(initial)
        }
        .onChange(of: state.savedId) { _, savedId in
            if savedId != nil { dismiss() }
        }
    }

    @ViewBuilder
    private func content(_ state: BookEditState) -> some View {
        if let error = state.loadError {
            ErrorView(error: error) { model.store.retry() }
        } else if !loaded {
            LoadingView()
        } else {
            form(state)
        }
    }

    private func form(_ state: BookEditState) -> some View {
        let view = model.store.view(form: fields.kotlin)
        return Form {
            if state.error != nil {
                Section {
                    ErrorBanner(error: state.error)
                }
            }
            Section {
                TextEntry(
                    label: tr("costbook_name"),
                    text: $fields.name,
                    error: state.fieldErrors["name"],
                    capitalization: .words
                )
            } footer: {
                Text(tr(state.isNew ? "costbook_create_description" : "costbook_edit_description"))
            }
            if let people = view.people {
                BookPeopleSection(
                    people: people,
                    onOwn: { fields = BookFields(model.store.setOwnPeople(form: fields.kotlin, own: $0)) },
                    onToggleMember: { fields = BookFields(model.store.toggleMember(form: fields.kotlin, userId: $0)) },
                    onArchive: { key, archived in
                        fields = BookFields(
                            model.store.setPersonArchived(form: fields.kotlin, key: key, archived: archived)
                        )
                    },
                    onRemove: { fields = BookFields(model.store.removePerson(form: fields.kotlin, key: $0)) },
                    onRename: { key, name in
                        fields = BookFields(model.store.renameOutside(form: fields.kotlin, key: key, name: name))
                    },
                    onAdd: { name in
                        let problem = model.store.nameProblem(form: fields.kotlin, name: name)
                        if problem == nil {
                            fields = BookFields(model.store.addOutside(form: fields.kotlin, name: name))
                        }
                        return problem
                    },
                    onArchiveConflicting: { fields = BookFields(model.store.archiveConflicting(form: fields.kotlin)) }
                )
            }
            MoreSections(filled: Int(view.moreFilled), summary: view.moreSummary, invalid: view.moreInvalid) {
                Section {
                    Picker(tr("costbook_icon"), selection: $fields.icon) {
                        Text(tr("m_costbooks_icon_none")).tag("")
                        ForEach(state.icons, id: \.value) { icon in
                            Text(icon.label).tag(icon.value)
                        }
                    }
                }
                Section {
                    Picker(tr("costbook_default_split"), selection: $fields.defaultSplitMode) {
                        ForEach(view.splits, id: \.value) { split in
                            Text(split.label).tag(split.value)
                        }
                    }
                } footer: {
                    Text(view.splitHint)
                }
                Section {
                    ToggleEntry(
                        label: tr("costbook_tax_relevant"),
                        isOn: $fields.taxRelevant,
                        hint: tr("costbook_tax_relevant_hint")
                    )
                }
            }
        }
    }

    private func fill(_ initial: BookForm?) {
        guard !loaded, let initial else { return }
        fields = BookFields(initial)
        loaded = true
    }
}
