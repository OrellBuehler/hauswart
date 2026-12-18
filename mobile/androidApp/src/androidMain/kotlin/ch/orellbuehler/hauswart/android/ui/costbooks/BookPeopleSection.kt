package ch.orellbuehler.hauswart.android.ui.costbooks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.android.ui.components.CheckboxRow
import ch.orellbuehler.hauswart.android.ui.components.ChipRow
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.costs.SingleChips
import ch.orellbuehler.hauswart.feature.costbooks.BookEditStore
import ch.orellbuehler.hauswart.feature.costbooks.BookForm
import ch.orellbuehler.hauswart.feature.costbooks.BookPeopleView
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.i18n.tr

private const val MODE_HOUSEHOLD = "household"
private const val MODE_OWN = "own"

/**
 * Who is in the book: everybody in the household, or people of its own (some of the household's members and people outside it).
 * The edits are the store's; the screen keeps the form.
 */
@Composable
fun BookPeopleSection(
    people: BookPeopleView,
    form: BookForm,
    store: BookEditStore,
    onForm: (BookForm) -> Unit,
    modifier: Modifier = Modifier,
) {
    var newName by remember { mutableStateOf("") }
    var newNameError by remember { mutableStateOf<String?>(null) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr("costbook_people_title"), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
        Text(tr("costbook_people_mode"), style = MaterialTheme.typography.labelLarge)
        SingleChips(
            options = listOf(CostOption(MODE_HOUSEHOLD, tr("costbook_people_household")), CostOption(MODE_OWN, tr("costbook_people_own"))),
            selected = if (people.own) MODE_OWN else MODE_HOUSEHOLD,
            onSelect = { onForm(store.setOwnPeople(form, it == MODE_OWN)) },
        )
        Text(people.modeHint, style = MaterialTheme.typography.bodySmall, color = muted)
        people.entriesHint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted) }
        if (people.own) {
            Text(tr("costbook_people_members"), style = MaterialTheme.typography.labelLarge)
            people.members.forEach { member ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CheckboxRow(
                        label = member.name,
                        checked = member.ticked,
                        onChange = { onForm(store.toggleMember(form, member.userId)) },
                        modifier = Modifier.weight(1f),
                    )
                    if (member.ticked) {
                        TextButton(onClick = { onForm(store.setPersonArchived(form, member.key, !member.archived)) }) {
                            Text(member.archiveLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
            Text(tr("costbook_people_outside"), style = MaterialTheme.typography.labelLarge)
            if (people.outside.isEmpty()) {
                Text(
                    tr("costbook_people_outside_empty"),
                    style = MaterialTheme.typography.bodySmall,
                    color = muted,
                )
            }
            people.outside.forEach { row ->
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    TextField(
                        label = tr("costbook_people_name"),
                        value = row.name,
                        onChange = { onForm(store.renameOutside(form, row.key, it)) },
                        error = row.nameError,
                        capitalization = KeyboardCapitalization.Words,
                    )
                    ChipRow {
                        TextButton(onClick = { onForm(store.setPersonArchived(form, row.key, !row.archived)) }) {
                            Text(row.archiveLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        TextButton(onClick = { onForm(store.removePerson(form, row.key)) }) {
                            Text(row.removeLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
            TextField(
                label = tr("costbook_people_add_label"),
                value = newName,
                onChange = {
                    newName = it
                    newNameError = null
                },
                error = newNameError,
                hint = tr("costbook_people_add_placeholder"),
                capitalization = KeyboardCapitalization.Words,
            )
            Button(
                onClick = {
                    val problem = store.nameProblem(form, newName)
                    newNameError = problem
                    if (problem == null) {
                        onForm(store.addOutside(form, newName))
                        newName = ""
                    }
                },
            ) { Text(tr("costbook_people_add"), maxLines = 1) }
            Text(people.count, style = MaterialTheme.typography.bodySmall, color = muted)
            people.archivedHint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted) }
        }
        people.error?.let { InlineError(it) }
        if (people.conflicts.isNotEmpty()) {
            OutlinedCard {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(tr("costbook_people_conflict"), style = MaterialTheme.typography.bodyMedium)
                    people.conflicts.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
                    Button(
                        onClick = { onForm(store.archiveConflicting(form)) },
                    ) { Text(tr("costbook_people_conflict_archive"), maxLines = 1) }
                }
            }
        }
    }
}
