package ch.orellbuehler.hauswart

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.ConnectionWatch
import ch.orellbuehler.hauswart.api.generated.HauswartApi
import ch.orellbuehler.hauswart.api.generated.Household
import ch.orellbuehler.hauswart.api.generated.UsersDirectoryResponse
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.feature.garage.ModelCache
import ch.orellbuehler.hauswart.feature.push.PhonePush
import ch.orellbuehler.hauswart.feature.search.RecentSearches
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.offline.DraftFiles
import ch.orellbuehler.hauswart.offline.HouseholdKeys
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineFileCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.Outbox
import ch.orellbuehler.hauswart.offline.Replica
import ch.orellbuehler.hauswart.platform.DeviceInfo
import ch.orellbuehler.hauswart.platform.KeyValueStore
import ch.orellbuehler.hauswart.session.Session
import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpTimeout
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.concurrent.Volatile
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** The server takes the `Idempotency-Key` header: a request sent again does not do its work twice, so it may be kept and sent later. */
const val FEATURE_IDEMPOTENCY = "idempotency"

/** The server answers `GET /sync/state`. */
const val FEATURE_SYNC = "sync"

/** `POST /ai-tasks` takes a fuel receipt (`kind=fuel_receipt`), and there are the notifications about receipts and budgets. */
const val FEATURE_FUEL_RECEIPTS = "fuelReceipts"

/** An asset has a barcode; an older server refuses a request that names one. */
const val FEATURE_ASSET_BARCODE = "assetBarcode"

/** There are notifications about reported defects; an older server refuses to save the stage. */
const val FEATURE_DEFECT_NOTIFICATIONS = "defectNotifications"

/** The server keeps floor plans (`/floor-plans`). */
const val FEATURE_FLOOR_PLANS = "floorPlans"

/** The server has `/me/app-push`: it can send to the iPhone app through Apple when it has a key for that. */
const val FEATURE_APP_PUSH = "appPush"

/** The server keeps who changed what (`/activity`). */
const val FEATURE_ACTIVITY = "activity"

/**
 * The server works out what the next 12 months will cost (`GET /costs/forecast`), and a task has an expected cost, a device an
 * expected life and a price; an older server refuses a request that names one of them.
 */
const val FEATURE_COST_FORECAST = "costForecast"

/** Reserved topic: the server answered again after a request that got no answer. Every store that uses `onChange` also runs its block on it. */
const val TOPIC_RECONNECTED = "reconnected"

/**
 * The root object of the shared module: one per process. Stores take it as their only
 * constructor argument.
 */
class HauswartApp(
    secure: KeyValueStore,
    val settings: KeyValueStore,
    val device: DeviceInfo,
    client: HttpClient,
    /** The app's private cache folder for the cars' 3D models; null keeps none (every car screen downloads again, or fails). */
    modelDirectory: String? = null,
    /**
     * The app's private folder for what is kept for offline use ([Outbox], [OfflineCache]). It is no cache folder (the system may
     * empty those, and the outbox holds entries nobody has sent yet) and no folder that is wiped when the app starts. Null keeps
     * nothing: entries cannot be queued and screens do not fall back to old answers.
     */
    offlineDirectory: String? = null,
    /** Where the [Outbox] keeps what waits, when that is another folder: the share sheet has one, and nothing else for offline use. */
    outboxDirectory: String? = offlineDirectory,
) {
    constructor(
        secure: KeyValueStore,
        settings: KeyValueStore,
        device: DeviceInfo,
    ) : this(secure, settings, device, defaultClient())

    constructor(
        secure: KeyValueStore,
        settings: KeyValueStore,
        device: DeviceInfo,
        modelDirectory: String,
        offlineDirectory: String,
    ) : this(secure, settings, device, defaultClient(), modelDirectory, offlineDirectory)

    val session: Session = Session(secure, settings)

    /** Whether the server answered the last request; its first answer after none reports [TOPIC_RECONNECTED] through [changes]. */
    val connection: ConnectionWatch = ConnectionWatch { changed(TOPIC_RECONNECTED) }
    val http: ApiHttp =
        ApiHttp(
            client = client,
            baseUrl = { session.serverUrl },
            token = { session.token },
            onUnauthenticated = { signedOut() },
            connection = connection,
        )
    val api: HauswartApi = HauswartApi(http)
    val household: HouseholdContext = HouseholdContext(this)

    /** The 3D models of the cars, kept on the device (see [ModelCache]). */
    val modelCache: ModelCache = ModelCache(modelDirectory)

    /** The last answers of the server, so that the costs stay readable without a connection. */
    internal val offline: OfflineCache = OfflineCache(offlineDirectory) { offlineOwner() }

    /** The thumbnails and files of attachments that were shown once, kept for reading without a connection (see [OfflineFileCache]). */
    internal val files: OfflineFileCache = OfflineFileCache(offlineDirectory, owner = { offlineOwner() })

    /** The photos of a form that is not saved yet, as files (see [DraftFiles]); what an abandoned form left is removed when the app starts. */
    internal val drafts: DraftFiles = DraftFiles(offlineDirectory)

    /** New entries and receipts made without the server, sent when it can be reached again. */
    val outbox: Outbox = Outbox(this, outboxDirectory)

    /**
     * Whose data the files for offline use hold: the server and the user, or null while nobody is signed in. Everything kept
     * names its owner and is dropped when another one asks, so another account never sees or sends it.
     */
    internal fun offlineOwner(): String? {
        val server = session.serverUrl ?: return null
        val user = session.user ?: return null
        return server.trimEnd('/') + "|" + user.id
    }

    /** The reads of one load of a screen: from the server, else from the last answer kept (see [OfflineReads]). */
    internal fun reads(): OfflineReads = OfflineReads(this)

    /**
     * A scope that is never cancelled: work that must finish although the screen that started it is
     * closed meanwhile (uploads). It reports through [changed], and through the store when it is still open.
     */
    val background: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val _changes = MutableSharedFlow<String>(extraBufferCapacity = 64)

    /** Topics that were written to (see [changed]); stores reload on the ones they show. */
    val changes: SharedFlow<String> = _changes.asSharedFlow()

    /**
     * The copy of the household's data on the device (see [Replica]): kept current while the server can be reached, read by the
     * stores through [reads] when it cannot. Follows [changes] and the session by itself.
     */
    val replica: Replica = Replica(this).also { it.watch() }

    /** Push on this phone (iPhone only, see [PhonePush]). */
    val push: PhonePush = PhonePush(this)

    /**
     * Tells every open screen that data of [topics] changed, e.g. `changed("contacts")` after a
     * contact was saved. Topics are the plural domain names: tasks, appointments, assets, rooms,
     * contacts, defects, parts, costs, docs, documents, insurance, vehicles, notifications. [TOPIC_RECONNECTED] is reserved
     * for [connection]: stores reload on it through [ch.orellbuehler.hauswart.core.Store.onChange].
     */
    fun changed(vararg topics: String) {
        topics.forEach { _changes.tryEmit(it) }
    }

    /**
     * [changed] after a write to one known thing ([target]: `assets/<id>`, `parts/<id>`, `tire-sets/<id>`, `tasks/<id>`): the copy on
     * the device fetches that thing's details again at the next pass, also when its row did not change (a note or a service entry
     * does not touch the row of the asset), see [Replica.invalidate].
     */
    internal fun changedAt(
        target: String,
        vararg topics: String,
    ) {
        replica.invalidate(target)
        changed(*topics)
    }

    private val probing = MutableStateFlow(false)

    /**
     * The platform reports a connection, or the app came forward. When the last request to the server got no answer, one
     * cheap authenticated read finds out whether it can be reached again; its answer clears the flag and reports
     * [TOPIC_RECONNECTED] (see [ConnectionWatch]). Does nothing otherwise, and while a probe is on its way. A failed probe
     * leaves the flag set: the next report of the platform tries again.
     */
    fun connectionMayBeBack() {
        if (!connection.unreachable || !session.state.value.signedIn) return
        if (!probing.compareAndSet(expect = false, update = true)) return
        background.launch {
            try {
                household.refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // No answer or an error answer: [connection] has noted which, and nothing else depends on this read.
            } finally {
                probing.value = false
            }
        }
    }

    init {
        I18n.locale = settings.load(LOCALE) ?: session.user?.locale ?: device.language
        // Photos of a form nobody saved: gone once a day old (a form still open keeps its own).
        background.launch { withContext(Dispatchers.IO) { drafts.cleanup() } }
        // What a session that ended by itself left in the outbox goes out as soon as the same person is back.
        background.launch {
            session.state
                .map { it.signedIn }
                .distinctUntilChanged()
                .drop(1)
                .collect { if (it && outbox.sendOnSignIn) outbox.sendNow() }
        }
    }

    private val _locale = MutableStateFlow(I18n.locale)

    /** The language of the app, to rebuild the screens when it changes. */
    val localeFlow: StateFlow<String> = _locale.asStateFlow()

    /** "de" or "en". Chosen in the app; until then the signed-in user's language. */
    var locale: String
        get() = I18n.locale
        set(value) {
            I18n.locale = value
            settings.save(LOCALE, I18n.locale)
            _locale.value = I18n.locale
        }

    internal fun settingsLocaleUnset(): Boolean = settings.load(LOCALE) == null

    /**
     * Revokes the device token on the server (best effort) and forgets it. With [discardUnsent] (the person signs out and was
     * asked) what the outbox holds is deleted too; without it ("sign in again") the entries stay on the device and are sent
     * once the same person is signed in to the same server again.
     */
    suspend fun signOut(discardUnsent: Boolean = true) {
        runCatching { api.auth.authRevokeToken() }
        signedOut(discardUnsent)
    }

    /** The session is over. A refused token ends it too, and that must not cost anybody the entries that were never sent. */
    internal fun signedOut(discardUnsent: Boolean = false) {
        session.signOut()
        household.clear()
        push.forget()
        replica.release()
        RecentSearches(settings).clear()
        background.launch {
            outbox.release()
            modelCache.clear()
            if (discardUnsent) {
                outbox.clear()
                drafts.clear()
            }
            offline.clear()
            files.clear()
        }
    }

    companion object {
        private const val LOCALE = "locale"

        fun defaultClient(): HttpClient =
            HttpClient {
                expectSuccess = false
                install(HttpTimeout) {
                    connectTimeoutMillis = 10_000
                    requestTimeoutMillis = 30_000
                    socketTimeoutMillis = 30_000
                }
            }
    }
}

data class Member(
    val id: String,
    val name: String,
    /** The person's share of shared costs in basis points (10000 = everything). */
    val ownershipBps: Long = 0,
)

data class HouseholdInfo(
    val name: String,
    val timezone: String,
    val currency: String,
    val members: List<Member>,
    /** The currencies forms offer, as the server lists them (what this app was built with, from an older server). */
    val currencies: List<String> = Household.CURRENCIES_VALUES,
    /** What the server can do beyond its first API ([FEATURE_IDEMPOTENCY], [FEATURE_SYNC]); empty for a server from before the list. */
    val features: List<String> = emptyList(),
)

/**
 * What nearly every screen needs to know about the household: time zone, currency and the people.
 * Loaded once after sign-in and kept; [refresh] reloads it. When the server cannot be reached the last answer kept on the
 * device stands in (see [OfflineReads]), and the next [get] after a while asks the server again.
 */
class HouseholdContext internal constructor(
    private val app: HauswartApp,
) {
    private val mutex = Mutex()
    private val _info = MutableStateFlow<HouseholdInfo?>(null)
    val info: StateFlow<HouseholdInfo?> = _info.asStateFlow()

    @Volatile
    private var fromDevice = false

    @Volatile
    private var askedAt: TimeMark? = null

    val timezone: String get() = _info.value?.timezone ?: "UTC"
    val currency: String get() = _info.value?.currency ?: "CHF"
    val members: List<Member> get() = _info.value?.members ?: emptyList()

    /** What the server told about itself on the last read (also an old answer of the device); empty before one and for an older server. */
    val features: List<String> get() = _info.value?.features ?: emptyList()

    /** The server takes the `Idempotency-Key` header, as far as is known now. */
    val idempotency: Boolean get() = FEATURE_IDEMPOTENCY in features

    /** The server has `GET /sync/state`, as far as is known now. */
    val sync: Boolean get() = FEATURE_SYNC in features

    /**
     * Whether the server has [feature]. Answers from what is known without waiting for the network: the household of this session
     * (when it is only the device's copy and old, it is asked again in the background), or, with the server known to be unreachable,
     * the device's copy. Only a household that was never read and a server that may be there is asked, once. A server that cannot
     * be asked and was never asked says no, so nothing is done that only a newer server understands.
     */
    suspend fun supports(feature: String): Boolean {
        val known = _info.value
        if (known != null) {
            if (fromDevice && askAgain() && !app.connection.unreachable) askInBackground()
            return feature in known.features
        }
        if (app.connection.unreachable) {
            val kept = app.offline.load(HouseholdKeys.HOUSEHOLD.name, HouseholdKeys.HOUSEHOLD.serializer)?.value
            return kept != null && feature in (kept.features ?: emptyList())
        }
        return try {
            feature in get().features
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            feature in features
        }
    }

    private val asking = MutableStateFlow(false)

    private fun askInBackground() {
        if (!asking.compareAndSet(expect = false, update = true)) return
        app.background.launch {
            try {
                get()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // No answer or an error answer: [HauswartApp.connection] has noted which, and the device's copy stands.
            } finally {
                asking.value = false
            }
        }
    }

    /**
     * What a currency picker lists: the household's currency first, then [current] (an entry keeps a currency that is not
     * on the list), then the rest, each once. Nobody types a code.
     */
    fun currencyChoices(current: String = ""): List<String> {
        val info = _info.value
        val own = listOf(currency, current).filter { it.isNotEmpty() }
        return (own + (info?.currencies ?: Household.CURRENCIES_VALUES)).distinct()
    }

    /** Today in the household's time zone. */
    fun today(): String = Dates.today(timezone)

    fun memberName(id: String?): String? = id?.let { wanted -> members.firstOrNull { it.id == wanted }?.name }

    /** The loaded household, fetching it first when it is not there yet (or only an old answer of the device is). */
    suspend fun get(): HouseholdInfo =
        mutex.withLock {
            val known = _info.value
            if (known != null && !(fromDevice && askAgain())) known else load()
        }

    suspend fun refresh(): HouseholdInfo = mutex.withLock { load() }

    /**
     * Takes the device's copy as the household when none was read yet, so that a short run in the background (the button of a
     * reminder) does not wait for a server that may not answer. [get] and [supports] ask the server again as usual.
     */
    internal suspend fun recall() {
        mutex.withLock {
            if (_info.value != null) return
            val household = app.offline.load(HouseholdKeys.HOUSEHOLD.name, HouseholdKeys.HOUSEHOLD.serializer)?.value ?: return
            val directory = app.offline.load(HouseholdKeys.USERS.name, HouseholdKeys.USERS.serializer)?.value ?: return
            fromDevice = true
            askedAt = null
            _info.value = infoOf(household, directory)
        }
    }

    internal fun clear() {
        _info.value = null
        fromDevice = false
        askedAt = null
    }

    private fun askAgain(): Boolean = askedAt?.let { it.elapsedNow() > ASK_AGAIN_AFTER } ?: true

    private suspend fun load(): HouseholdInfo {
        val reads = app.reads()
        val household: Household = reads.read(HouseholdKeys.HOUSEHOLD) { app.api.household.householdGet() }
        val directory = reads.read(HouseholdKeys.USERS) { app.api.users.usersDirectory() }
        val loaded = infoOf(household, directory)
        fromDevice = reads.staleSince != null
        askedAt = TimeSource.Monotonic.markNow()
        _info.value = loaded
        return loaded
    }

    private fun infoOf(
        household: Household,
        directory: UsersDirectoryResponse,
    ) = HouseholdInfo(
        name = household.name,
        timezone = household.timezone,
        currency = household.currency,
        members = directory.items.map { Member(it.id, it.displayName, it.ownershipBps) },
        currencies = household.currencies ?: Household.CURRENCIES_VALUES,
        features = household.features ?: emptyList(),
    )

    /**
     * Takes what the replica fetched as the household of this session. The replica asks the server itself (a failure must fail its
     * source, which [refresh] through the device's copy would hide) and keeps the answers in the cache; this only makes them the
     * household everything else reads, without the lock that [get] holds while it loads (the replica's requests wait for their budget).
     */
    internal fun install(
        household: Household,
        directory: UsersDirectoryResponse,
    ) {
        val loaded = infoOf(household, directory)
        fromDevice = false
        askedAt = TimeSource.Monotonic.markNow()
        _info.value = loaded
    }

    /**
     * Takes [features] as what the server can do without asking it, for the share sheet, which has nothing of the household but this list.
     */
    internal fun assume(features: List<String>) {
        fromDevice = false
        _info.value = HouseholdInfo(name = "", timezone = "UTC", currency = "CHF", members = emptyList(), features = features)
    }

    private companion object {
        val ASK_AGAIN_AFTER = 30.seconds
    }
}
