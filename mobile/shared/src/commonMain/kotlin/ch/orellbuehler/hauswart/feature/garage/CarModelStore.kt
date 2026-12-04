package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.files.MAX_UPLOAD_BYTES
import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job

const val MODEL_NONE = "none"
const val MODEL_LOADING = "loading"
const val MODEL_READY = "ready"
const val MODEL_FAILED = "failed"

/** The largest model file the app downloads: what the server takes as an upload (25 MiB). */
const val MODEL_MAX_BYTES: Long = MAX_UPLOAD_BYTES

/** What the vehicle's details say about its 3D model (`Vehicle.model`); [key] changes whenever the model does. */
data class CarModelSummary(
    val filename: String,
    val size: Long,
    val updatedAt: String,
) {
    val key: String get() = "$filename|$size|$updatedAt"
}

data class CarModelState(
    /** [MODEL_NONE] (no model, or not asked for yet), [MODEL_LOADING], [MODEL_READY] or [MODEL_FAILED]. */
    val phase: String = MODEL_NONE,
    /** The size of the file for the skeleton ("4.2 MB"). */
    val sizeText: String? = null,
    /** The cached file the apps serve to the page; set when [phase] is [MODEL_READY]. The bytes never enter the state. */
    val path: String? = null,
    val sha256: String? = null,
    /** Model part (`wheels`, ...) -> node names. */
    val parts: Map<String, List<String>> = emptyMap(),
    /** [MODEL_FAILED]: why the file could not be read or downloaded. */
    val error: UiError? = null,
    /** What the page reported: one of the `MODEL_ERROR_*` codes, `contextLost`, or null. */
    val viewerError: String? = null,
    /** The page shows the model. */
    val shown: Boolean = false,
    /** The model part the person tapped, or null. */
    val selected: String? = null,
    /** The row of the part menu that belongs to [selected], or null. */
    val selectedMenuPart: String? = null,
    /** One finger turns the car in every direction instead of scrolling the screen. */
    val free: Boolean = false,
    /** Counts the starts of a load; the apps make a new web view when it changes. */
    val attempt: Int = 0,
) {
    /**
     * The device cannot draw the model (no WebGL): the header is what it was without a model, with no retry because
     * that does not change. A lost context is not this: it is a [problem] with a retry, and [CarModelStore.viewerResumed]
     * builds the viewer again when the screen comes back.
     */
    val fallback: Boolean get() = viewerError == MODEL_ERROR_NO_WEBGL

    /** The web view is on screen: the file is there and the device can draw it. */
    val showsViewer: Boolean get() = phase == MODEL_READY && path != null && !fallback && problem == null

    /** The sentence under a failed header, null while all is well. */
    val problem: String? get() = problemOf(this)

    /** Whether trying again can change [problem]. */
    val canRetry: Boolean get() = problem != null && viewerError !in NO_RETRY
}

private val NO_RETRY = setOf(MODEL_ERROR_TOO_HEAVY, MODEL_ERROR_DEGENERATE, MODEL_ERROR_NO_MESHES)

private fun problemOf(state: CarModelState): String? =
    when (state.viewerError) {
        MODEL_ERROR_PARSE_FAILED -> tr("garage_model_parse_failed")
        MODEL_ERROR_NO_MESHES -> tr("garage_model_empty")
        MODEL_ERROR_TOO_HEAVY -> tr("garage_model_too_heavy")
        MODEL_ERROR_DEGENERATE -> tr("garage_model_degenerate")
        MODEL_ERROR_LOAD_FAILED -> tr("garage_model_load_failed")
        MODEL_PAGE_CONTEXT_LOST -> tr("m_garage_model_context_lost")
        else -> if (state.phase == MODEL_FAILED) state.error?.message ?: tr("garage_model_load_failed") else null
    }

/**
 * The 3D model of one car on the car screen: reads the model's details and file once the car's details say there is one,
 * keeps the file in [ModelCache] (so reopening the car does not download it again), tells the apps where it is, and
 * follows what the web view reports (the part the person tapped, errors). The apps own the web view; this store owns
 * every decision: see [ModelBridge.kt] for the messages.
 */
class CarModelStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<CarModelState>(CarModelState()) {
    private var summary: CarModelSummary? = null
    private var job: Job? = null

    /**
     * The car's details changed: [next] is null when it has no model. Called by the screen with every load of the car;
     * a model whose summary did not change is not read again (unless it failed).
     */
    fun setModel(next: CarModelSummary?) {
        if (next == null) {
            summary = null
            job?.cancel()
            update { CarModelState(attempt = it.attempt) }
            job = launch(::fail) { app.modelCache.forget(id) }
            return
        }
        if (next == summary && current.phase != MODEL_FAILED) {
            if (current.phase == MODEL_READY) checkFile(next)
            return
        }
        summary = next
        load(next)
    }

    /** Reads the model again after a failure, also the page's; after a lost context the viewer is built again, the file is kept. */
    fun retry() {
        val known = summary ?: return
        if (current.phase == MODEL_READY && current.viewerError == MODEL_PAGE_CONTEXT_LOST) {
            rebuildViewer()
        } else {
            load(known)
        }
    }

    /**
     * The screen is in front again. A web view that lost its drawing context in the background (phones do that) gets a new
     * attempt, and a file the system emptied meanwhile is downloaded again; anything else stays as it is.
     */
    fun viewerResumed() {
        if (current.phase != MODEL_READY) return
        if (current.viewerError == MODEL_PAGE_CONTEXT_LOST) {
            rebuildViewer()
        } else {
            summary?.let(::checkFile)
        }
    }

    private fun rebuildViewer() {
        update {
            it.copy(viewerError = null, shown = false, selected = null, selectedMenuPart = null, attempt = it.attempt + 1)
        }
    }

    /** The cached file may be gone (the system empties cache folders): the state said ready, so look, off the main thread. */
    private fun checkFile(known: CarModelSummary) {
        val path = current.path ?: return
        job?.cancel()
        job =
            launch(::fail) {
                if (app.modelCache.exists(path)) return@launch
                begin(known)
                fetch(known)
            }
    }

    private fun fail(e: UiError) {
        update { it.copy(phase = MODEL_FAILED, error = e) }
    }

    private suspend fun forgetModel() {
        app.modelCache.forget(id)
        update { CarModelState(attempt = it.attempt) }
    }

    private fun begin(known: CarModelSummary) {
        update {
            CarModelState(phase = MODEL_LOADING, sizeText = formatBytes(known.size), free = it.free, attempt = it.attempt + 1)
        }
    }

    private fun failed(code: String) = fail(UiError(tr("garage_model_load_failed"), code))

    /** Reads the model's details and file; a 404 on either means the car has no model (any more). */
    private fun load(known: CarModelSummary) {
        job?.cancel()
        begin(known)
        job = launch(::fail) { fetch(known) }
    }

    private suspend fun fetch(known: CarModelSummary) {
        val model =
            try {
                app.api.vehicles.vehicleModelGet(id)
            } catch (e: ApiException) {
                if (e.code == "not_found") {
                    summary = null
                    forgetModel()
                    return
                }
                throw e
            }
        if (model.size > MODEL_MAX_BYTES) {
            failed("too_large")
            return
        }
        val parts =
            mapOf(
                "wheels" to model.parts.wheels,
                "engine" to model.parts.engine,
                "energy" to model.parts.energy,
                "body" to model.parts.body,
                "accessories" to model.parts.accessories,
            )
        var path = app.modelCache.find(id, model.sha256, model.size)
        if (path == null) {
            // the details and the file are two reads: the file must be exactly what the details described
            val bytes =
                try {
                    app.http
                        .binary("GET", "/api/v1/assets/${ApiHttp.segment(id)}/vehicle/model/file", emptyList(), maxBytes = model.size)
                        .bytes
                } catch (e: ApiException) {
                    when (e.code) {
                        "not_found" -> {
                            summary = null
                            forgetModel()
                            return
                        }
                        ApiException.TOO_LARGE -> {
                            failed("size_mismatch")
                            return
                        }
                        else -> throw e
                    }
                }
            if (bytes.size.toLong() != model.size) {
                failed("size_mismatch")
                return
            }
            path = app.modelCache.store(id, model.sha256, bytes)
        }
        if (path == null) {
            failed("storage")
            return
        }
        update {
            it.copy(
                phase = MODEL_READY,
                sizeText = formatBytes(model.size),
                path = path,
                sha256 = model.sha256,
                parts = parts,
                error = null,
                viewerError = null,
                shown = false,
                selected = null,
                selectedMenuPart = null,
            )
        }
    }

    /** A new web view starts: nothing is shown until its page says `loaded`. */
    fun viewerAttached() {
        update { it.copy(shown = false) }
    }

    /**
     * A string the web view posted. Anything that is not a message of the protocol is ignored. True when the page said
     * `ready`: the app then sends [startMessages] (after the theme and reduced motion, which only the platform knows).
     */
    fun onPageMessage(raw: String): Boolean {
        val message = decodePageMessage(raw) ?: return false
        when (message.kind) {
            MODEL_PAGE_READY -> return true
            MODEL_PAGE_LOADED -> update { it.copy(shown = true, viewerError = null) }
            MODEL_PAGE_PICK -> pick(message.node)
            MODEL_PAGE_ERROR -> update { it.copy(shown = false, viewerError = message.code, selected = null, selectedMenuPart = null) }
            MODEL_PAGE_CONTEXT_LOST ->
                update {
                    it.copy(shown = false, viewerError = MODEL_PAGE_CONTEXT_LOST, selected = null, selectedMenuPart = null)
                }
        }
        return false
    }

    /** The web view cannot be made at all (the page is missing, the render process died). */
    fun onViewerFailed() {
        update { it.copy(shown = false, viewerError = MODEL_ERROR_LOAD_FAILED, selected = null, selectedMenuPart = null) }
    }

    /** A tap on the car: the part of the node moves out; the same part again, the background or a node of no part puts it back. */
    private fun pick(node: String?) {
        val now = current
        val part = node?.let { modelPartOfNode(now.parts, it) }
        if (part == null) {
            // a tap on a node that no part has leaves the selection as it is; the background clears it
            if (node == null) update { it.copy(selected = null, selectedMenuPart = null) }
            return
        }
        if (now.selected == part) {
            update { it.copy(selected = null, selectedMenuPart = null) }
        } else {
            update { it.copy(selected = part, selectedMenuPart = menuPartOfModelPart(part)) }
        }
    }

    /** Leaving the screen, or anything else that ends the selection. */
    fun clearSelection() {
        if (current.selected != null) update { it.copy(selected = null, selectedMenuPart = null) }
    }

    /** The touch toggle: one finger turns the car in every direction ([free]) or leaves vertical swipes to the screen. */
    fun setFree(free: Boolean) {
        update { it.copy(free = free) }
    }

    /** The messages the apps send after the page said `ready`, in order. */
    fun startMessages(): List<String> {
        val state = current
        return listOf(
            modelPartsMessage(state.parts),
            modelTouchModeMessage(state.free),
            modelActiveMessage(state.selected),
            modelLoadMessage(state.sha256 ?: ""),
        ).map(::modelScript)
    }

    /** The selection as a script, for when it changes after the load. */
    fun activeScript(): String = modelScript(modelActiveMessage(current.selected))

    /** The touch mode as a script, for when the toggle changes after the load. */
    fun touchScript(): String = modelScript(modelTouchModeMessage(current.free))
}

/** The page's script for a theme and for reduced motion (the platforms read both from the system). */
fun modelThemeScript(
    red: Int,
    green: Int,
    blue: Int,
): String = modelScript(modelThemeMessage(null, modelColor(red, green, blue)))

fun modelReducedMotionScript(reduced: Boolean): String = modelScript(modelReducedMotionMessage(reduced))
