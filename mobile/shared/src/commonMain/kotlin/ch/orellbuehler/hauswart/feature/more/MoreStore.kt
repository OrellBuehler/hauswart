package ch.orellbuehler.hauswart.feature.more

import ch.orellbuehler.hauswart.FEATURE_ACTIVITY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.launch

/** [id] names the destination (`appointments`, `inventory`, ...); the apps map it to a screen. */
data class MoreItem(
    val id: String,
    val title: String,
    /** A count to show next to the title (the unsent items), null for none. */
    val badge: String? = null,
)

data class MoreGroup(
    val title: String,
    val items: List<MoreItem>,
)

data class MoreState(
    val userName: String,
    val username: String,
    val groups: List<MoreGroup>,
    /** The person has a working connection to a document system; the "Documents" row waits for it, as in the web sidebar. */
    val documentSystem: Boolean = false,
    /** How many items wait in the outbox or were refused; the row "Noch nicht gesendet" shows while it is above 0. */
    val unsent: Int = 0,
    /** The server keeps who changed what; one from before that has no row for it. */
    val activity: Boolean = false,
)

private val DOCUMENT_PROVIDERS = setOf("paperless")

/**
 * The navigation list behind the "more" tab: everything that is not a tab, grouped like the web sidebar. The
 * "Documents" row is shown only while the person has a document system connected.
 */
class MoreStore(
    private val app: HauswartApp,
) : Store<MoreState>(
        run {
            val user = app.session.user
            MoreState(
                userName = user?.displayName?.ifBlank { null } ?: user?.username ?: "",
                username = user?.username ?: "",
                groups =
                    moreGroups(
                        documentSystem = false,
                        unsent = app.outbox.state.value.items.size,
                        activity = FEATURE_ACTIVITY in app.household.features,
                    ),
                unsent = app.outbox.state.value.items.size,
                activity = FEATURE_ACTIVITY in app.household.features,
            )
        },
    ) {
    init {
        onChange(app, "documents", "integrations") { load() }
        load()
        scope.launch {
            val activity = app.household.supports(FEATURE_ACTIVITY)
            update { it.copy(activity = activity, groups = moreGroups(it.documentSystem, it.unsent, activity)) }
        }
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect { outbox ->
                val unsent = outbox.items.size
                update { it.copy(unsent = unsent, groups = moreGroups(it.documentSystem, unsent, it.activity)) }
            }
        }
    }

    private fun load() {
        launch({ _ -> show(false) }) {
            val usable =
                app.api.integrations
                    .integrationsList()
                    .items
                    .any { it.kind in DOCUMENT_PROVIDERS && it.available && it.configured && it.enabled }
            show(usable)
        }
    }

    private fun show(documentSystem: Boolean) {
        update { it.copy(documentSystem = documentSystem, groups = moreGroups(documentSystem, it.unsent, it.activity)) }
    }
}

private fun item(id: String) = MoreItem(id, tr("nav_$id"))

fun moreGroups(
    documentSystem: Boolean = false,
    unsent: Int = 0,
    activity: Boolean = false,
): List<MoreGroup> =
    listOf(
        MoreGroup(
            tr("nav_group_overview"),
            listOfNotNull(
                if (unsent > 0) MoreItem("outbox", tr("m_outbox_title"), unsent.toString()) else null,
                item("appointments"),
                if (activity) item("activity") else null,
            ),
        ),
        MoreGroup(
            tr("nav_group_home"),
            listOfNotNull(
                item("garage"),
                item("rooms"),
                item("plants"),
                item("docs"),
                if (documentSystem) item("documents") else null,
            ),
        ),
        MoreGroup(tr("nav_group_upkeep"), listOf(item("defects"), item("parts"), item("contacts"), item("emergency"))),
        MoreGroup(tr("nav_group_finance"), listOf(item("warranties"), item("insurance"))),
    )
