package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.FEATURE_SYNC
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.TOPIC_RECONNECTED
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.RequestPacing
import ch.orellbuehler.hauswart.api.generated.SyncState
import ch.orellbuehler.hauswart.feature.attachments.forgetFilesOf
import ch.orellbuehler.hauswart.feature.files.nowMillis
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.concurrent.Volatile
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/**
 * One area's share of the copy on the device: the topics of `GET /sync/state` its answers depend on, the cache keys it writes
 * (exact, or a prefix ending in `.*`), and what fetches and keeps them ([run]). It is run when a token of one of its [topics]
 * differs from the one stored for it, or, with [daily], when the day changed (for answers that were asked with a window of
 * dates). The sources are listed in one place, `ReplicaSources.kt`; a test fails when a [KeyGroup] declares a key that no
 * source writes.
 */
internal class ReplicaSource(
    val name: String,
    val topics: Set<String>,
    val keys: List<String>,
    val daily: Boolean = false,
    val run: suspend ReplicaRun.() -> Unit,
)

/** One item of a list whose details are fetched on their own: [stamp] says which version of it the details are for. */
internal class Detail(
    val id: String,
    /** What changed with the item: a detail is fetched again when this differs from what it was fetched for. */
    val stamp: String,
    /** Smaller first: what is more likely to be opened comes before the rest when the budget does not last. */
    val rank: Int = 0,
    /** Takes part in the rolling revalidation (`quota` of [ReplicaRun.details]): fetched again when it was verified longest ago. */
    val rolling: Boolean = false,
)

/**
 * The tokens a source was fetched for (only those the server sent: a topic without a token is not here, never as an empty
 * string), the day, and when a pass last found the source current.
 */
@Serializable
internal class SourceStamp(
    val tokens: Map<String, String>,
    val day: String,
    val verifiedAt: Long = 0,
)

/**
 * The version of an item's details and the day they were fetched, and the cache keys they are in (to remove them again).
 * [dayDependent]: what was fetched changes with the date alone (a task's preparations), so it is fetched again on a new day.
 * [verifiedAt]: when the details were last fetched, for the rolling revalidation.
 */
@Serializable
internal class DetailStamp(
    val stamp: String,
    val day: String,
    val keys: List<String>,
    val verifiedAt: Long = 0,
    val dayDependent: Boolean = false,
)

/** `<offlineDirectory>/cache/replica.json` (the cache key `replica`): what the copy on this device is up to date with. */
@Serializable
internal class ReplicaIndex(
    val sources: MutableMap<String, SourceStamp> = mutableMapOf(),
    val details: MutableMap<String, DetailStamp> = mutableMapOf(),
    /** When every source was up to date for the first time. */
    var firstCopyAt: Long? = null,
    /** When every source was last found up to date. */
    var lastPassAt: Long? = null,
) {
    fun copy(): ReplicaIndex = ReplicaIndex(sources.toMutableMap(), details.toMutableMap(), firstCopyAt, lastPassAt)
}

/** What Settings says about the copy. */
data class ReplicaState(
    /** A pass is running or asked for. */
    val running: Boolean = false,
    /** When every part of the copy was last found up to date; null before. */
    val lastSuccessAt: Long? = null,
    /** The first full copy is on the device. */
    val firstCopyDone: Boolean = false,
    /** The server can say what changed (`sync` in its features): null while that is not known, false for a server that is too old. */
    val supported: Boolean? = null,
    /** How many parts the last pass could not fetch because of an error (not a missing connection). */
    val problems: Int = 0,
)

/** The pass ends: the person or the server changed under it, the time is up or it was asked to stop; nothing more may be written. */
internal class ReplicaStop : Exception()

/** What one pass is bound to: the person, the session it started in, the stop request it started under, and its time. */
internal class PassTicket(
    val owner: String,
    val generation: Int,
    val epoch: Int,
    /** On the replica's monotonic clock, in milliseconds; [Replica.NO_DEADLINE] for none. */
    val deadlineMs: Long,
)

/**
 * What a [ReplicaSource] has at hand while it runs. Everything it keeps goes through [keep], which writes for the owner the pass
 * started under and ends the pass instead once somebody else is signed in, the session ended (even when the same person signed in
 * again), the pass was asked to stop or its time is up; the requests it makes are paced by the replica.
 */
internal class ReplicaRun internal constructor(
    val app: HauswartApp,
    private val replica: Replica,
    private val ticket: PassTicket,
    private val index: ReplicaIndex,
    /** The pass is for everything (not limited to the topics of the app's own writes). */
    val full: Boolean,
    /** The household's day, as the server said it. */
    val today: String,
    /** The tokens of the topics this source depends on, as they are now; a topic the server sent no token for is not in it. */
    val tokens: Map<String, String>,
) {
    /** A part of the source could not be fetched or kept; the source's tokens are not stored then. */
    var failed = false
        private set

    private var written: MutableList<String>? = null
    private var itemFailed = false
    private var itemDayDependent = false
    private var sinceFlush = 0

    /**
     * The tokens of [topics] as one string: a detail that is fetched for this is fetched again when one of them moves. A topic without
     * a token counts as the day: what depends on it is fetched again once a day.
     */
    fun stampOf(vararg topics: String): String = topics.joinToString("|") { tokens[it] ?: "?$today" }

    /** Ends the pass when it may not go on: somebody else is signed in (or nobody), the session ended, it was asked to stop, or its time is up. */
    fun checkpoint() {
        if (!replica.alive(ticket, withTime = true)) throw ReplicaStop()
    }

    /** Keeps [value] under [key]. A refusal because the session changed ends the pass; a write that failed marks the source as not done. */
    suspend fun <T> keep(
        key: CacheKey<T>,
        value: T,
    ) {
        checkpoint()
        if (app.offline.save(key.name, key.serializer, value, ticket.owner) { replica.alive(ticket, withTime = false) }) {
            written?.add(key.name)
        } else {
            checkpoint()
            failed = true
            itemFailed = true
        }
    }

    /** What is kept under [key] (also what an earlier pass wrote), or null. */
    suspend fun <T> kept(key: CacheKey<T>): T? = app.offline.load(key.name, key.serializer)?.value

    /**
     * The rolling revalidation of [details] only runs in a full pass (app start, coming forward, the connection back, the background
     * runs), not in the pass of an own write, which should stay as small as it was: it is this many details (0 otherwise).
     */
    fun rollingQuota(): Int = if (full) replica.detailQuota else 0

    /** Whether the detail [id] of [group] was kept for exactly [stamp] (by this pass or an earlier one). */
    fun detailKept(
        group: String,
        id: String,
        stamp: String,
    ): Boolean = index.details["$group.$id"]?.stamp == stamp

    /**
     * What the detail being fetched is built from is not as current as its stamp says (a part could not be refreshed in this pass): it
     * is kept as it is, but not stamped, so the next pass builds it again; the source is not done either.
     */
    fun incomplete() {
        itemFailed = true
    }

    /** A source that reads what another one kept finds it missing: it is not done, and is run again with the next pass. */
    fun markFailed() {
        failed = true
    }

    /** Called by the fetcher of a detail: what it kept changes with the date alone, so the detail is fetched again on every new day. */
    fun dayDependent() {
        itemDayDependent = true
    }

    /**
     * The details of the items of a list: [wanted] says which items there are and which version of each, [fetch] fetches and
     * [keep]s everything of one item. An item is fetched when it has no details yet, when its [Detail.stamp] differs from the one
     * its details were fetched for, when a file of its details is gone, or when its details are [dayDependent] and were fetched on
     * another day. On top of that the [quota] [Detail.rolling] items that were fetched longest ago are fetched again, so that
     * what the stamp cannot see (see "The detail rule" in `mobile/CLAUDE.md`) never gets older than the list divided by the quota
     * passes. Details of an id that is not in [wanted] (it left the list) are removed. They go in the order of [Detail.rank], the
     * rolling ones last. An item that fails (an error of its own, a file that could not be written) is skipped and not stamped (the
     * source is then not done); no answer or a 429 ends the pass. The index is written every [FLUSH_EVERY] items and every
     * [Replica.FLUSH_EVERY_MS], so that a pass that is cut short goes on where it was instead of from the start.
     */
    suspend fun details(
        group: String,
        wanted: List<Detail>,
        quota: Int = 0,
        fetch: suspend ReplicaRun.(id: String) -> Unit,
    ) {
        val prefix = "$group."
        val ids = wanted.mapTo(HashSet()) { it.id }
        checkpoint()
        index.details.keys
            .filter { it.startsWith(prefix) && it.removePrefix(prefix) !in ids }
            .forEach { name ->
                index.details
                    .remove(name)
                    ?.keys
                    ?.forEach {
                        // the files of a list that goes are not wanted either
                        if (it.startsWith("attachments.")) forgetFilesOf(app, it)
                        app.offline.remove(it) { replica.alive(ticket, withTime = false) }
                    }
            }
        val due = mutableListOf<Detail>()
        val rolling = mutableListOf<Pair<Detail, Long>>()
        for (detail in wanted.sortedBy { it.rank }) {
            checkpoint()
            val kept = index.details[prefix + detail.id]
            val current =
                kept != null &&
                    kept.stamp == detail.stamp &&
                    !(kept.dayDependent && kept.day != today) &&
                    kept.keys.all { app.offline.has(it) }
            if (!current) {
                due += detail
            } else if (detail.rolling && quota > 0) {
                rolling += detail to kept.verifiedAt
            }
        }
        val extra = rolling.sortedBy { it.second }.take(quota).map { it.first }
        for (detail in due + extra) {
            checkpoint()
            val name = prefix + detail.id
            written = mutableListOf()
            itemFailed = false
            itemDayDependent = false
            try {
                fetch(detail.id)
                if (itemFailed) {
                    failed = true
                } else {
                    index.details[name] = DetailStamp(detail.stamp, today, written.orEmpty().toList(), replica.clock(), itemDayDependent)
                    if (++sinceFlush >= FLUSH_EVERY || replica.flushDue()) {
                        sinceFlush = 0
                        replica.flush(ticket, index)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ReplicaStop) {
                throw e
            } catch (e: ApiException) {
                if (replica.isFatal(e)) throw e
                replica.problem(e)
                failed = true
            } catch (e: Exception) {
                replica.problemCode(e)
                failed = true
            } finally {
                written = null
            }
        }
    }

    private companion object {
        const val FLUSH_EVERY = 5
    }
}

/**
 * A copy of the household's data on the device, kept current while the server can be reached, so that screens open without a
 * connection, also ones that were never opened. It builds on `GET /sync/state` (opaque tokens per topic): a pass asks for the
 * tokens (one request), and for every [ReplicaSource] whose tokens differ from the ones stored runs its fetchers, which keep their
 * answers in [OfflineCache] under the keys the stores read through [OfflineReads]. A source's tokens are stored when everything it
 * fetches was kept. See "The copy on the device" in `mobile/CLAUDE.md`.
 *
 * **Passes.** [sync] and [syncAndWait] ask for a pass; one runs at a time, and a request that comes while one runs asks for
 * one more afterwards (as [Outbox] does). A pass needs a signed-in person, a folder to keep things in and a server with the
 * `sync` feature, and makes no request otherwise. It ends at the first request that gets no answer ([ApiException.isUnreachable])
 * and at a 429 (nothing more is asked for the seconds the server says); any other error of one part, also one that is no error of the
 * server's (a file that cannot be read), skips that part for this pass and is counted. The replica's requests are paced to
 * [budgetPerMinute] a minute through [RequestPacing], so the person's own use keeps its room in the 300 a minute a device token may make.
 *
 * **Time.** A pass runs on [dispatcher] (not the main thread: it decodes and hashes a lot). Waits and the 429's block are measured on a
 * monotonic clock ([useTimeSource]), not the wall clock, so that a clock set back does not make it sleep for hours. A call that
 * names a deadline ([syncAndAwait]) bounds the pass: it stops cleanly there and writes the index, and the next pass goes on.
 * [stop] ends the running pass the same way (an expiring background task).
 *
 * **Triggers.** App start and coming forward and signing in (the platforms and [HauswartApp] call [sync]), [TOPIC_RECONNECTED],
 * and the app's own writes ([HauswartApp.changed] of a topic: a pass limited to that topic, a few seconds later, so that
 * writes made in a row are one pass). The outbox tells the topics of what it sent the same way. The background jobs of the platforms
 * call [syncAndWait]. There is no timer of its own beyond the wait after a 429.
 *
 * **Owner and session.** Everything it keeps is written for the owner the pass started under and for the session ([generation],
 * moved by [release]) it started in: a person who signs out and in again during a pass is the same owner but not the same session,
 * and the old pass writes nothing more (the check is made under the cache's lock, which the wipe takes too). The index is a cache file
 * like the others, so another person's index is never read.
 */
class Replica internal constructor(
    private val app: HauswartApp,
    private val sources: List<ReplicaSource> = REPLICA_SOURCES,
) {
    private val mutableState = MutableStateFlow(ReplicaState())

    /** What Settings shows: running, last success, first copy, support. */
    val state: StateFlow<ReplicaState> = mutableState.asStateFlow()

    /** Milliseconds since the epoch, for what is shown or compared with the server's data (when a copy was current); tests move it. */
    internal var clock: () -> Long = { nowMillis() }

    /** How a wait is spent (the budget's and the 429's); tests move the clock instead of waiting. */
    internal var sleep: suspend (Long) -> Unit = { delay(it) }

    /** Whether the triggers of the replica itself (the topics told, a reconnect, signing in, the wait after a 429) start passes: tests switch it off and ask for passes by hand. */
    internal var automatic: Boolean = true

    /** The most requests the replica makes in any minute. */
    internal var budgetPerMinute: Int = BUDGET_PER_MINUTE

    /** How long own writes are collected before a pass for their topics starts. */
    internal var debounceMs: Long = DEBOUNCE_MS

    /** Where a pass runs. */
    internal var dispatcher: CoroutineDispatcher = Dispatchers.Default

    /** How many rolling details a full pass fetches again (see [ReplicaRun.rollingQuota]); tests change it. */
    internal var detailQuota: Int = DETAIL_QUOTA

    /** How many requests the budget let through, for tests. */
    @Volatile
    internal var paced: Int = 0
        private set

    @Volatile
    private var origin: TimeMark = TimeSource.Monotonic.markNow()

    /** Measures waits and deadlines on [source] (a monotonic time source) from now on; tests pass a `TestTimeSource`. */
    internal fun useTimeSource(source: TimeSource) {
        origin = source.markNow()
    }

    /** Milliseconds on the monotonic clock. */
    internal fun monoMs(): Long = origin.elapsedNow().inWholeMilliseconds

    /** The session of the replica: moved when the session ends, so that what a pass started under cannot write any more. */
    @Volatile
    internal var generation: Int = 0
        private set

    @Volatile
    private var stopEpoch = 0

    /** Until when (on the monotonic clock) the server asked to wait; nothing is asked for before. */
    @Volatile
    private var blockedUntilMs: Long = -1

    /** How long the replica still waits because the server asked it to, in milliseconds (0 when it does not). */
    internal fun blockedForMs(): Long = maxOf(0, blockedUntilMs - monoMs())

    /** Targets whose details must be fetched again at the next pass ([invalidate]); applied to the index by the pass, which alone touches it. */
    private val invalidated = MutableStateFlow<Set<String>>(emptySet())

    private val passLock = Mutex()
    private val indexLock = Mutex()
    private val outstanding = MutableStateFlow(0)
    private val starts = ArrayDeque<Long>()
    private val wanted = HashSet<String>()
    private var wantAll = false
    private var wantForce = false
    private var wantUnbounded = false
    private var wantLimitMs = 0L

    @Volatile
    private var again = false

    @Volatile
    private var cached: Triple<String, Int, ReplicaIndex>? = null

    /** When the sources were last found current, by source name; a copy that readers (stores on other threads) can use without a lock. */
    @Volatile
    private var verified: Triple<String, Int, Map<String, Long>>? = null

    @Volatile
    private var debounce: Job? = null

    @Volatile
    private var wake: Job? = null
    private val debouncing = HashSet<String>()
    private var lastFlushMs = 0L

    /** Starts the triggers of the replica itself: the topics told by [HauswartApp.changed], a reconnect and signing in. */
    internal fun watch() {
        app.background.launch {
            app.changes.collect { topic ->
                if (!automatic) return@collect
                when (topic) {
                    TOPIC_RECONNECTED -> sync()
                    in SYNC_TOPICS -> collectTopic(topic)
                }
            }
        }
        app.background.launch {
            app.session.state
                .map { it.signedIn }
                .distinctUntilChanged()
                .drop(1)
                .collect { if (it && automatic) sync() }
        }
    }

    private fun collectTopic(topic: String) {
        debouncing += topic
        debounce?.cancel()
        debounce =
            app.background.launch {
                sleep(debounceMs)
                val topics = debouncing.toSet()
                debouncing.clear()
                request(topics)
            }
    }

    /** Brings the copy up to date: when the app starts or comes forward, when the connection is back. Returns at once. */
    fun sync() {
        request(null)
    }

    /** [sync], and every part of the copy fetched again whatever the tokens say ("Jetzt abgleichen"). */
    fun syncAll() {
        request(null, force = true)
    }

    /**
     * [sync], and [onDone] is called when no pass is running or asked for any more: for the background jobs of the platforms, which
     * have a limited time: the pass stops cleanly after [deadlineSeconds] (0: no limit). Swift calls this.
     */
    fun syncAndWait(
        deadlineSeconds: Long,
        onDone: () -> Unit,
    ) {
        app.background.launch {
            syncAndAwait(deadlineSeconds)
            onDone()
        }
    }

    /**
     * [syncAndWait] for a coroutine (an Android worker). The pass runs in the app's background scope and is only awaited here; it
     * stops by itself after [deadlineSeconds] (0: no limit), at the next request or file it would make, and writes the index first.
     */
    suspend fun syncAndAwait(deadlineSeconds: Long = 0) {
        request(null, deadlineMs = if (deadlineSeconds > 0) deadlineSeconds * 1000 else null)
        outstanding.first { it == 0 }
    }

    /**
     * Asks the running pass to stop at its next request or file (it writes the index first); for the expiration handler of a
     * background task. A pass asked for afterwards is not affected.
     */
    fun stop() {
        stopEpoch += 1
    }

    /** A pass for [topics] only (what the app's own writes touched), after what is asked for in the next seconds is collected. */
    internal fun sync(topics: Set<String>) {
        request(topics)
    }

    /**
     * Something the person did changed the thing named [target] (`assets/<id>`, `parts/<id>`, `tire-sets/<id>`, `tasks/<id>`) in a way its
     * row on the list may not show (a note or a service entry of a device, the stock of a part linked to it): its details are fetched
     * again by the next pass (the one the app's own writes ask for), not only after its row changed or the rolling quota came to it.
     * A comment or a file added to a defect (`comments/defect/<id>`, `attachments/defect/<id>`) is a change of the defect's details.
     * May be called from any thread; nothing is written here.
     */
    internal fun invalidate(target: String) {
        invalidated.update { it + ownerOf(target) }
    }

    /** Waits until no pass is running or asked for (tests). */
    internal suspend fun idle() {
        outstanding.first { it == 0 }
    }

    /** Reads the index of the signed-in person, so that the state shows the last copy before any pass has run. */
    suspend fun ensureLoaded() {
        val owner = app.offlineOwner() ?: return
        val index = indexFor(owner, generation)
        mutableState.update { it.copy(lastSuccessAt = index.lastPassAt, firstCopyDone = index.firstCopyAt != null) }
    }

    /**
     * When the replica last found the source that owns [key] up to date (on [clock]), or null when no source owns it or none has
     * checked yet: a file the replica did not need to rewrite is as current as that.
     */
    internal suspend fun verifiedAt(key: String): Long? {
        val owner = app.offlineOwner() ?: return null
        val source = sources.firstOrNull { s -> s.keys.any { keyMatches(key, it) } } ?: return null
        val at = generation
        indexFor(owner, at)
        val snapshot = verified?.takeIf { it.first == owner && it.second == at } ?: return null
        return snapshot.third[source.name]?.takeIf { it > 0 }
    }

    /**
     * The session is over: forget what is held in memory, and whatever a pass that is running would write. The files go with the cache.
     * May be called from any thread (a 401 during a pass): what is shared with the main thread is volatile, and the sets that only it
     * touches are cleared there.
     */
    internal fun release() {
        generation += 1
        invalidated.value = emptySet()
        cached = null
        verified = null
        blockedUntilMs = -1
        mutableState.value = ReplicaState()
        app.background.launch {
            debounce?.cancel()
            wake?.cancel()
            debouncing.clear()
        }
    }

    private fun request(
        topics: Set<String>?,
        force: Boolean = false,
        deadlineMs: Long? = null,
    ) {
        outstanding.update { it + 1 }
        app.background.launch {
            try {
                if (topics == null) wantAll = true else wanted += topics
                if (force) wantForce = true
                // what is asked for together has the latest of the deadlines, and none when somebody asked without one (the app is open)
                if (deadlineMs == null) wantUnbounded = true else wantLimitMs = maxOf(wantLimitMs, monoMs() + deadlineMs)
                again = true
                drain()
            } finally {
                outstanding.update { it - 1 }
            }
        }
    }

    /** Runs the passes that were asked for, unless one is running: that one takes them up. The flag is set before the lock is tried and read again after it was given back, so that no request is lost. */
    private suspend fun drain() {
        while (again && passLock.tryLock()) {
            try {
                again = false
                val only = if (wantAll) null else wanted.toSet()
                val force = wantForce
                val limit = if (wantUnbounded) NO_DEADLINE else wantLimitMs
                wantAll = false
                wantForce = false
                wantUnbounded = false
                wantLimitMs = 0
                wanted.clear()
                pass(only, force, limit)
            } finally {
                passLock.unlock()
            }
        }
    }

    private suspend fun pass(
        only: Set<String>?,
        force: Boolean,
        deadlineMs: Long,
    ) {
        val owner = app.offlineOwner()
        if (owner == null || !app.offline.available) return
        if (blockedForMs() > 0 || monoMs() >= deadlineMs) return
        if (!app.household.supports(FEATURE_SYNC)) {
            mutableState.update { it.copy(supported = if (app.household.info.value != null) false else null, running = false) }
            return
        }
        val ticket = PassTicket(owner, generation, stopEpoch, deadlineMs)
        mutableState.update { it.copy(running = true, supported = true) }
        try {
            withContext(dispatcher + RequestPacing { pace(ticket) }) { run(ticket, only, force) }
        } catch (e: ReplicaStop) {
            // The person or the session changed, the time was up or the pass was asked to stop: whatever was not written stays unwritten.
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            stopped(e)
        } catch (e: Exception) {
            // Whatever else goes wrong (a file that cannot be decoded, an unexpected state) must not end the app: it is counted and the next pass tries again.
            problemCode(e)
        } finally {
            mutableState.update { it.copy(running = false) }
        }
    }

    private suspend fun run(
        ticket: PassTicket,
        only: Set<String>?,
        force: Boolean,
    ) {
        val index = indexFor(ticket.owner, ticket.generation)
        lastFlushMs = monoMs()
        try {
            val sync = app.api.sync.syncState()
            applyInvalidations(index)
            if (force) {
                index.sources.clear()
                index.details.keys.toList().forEach { name ->
                    index.details[name]?.let { index.details[name] = DetailStamp("", "", it.keys) }
                }
            }
            var problems = 0
            for (source in sources) {
                if (!alive(ticket, withTime = true)) throw ReplicaStop()
                val stamp = index.sources[source.name]
                if (isCurrent(source, stamp, sync)) {
                    if (stamp != null) index.sources[source.name] = SourceStamp(stamp.tokens, stamp.day, clock())
                    continue
                }
                if (only != null && source.topics.none { it in only }) continue
                val tokens = tokensOf(source, sync)
                val run = ReplicaRun(app, this, ticket, index, only == null, sync.today, tokens)
                try {
                    source.run(run)
                    if (run.failed) problems++ else index.sources[source.name] = SourceStamp(tokens, sync.today, clock())
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ReplicaStop) {
                    throw e
                } catch (e: ApiException) {
                    if (isFatal(e)) throw e
                    problem(e)
                    problems++
                } catch (e: Exception) {
                    problemCode(e)
                    problems++
                }
                flush(ticket, index)
            }
            var everythingCurrent = true
            for (source in sources) {
                if (!isCurrent(source, index.sources[source.name], sync)) everythingCurrent = false
            }
            val now = clock()
            if (everythingCurrent && problems == 0) {
                index.lastPassAt = now
                if (index.firstCopyAt == null) index.firstCopyAt = now
                flush(ticket, index)
                mutableState.update { it.copy(lastSuccessAt = now, firstCopyDone = true, problems = 0) }
            } else {
                mutableState.update { it.copy(problems = problems) }
            }
            if (alive(ticket, withTime = false)) {
                app.offline.sweep(now, protectedKeys = protectedKeys(index))
            }
        } finally {
            withContext(NonCancellable) { flush(ticket, index) }
        }
    }

    /**
     * Marks the details of every target told by [invalidate] as out of date (the keys stay, the stamp is blank, so they are fetched
     * again and read meanwhile), and the source that keeps them as not current. Only the pass calls this.
     */
    private fun applyInvalidations(index: ReplicaIndex) {
        while (true) {
            val targets = invalidated.value
            if (targets.isEmpty()) return
            if (!invalidated.compareAndSet(targets, emptySet())) continue
            targets.forEach { target ->
                val kind = target.substringBefore('/')
                val id = target.substringAfter('/', "")
                if (id.isEmpty()) return@forEach
                // a source without details of its own (the finance inbox) is fetched again as a whole
                INVALIDATED_SOURCES[kind]?.let { index.sources.remove(it) }
                INVALIDATED_GROUPS[kind].orEmpty().forEach { (group, source) ->
                    val names =
                        if (kind == "costs") {
                            // a book's ledger is several details (`<book>.<year>`, `<book>.ledger`) and the union of all books follows every
                            // book that is in the copy; `costs/all` (an entry moved, a book deleted) is every book. What names no book of the
                            // copy (`costs/none`, a book made a moment ago) drops nothing: a new book is fetched anyway, and the union's stamp
                            // holds the books' rows
                            val own = index.details.keys.filter { it.startsWith("$group.$id.") }
                            if (id == "all") {
                                index.details.keys.filter { it.startsWith("$group.") }
                            } else if (own.isEmpty()) {
                                emptyList()
                            } else {
                                own + index.details.keys.filter { it.startsWith("$group.all.") }
                            }
                        } else {
                            listOf("$group.$id")
                        }
                    names.forEach { name ->
                        val kept = index.details[name] ?: return@forEach
                        index.details[name] = DetailStamp("", "", kept.keys)
                        index.sources.remove(source)
                    }
                }
            }
            return
        }
    }

    /** The tokens the server sent for the topics of [source]; a topic without one (or with an empty one) is left out. */
    private fun tokensOf(
        source: ReplicaSource,
        sync: SyncState,
    ): Map<String, String> =
        source.topics
            .mapNotNull { topic -> sync.topics[topic]?.takeIf { it.isNotEmpty() }?.let { topic to it } }
            .toMap()

    /**
     * The source's files are what the index says and it needs nothing: every token is the stored one, the day is the same where it
     * matters, and the files of its whole lists are there. A topic the server sent no token for is unknown, and the source is then
     * fetched again once a day (never kept "current" for ever by a stored empty token).
     */
    private suspend fun isCurrent(
        source: ReplicaSource,
        stamp: SourceStamp?,
        sync: SyncState,
    ): Boolean {
        if (stamp == null) return false
        if (source.daily && stamp.day != sync.today) return false
        val sent = tokensOf(source, sync)
        if (sent.size < source.topics.size && stamp.day != sync.today) return false
        if (!sent.all { (topic, token) -> stamp.tokens[topic] == token }) return false
        return source.keys.filter { !it.endsWith(".*") }.all { app.offline.has(it) }
    }

    /** The keys the sweep must not remove: the whole lists of every source and the details the index knows. */
    private fun protectedKeys(index: ReplicaIndex): List<String> =
        sources.flatMap { it.keys }.filter { !it.endsWith(".*") } + index.details.values.flatMap { it.keys }

    /** A request that was not answered ends the pass quietly; a 429 also keeps the replica from asking before the time the server named; any other error is the state's to show. */
    private fun stopped(e: ApiException) {
        when {
            e.status == TOO_MANY -> {
                val seconds = (waitOf(e) ?: DEFAULT_WAIT_S).coerceIn(1, MAX_WAIT_S)
                blockedUntilMs = monoMs() + seconds * 1000
                if (automatic) {
                    wake?.cancel()
                    val session = generation
                    wake =
                        app.background.launch {
                            sleep(seconds * 1000)
                            if (generation == session) request(null)
                        }
                }
            }
            e.isUnreachable -> {}
            else -> problem(e)
        }
    }

    /** The seconds the server asks to wait (`Retry-After`, or `details.retryAfterSeconds`), null when it did not say. */
    private fun waitOf(e: ApiException): Long? =
        e.retryAfterSeconds ?: ((e.details as? JsonObject)?.get("retryAfterSeconds") as? JsonPrimitive)?.contentOrNull?.toLongOrNull()

    /** A part that the server answered with an error of its own: counted, never logged with what it was about. */
    internal fun problem(e: ApiException) {
        mutableState.update { it.copy(problems = maxOf(it.problems, 1)) }
        lastProblem = e.code
    }

    /** A part that failed for another reason (a file that cannot be decoded): counted; only the kind of error is noted, never its text, which may hold data. */
    internal fun problemCode(e: Exception) {
        mutableState.update { it.copy(problems = maxOf(it.problems, 1)) }
        lastProblem = e::class.simpleName ?: "error"
    }

    /** The error code of the last part that failed, for tests and for whoever debugs; never a name or a title. */
    @Volatile
    internal var lastProblem: String? = null
        private set

    internal fun isFatal(e: ApiException): Boolean = e.isUnreachable || e.status == TOO_MANY

    /** Whether [ticket]'s pass may go on: the same person in the same session, not asked to stop, and with [withTime] before its deadline. */
    internal fun alive(
        ticket: PassTicket,
        withTime: Boolean,
    ): Boolean =
        app.offlineOwner() == ticket.owner &&
            generation == ticket.generation &&
            (!withTime || (stopEpoch == ticket.epoch && monoMs() < ticket.deadlineMs))

    /** The index was last written a while ago (by the clock of the pass): a pass that is killed loses little. */
    internal fun flushDue(): Boolean = monoMs() - lastFlushMs >= FLUSH_EVERY_MS

    internal suspend fun flush(
        ticket: PassTicket,
        index: ReplicaIndex,
    ) {
        if (!alive(ticket, withTime = false)) return
        val copy = index.copy()
        if (app.offline.save(INDEX_KEY, ReplicaIndex.serializer(), copy, ticket.owner) { generation == ticket.generation }) {
            lastFlushMs = monoMs()
            publishVerified(ticket.owner, ticket.generation, copy)
        }
    }

    private fun publishVerified(
        owner: String,
        session: Int,
        index: ReplicaIndex,
    ) {
        if (generation == session) verified = Triple(owner, session, index.sources.mapValues { it.value.verifiedAt })
    }

    private suspend fun indexFor(
        owner: String,
        session: Int,
    ): ReplicaIndex =
        indexLock.withLock {
            cached?.takeIf { it.first == owner && it.second == session }?.let { return it.third }
            val index = app.offline.load(INDEX_KEY, ReplicaIndex.serializer())?.value ?: ReplicaIndex()
            if (generation == session) {
                cached = Triple(owner, session, index)
                publishVerified(owner, session, index)
            }
            index
        }

    /** Waits for a place in the budget: at most [budgetPerMinute] requests start in any minute; ends the pass instead of waiting past its deadline. */
    private suspend fun pace(ticket: PassTicket) {
        while (true) {
            if (!alive(ticket, withTime = true)) throw ReplicaStop()
            val now = monoMs()
            while (starts.isNotEmpty() && now - starts.first() >= WINDOW_MS) starts.removeFirst()
            if (starts.size < budgetPerMinute) {
                starts.addLast(now)
                paced += 1
                return
            }
            val wait = starts.first() + WINDOW_MS - now
            if (ticket.deadlineMs != NO_DEADLINE && now + wait >= ticket.deadlineMs) throw ReplicaStop()
            var left = wait
            while (left > 0) {
                val chunk = minOf(left, STOP_CHECK_MS)
                sleep(chunk)
                left -= chunk
                if (!alive(ticket, withTime = true)) throw ReplicaStop()
            }
        }
    }

    internal companion object {
        /** The cache key of the index. */
        const val INDEX_KEY = "replica"
        const val BUDGET_PER_MINUTE = 120
        const val WINDOW_MS = 60_000L
        const val DEBOUNCE_MS = 3_000L
        const val DEFAULT_WAIT_S = 60L
        const val MAX_WAIT_S = 300L
        const val TOO_MANY = 429

        /**
         * How many details of tasks that are not archived a full pass fetches again although their row did not change, the ones fetched
         * longest ago first: what a task's row cannot show (steps, the stock of a linked part) is at most (tasks / this) full runs old.
         */
        const val DETAIL_QUOTA = 15

        /** No deadline. */
        const val NO_DEADLINE = Long.MAX_VALUE

        /** How long a pass may go without writing the index. */
        const val FLUSH_EVERY_MS = 5_000L

        /** A wait is cut into pieces of this length, so that a stop is noticed. */
        const val STOP_CHECK_MS = 1_000L

        /**
         * What [invalidate] drops, by the kind of target: the detail groups that hold things of it and the source that keeps each group (a
         * vehicle's own details, with its readings and fill-ups, are in the groups of its asset).
         */
        val INVALIDATED_GROUPS: Map<String, List<Pair<String, String>>> =
            mapOf(
                "defects" to listOf("defects" to "defect-details"),
                "assets" to listOf("assets" to "asset-details", "vehicles" to "vehicles"),
                "parts" to listOf("parts" to "parts"),
                "tire-sets" to listOf("vehicle-tire-sets" to "vehicles"),
                "tasks" to listOf("tasks" to "tasks"),
                "contacts" to listOf("contacts" to "contacts"),
                "costs" to listOf("costs" to "cost-ledger"),
            )

        /** What [invalidate] drops for a kind of target whose source keeps no details of its own: the source, fetched again as a whole. */
        val INVALIDATED_SOURCES: Map<String, String> = mapOf("finance" to "finance-inbox")

        /** The thing a target of the comments or the files of a thing names (`comments/defect/<id>`), else [target] itself. */
        fun ownerOf(target: String): String {
            val parts = target.split('/')
            return if (parts.size == 3 &&
                parts[0] in setOf("comments", "attachments") &&
                parts[1] == "defect"
            ) {
                "defects/${parts[2]}"
            } else {
                target
            }
        }

        /** The topics `GET /sync/state` has (`SYNC_TOPICS` of the server); a topic the app is told of that is not one of them starts nothing. */
        val SYNC_TOPICS =
            setOf(
                "household",
                "tasks",
                "appointments",
                "assets",
                "rooms",
                "contacts",
                "defects",
                "parts",
                "costs",
                "docs",
                "documents",
                "insurance",
                "vehicles",
                "notifications",
                "floorPlans",
            )
    }
}
