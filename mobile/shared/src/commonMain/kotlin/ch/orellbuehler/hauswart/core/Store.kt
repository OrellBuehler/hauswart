package ch.orellbuehler.hauswart.core

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.TOPIC_RECONNECTED
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The logic of one screen. Both apps render [state] and call the store's plain (non-suspending)
 * functions; nothing else of a screen lives in the apps. A store is created when its screen opens
 * and closed with [close] when it goes away.
 */
abstract class Store<S : Any>(
    initial: S,
) {
    protected val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _state = MutableStateFlow(initial)
    val state: StateFlow<S> = _state.asStateFlow()

    /** The state right now. Swift reads this after [subscribe] told it that something changed. */
    val value: S get() = _state.value

    protected val current: S get() = _state.value

    /** Calls [listener] on the main thread after every change of [state], until cancelled. */
    fun subscribe(listener: () -> Unit): StoreSubscription {
        val job = scope.launch { _state.drop(1).collect { listener() } }
        return StoreSubscription(job)
    }

    protected fun update(transform: (S) -> S) {
        _state.update(transform)
    }

    /**
     * Runs [block]; a failure reaches [onError] as the text to show (see [errorText]) and never
     * escapes. Cancellation passes through.
     */
    protected fun launch(
        onError: (UiError) -> Unit,
        block: suspend CoroutineScope.() -> Unit,
    ): Job = launchIn(scope, onError, block)

    /**
     * [launch] in another scope, for work that must finish although the screen is closed meanwhile
     * (an upload): pass [HauswartApp.background]. The store is updated when the work ends, whether
     * or not anyone still looks at it.
     */
    protected fun launchIn(
        outliving: CoroutineScope,
        onError: (UiError) -> Unit,
        block: suspend CoroutineScope.() -> Unit,
    ): Job =
        outliving.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(uiErrorOf(e))
            }
        }

    private class Reaction(
        val topics: Set<String>,
        val reconnect: Boolean,
        val block: () -> Unit,
    )

    private val reactions = mutableListOf<Reaction>()

    /**
     * Calls [block] whenever one of [topics] is reported through [HauswartApp.changed], and, unless [reconnect] is false, when
     * the server answers again after it could not be reached ([TOPIC_RECONNECTED]): a reload block then shows fresh data
     * without the person doing anything. A block must therefore be safe to run at any time: a reload that keeps what the
     * person typed (stores of forms do not register one), not a step of a flow; pass `reconnect = false` for one that is not
     * a reload. One collector serves all blocks of a store, and each runs once per report.
     */
    protected fun onChange(
        app: HauswartApp,
        vararg topics: String,
        reconnect: Boolean = true,
        block: () -> Unit,
    ) {
        reactions += Reaction(topics.toSet(), reconnect, block)
        if (reactions.size > 1) return
        scope.launch {
            app.changes.collect { topic ->
                reactions.toList().forEach { r ->
                    if (topic in r.topics || (topic == TOPIC_RECONNECTED && r.reconnect)) r.block()
                }
            }
        }
    }

    open fun close() {
        scope.cancel()
    }
}

class StoreSubscription internal constructor(
    private val job: Job,
) {
    fun cancel() {
        job.cancel()
    }
}

/** Follows `nextCursor` until a list is exhausted. Household lists are small; screens show all of it. */
suspend fun <T> fetchAll(page: suspend (cursor: String?) -> Pair<List<T>, String?>): List<T> {
    val all = mutableListOf<T>()
    var cursor: String? = null
    var pages = 0
    do {
        val (items, next) = page(cursor)
        all += items
        cursor = next
        pages++
    } while (cursor != null && pages < 200)
    return all
}
