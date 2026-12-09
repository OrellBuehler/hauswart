import shared
import SwiftUI

/// Who is in the book: everybody in the household, or people of its own (some of the household's members and
/// people outside it). The edits are the store's; the screen keeps the form.
struct BookPeopleSection: View {
    let people: BookPeopleView
    let onOwn: (Bool) -> Void
    let onToggleMember: (String) -> Void
    let onArchive: (String, Bool) -> Void
    let onRemove: (String) -> Void
    let onRename: (String, String) -> Void
    /// Adds the person and answers nil, or answers why the name does not do.
    let onAdd: (String) -> String?
    let onArchiveConflicting: () -> Void

    @State private var newName = ""
    @State private var newNameError: String?

    var body: some View {
        Section {
            Picker(tr("costbook_people_mode"), selection: ownBinding) {
                Text(tr("costbook_people_household")).tag(false)
                Text(tr("costbook_people_own")).tag(true)
            }
            .pickerStyle(.segmented)
            Text(people.modeHint)
                .font(.footnote)
                .foregroundStyle(.secondary)
            if let hint = people.entriesHint {
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            FieldError(text: people.error)
        } header: {
            FormHeading(text: tr("costbook_people_title"))
        }
        if people.own {
            Section {
                ForEach(people.members, id: \.userId) { member in
                    HStack {
                        Toggle(member.name, isOn: memberBinding(member))
                        if member.ticked {
                            Button(member.archiveLabel) { onArchive(member.key, !member.archived) }
                                .buttonStyle(.borderless)
                                .font(.footnote)
                        }
                    }
                }
            } header: {
                FormHeading(text: tr("costbook_people_members"))
            }
            Section {
                if people.outside.isEmpty {
                    Text(tr("costbook_people_outside_empty"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                ForEach(people.outside, id: \.key) { row in
                    VStack(alignment: .leading, spacing: 4) {
                        TextEntry(
                            label: tr("costbook_people_name"),
                            text: nameBinding(row),
                            error: row.nameError,
                            capitalization: .words
                        )
                        HStack {
                            Button(row.archiveLabel) { onArchive(row.key, !row.archived) }
                                .buttonStyle(.borderless)
                            Spacer()
                            Button(row.removeLabel, role: .destructive) { onRemove(row.key) }
                                .buttonStyle(.borderless)
                        }
                        .font(.footnote)
                    }
                }
                TextEntry(
                    label: tr("costbook_people_add_label"),
                    text: $newName,
                    error: newNameError,
                    capitalization: .words
                )
                Button(tr("costbook_people_add")) {
                    newNameError = onAdd(newName)
                    if newNameError == nil { newName = "" }
                }
                .buttonStyle(.borderless)
            } header: {
                FormHeading(text: tr("costbook_people_outside"))
            } footer: {
                Text(people.count + (people.archivedHint.map { " · " + $0 } ?? ""))
            }
        }
        if !people.conflicts.isEmpty {
            Section {
                Text(tr("costbook_people_conflict"))
                ForEach(people.conflicts, id: \.self) { line in
                    Text(line)
                }
                Button(tr("costbook_people_conflict_archive")) { onArchiveConflicting() }
                    .buttonStyle(.borderless)
            }
        }
    }

    private var ownBinding: Binding<Bool> {
        Binding(
            get: { people.own },
            set: { onOwn($0) }
        )
    }

    private func memberBinding(_ member: BookMemberChoice) -> Binding<Bool> {
        Binding(
            get: { member.ticked },
            set: { _ in onToggleMember(member.userId) }
        )
    }

    private func nameBinding(_ row: BookOutsideRow) -> Binding<String> {
        Binding(
            get: { row.name },
            set: { onRename(row.key, $0) }
        )
    }
}
