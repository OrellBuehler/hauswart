package ch.orellbuehler.hauswart.feature.widgets

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.TOPIC_RECONNECTED
import ch.orellbuehler.hauswart.core.StoreSubscription
import ch.orellbuehler.hauswart.feature.appointments.AppointmentKeys
import ch.orellbuehler.hauswart.feature.appointments.fetchPlannedAppointments
import ch.orellbuehler.hauswart.feature.dashboard.DashboardKeys
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

/**
 * Makes the [WidgetSnapshot] the widgets of the phone show, as the text the platform puts where they can read it. The app hands
 * over a new one when it starts or comes forward, when it is awake in the background, and whenever something the widgets
 * show changes while it runs.
 */
class WidgetFeed(
    private val app: HauswartApp,
    private val clock: () -> Long = ::nowMillis,
) {
    /** With the real clock; Swift cannot use the default argument above. */
    constructor(app: HauswartApp) : this(app, ::nowMillis)

    /** What the device knows now, without asking the server. */
    internal suspend fun kept(): WidgetSnapshot {
        if (!signedIn()) return signedOutSnapshot()
        app.household.recall()
        app.outbox.ensureLoaded()
        val dashboard = app.offline.load(DashboardKeys.DASHBOARD.name, DashboardKeys.DASHBOARD.serializer)?.value
        if (dashboard == null || app.household.info.value == null) return emptySnapshot()
        val appointments =
            app.offline
                .load(AppointmentKeys.PLANNED.name, AppointmentKeys.PLANNED.serializer)
                ?.value
                .orEmpty()
        val tasks =
            app.offline
                .load(TaskKeys.LIST.name, TaskKeys.LIST.serializer)
                ?.value
                .orEmpty()
        return widgetSnapshot(
            WidgetInput(
                dashboard = dashboard,
                snoozed = tasks.filter { it.archivedAt == null && it.state?.status == "snoozed" },
                appointments = appointments,
                settled = waiting(),
                people = app.household.members.associate { it.id to it.name },
                timeZone = app.household.timezone,
                now = clock(),
            ),
        )
    }

    /** What the server says now; without an answer what the device knows. Never throws. */
    internal suspend fun fresh(): WidgetSnapshot {
        if (signedIn() && !app.connection.unreachable) {
            try {
                app.household.get()
                val reads = app.reads()
                reads.read(DashboardKeys.DASHBOARD) { app.api.dashboard.dashboard() }
                reads.read(AppointmentKeys.PLANNED) { fetchPlannedAppointments(app) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // [HauswartApp.connection] has noted a missing answer; the widgets keep what the device knows, which says when it is too old.
            }
        }
        return kept()
    }

    /** [kept] for the platform: [onDone] gets the text on the main thread. */
    fun current(onDone: (String) -> Unit) {
        app.background.launch { onDone(encode(kept())) }
    }

    /** [fresh] for the platform: [onDone] gets the text on the main thread. */
    fun refresh(onDone: (String) -> Unit) {
        app.background.launch { onDone(encode(fresh())) }
    }

    /**
     * Hands over a new text until the subscription is cancelled: a moment after something was changed, at once when an action
     * of the person waits for the server (its task is settled for them), and when somebody signs in or out or picks another language.
     */
    fun watch(onSnapshot: (String) -> Unit): StoreSubscription {
        val job =
            app.background.launch {
                val fetching = Latest(this)
                val local = Latest(this)
                launch {
                    app.changes.collect { topic ->
                        if (topic in TOPICS) fetching.run(DEBOUNCE_MS) { onSnapshot(encode(fresh())) }
                    }
                }
                launch {
                    var before = waiting()
                    app.outbox.state.map { waiting() }.distinctUntilChanged().collect { now ->
                        val added = (now - before).isNotEmpty()
                        val gone = (before - now).isNotEmpty()
                        before = now
                        if (added) local.run(0) { onSnapshot(encode(kept())) }
                        if (gone) fetching.run(DEBOUNCE_MS) { onSnapshot(encode(fresh())) }
                    }
                }
                combine(
                    app.session.state
                        .map { it.signedIn }
                        .distinctUntilChanged(),
                    app.localeFlow,
                ) { signedIn, locale ->
                    signedIn to
                        locale
                }.drop(1)
                    .collect { local.run(0) { onSnapshot(encode(kept())) } }
            }
        return StoreSubscription(job)
    }

    private fun signedIn(): Boolean = app.session.state.value.signedIn

    /** The tasks with an action that waits in the outbox or is on its way. */
    private fun waiting(): Set<String> =
        app.outbox.state.value.items
            .filter { it.status == STATUS_PENDING }
            .mapNotNull { it.target }
            .filter { it.startsWith(TASK_TARGET) }
            .mapTo(HashSet()) { it.removePrefix(TASK_TARGET) }

    /** Runs the last thing it was given, a moment later; an earlier one that has not finished is dropped. */
    private class Latest(
        private val scope: CoroutineScope,
    ) {
        private var job: Job? = null

        fun run(
            waitMs: Long,
            block: suspend () -> Unit,
        ) {
            job?.cancel()
            job =
                scope.launch {
                    delay(waitMs)
                    block()
                }
        }
    }

    internal companion object {
        const val DEBOUNCE_MS = 2_000L
        const val TASK_TARGET = "tasks/"
        val TOPICS = setOf("tasks", "appointments", "costs", TOPIC_RECONNECTED)
        private val JSON = Json { encodeDefaults = true }

        fun encode(snapshot: WidgetSnapshot): String = JSON.encodeToString(WidgetSnapshot.serializer(), snapshot)
    }
}
