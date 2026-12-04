package ch.orellbuehler.hauswart.android.ui.garage

import android.annotation.SuppressLint
import android.content.Context
import android.database.ContentObserver
import android.graphics.Color.TRANSPARENT
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ch.orellbuehler.hauswart.feature.garage.CarModelState
import ch.orellbuehler.hauswart.feature.garage.CarModelStore
import ch.orellbuehler.hauswart.feature.garage.MODEL_FILE_PATH
import ch.orellbuehler.hauswart.feature.garage.MODEL_HOST_NAME
import ch.orellbuehler.hauswart.feature.garage.MODEL_NONE
import ch.orellbuehler.hauswart.feature.garage.MODEL_VIEWER_ANDROID_ORIGIN
import ch.orellbuehler.hauswart.feature.garage.MODEL_VIEWER_HOST
import ch.orellbuehler.hauswart.feature.garage.MODEL_VIEWER_PAGE_PATH
import ch.orellbuehler.hauswart.feature.garage.MODEL_VIEWER_RESOURCE
import ch.orellbuehler.hauswart.feature.garage.MODEL_VIEWER_RESOURCE_EXTENSION
import ch.orellbuehler.hauswart.feature.garage.modelActiveMessage
import ch.orellbuehler.hauswart.feature.garage.modelReducedMotionScript
import ch.orellbuehler.hauswart.feature.garage.modelScript
import ch.orellbuehler.hauswart.feature.garage.modelThemeScript
import ch.orellbuehler.hauswart.feature.garage.modelTouchModeMessage
import ch.orellbuehler.hauswart.i18n.tr
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException

/** True when the person turned animations off in the system settings (the reading `prefers-reduced-motion` would give). */
private fun Context.animationsOff(): Boolean = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

/** [animationsOff] as state: it changes when the person changes the setting while the screen is open. */
@Composable
private fun rememberAnimationsOff(): Boolean {
    val context = LocalContext.current
    var off by remember { mutableStateOf(context.animationsOff()) }
    DisposableEffect(context) {
        val observer =
            object : ContentObserver(Handler(Looper.getMainLooper())) {
                override fun onChange(selfChange: Boolean) {
                    off = context.animationsOff()
                }
            }
        context.contentResolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        onDispose { context.contentResolver.unregisterContentObserver(observer) }
    }
    return off
}

/**
 * The 3D view of the car at the top of the car screen: a web view with JavaScript on that shows the web app's viewer from the
 * app's own resources. It is the only web view with JavaScript; see `mobile/CLAUDE.md` ("The 3D view"). A skeleton while the
 * model loads, an error with a retry, nothing at all when the device cannot draw it ([CarModelState.fallback]).
 */
@Composable
fun CarModelView(
    store: CarModelStore,
    state: CarModelState,
    name: String,
    modifier: Modifier = Modifier,
) {
    // a web view that lost its drawing context in the background is built again when the screen is back (also while the
    // problem is shown, when no web view is in the composition)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(store, lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) store.viewerResumed() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    if (state.phase == MODEL_NONE || state.fallback) return
    Box(
        modifier
            .fillMaxWidth()
            .aspectRatio(MODEL_ASPECT)
            .clip(RoundedCornerShape(12.dp))
            .semantics { contentDescription = tr("m_garage_model_aria", "name" to name) },
    ) {
        val problem = state.problem
        when {
            problem != null -> ModelProblem(problem, state.canRetry, onRetry = store::retry)
            state.showsViewer ->
                key(state.attempt) {
                    ModelWebView(store, state)
                    if (!state.shown) ModelSkeleton(state.sizeText)
                    if (state.shown) {
                        FilledTonalButton(
                            onClick = { store.setFree(!state.free) },
                            modifier = Modifier.align(Alignment.TopEnd).padding(8.dp),
                        ) {
                            Text(tr(if (state.free) "garage_model_touch_done" else "garage_model_touch_free"), maxLines = 1)
                        }
                    }
                }
            else -> ModelSkeleton(state.sizeText)
        }
    }
}

private const val MODEL_ASPECT = 16f / 10f

@Composable
private fun ModelSkeleton(sizeText: String?) {
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(Modifier.padding(bottom = 8.dp))
            Text(
                tr("garage_model_loading", "size" to (sizeText ?: "")),
                style = MaterialTheme.typography.bodySmall,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }
    }
}

@Composable
private fun ModelProblem(
    text: String,
    retry: Boolean,
    onRetry: () -> Unit,
) {
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.errorContainer) {
        Column(
            Modifier.fillMaxSize().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
                textAlign = TextAlign.Center,
            )
            if (retry) OutlinedButton(onClick = onRetry) { Text(tr("common_retry"), maxLines = 1) }
        }
    }
}

@Composable
private fun ModelWebView(
    store: CarModelStore,
    state: CarModelState,
) {
    val context = LocalContext.current
    val path = state.path ?: return
    val host = remember(path, state.attempt) { ModelViewerHost(context.applicationContext, store, path) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(host) {
        store.viewerAttached()
        val observer =
            LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_PAUSE -> host.pause()
                    Lifecycle.Event.ON_RESUME -> host.resume()
                    else -> Unit
                }
            }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            host.release()
        }
    }
    val accent = MaterialTheme.colorScheme.primary.toArgb()
    val reduced = rememberAnimationsOff()
    val themeScript = modelThemeScript((accent shr 16) and 0xff, (accent shr 8) and 0xff, accent and 0xff)
    val reducedScript = modelReducedMotionScript(reduced)
    val activeScript = modelScript(modelActiveMessage(state.selected))
    val touchScript = modelScript(modelTouchModeMessage(state.free))
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { host.createView() },
        update = {
            host.theme = themeScript
            host.reducedMotion = reducedScript
            host.active = activeScript
            host.touch = touchScript
            host.sync()
        },
    )
}

/**
 * One web view of one page load: answers every request the page makes itself (the page from the assets, the model from the
 * cache file, a 404 for anything else), cancels every navigation and takes one string at a time from the page. The page can
 * reach nothing else: no network is answered, no file, no other app, and the device token never gets here.
 */
@SuppressLint("SetJavaScriptEnabled")
private class ModelViewerHost(
    private val context: Context,
    private val store: CarModelStore,
    private val filePath: String,
) {
    private val main = Handler(Looper.getMainLooper())
    private var view: WebView? = null
    private var ready = false
    private var released = false
    private var sentActive: String? = null
    private var sentFree: String? = null
    private var sentTheme: String? = null
    private var sentReduced: String? = null

    var theme: String = ""
    var reducedMotion: String = ""
    var active: String = ""
    var touch: String = ""

    fun createView(): WebView {
        val web = WebView(context)
        view = web
        web.setBackgroundColor(TRANSPARENT)
        web.isHorizontalScrollBarEnabled = false
        web.isVerticalScrollBarEnabled = false
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            domStorageEnabled = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            setSupportZoom(false)
            builtInZoomControls = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(false)
        }
        web.webViewClient =
            object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse = answer(request)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean = true

                override fun onRenderProcessGone(
                    view: WebView,
                    detail: RenderProcessGoneDetail,
                ): Boolean {
                    Log.e(TAG, "the render process of the 3D view ended")
                    main.post { if (!released) store.onViewerFailed() }
                    return true
                }
            }
        web.addJavascriptInterface(
            ModelPageDoor(post = { block -> main.post { if (!released) block() } }) { message ->
                if (store.onPageMessage(message) && !ready) start()
            },
            MODEL_HOST_NAME,
        )
        web.loadUrl(MODEL_VIEWER_ANDROID_ORIGIN + MODEL_VIEWER_PAGE_PATH)
        return web
    }

    /** Sends what changed since the last call; before the page said ready nothing goes out (all of it goes with `ready`). */
    fun sync() {
        if (!ready || released) return
        if (sentTheme != theme) send(theme).also { sentTheme = theme }
        if (sentReduced != reducedMotion) send(reducedMotion).also { sentReduced = reducedMotion }
        if (sentFree != touch) send(touch).also { sentFree = touch }
        if (sentActive != active) send(active).also { sentActive = active }
    }

    fun pause() {
        view?.onPause()
    }

    fun resume() {
        view?.onResume()
    }

    fun release() {
        if (released) return
        released = true
        view?.let {
            it.removeJavascriptInterface(MODEL_HOST_NAME)
            it.stopLoading()
            it.destroy()
        }
        view = null
    }

    private fun send(script: String) {
        view?.evaluateJavascript(script, null)
    }

    private fun start() {
        if (released) return
        ready = true
        send(theme)
        send(reducedMotion)
        store.startMessages().forEach(::send)
        sentTheme = theme
        sentReduced = reducedMotion
        sentFree = touch
        sentActive = active
    }

    private fun answer(request: WebResourceRequest): WebResourceResponse {
        val url = request.url
        val ours = url.scheme == "https" && url.host == MODEL_VIEWER_HOST && url.port == -1
        if (!ours || request.method != "GET") return respond(404)
        return try {
            when (url.path) {
                MODEL_VIEWER_PAGE_PATH ->
                    WebResourceResponse(
                        "text/html",
                        "utf-8",
                        200,
                        "OK",
                        mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
                        context.assets.open("$MODEL_VIEWER_RESOURCE.$MODEL_VIEWER_RESOURCE_EXTENSION"),
                    )
                MODEL_FILE_PATH -> {
                    val file = File(filePath)
                    WebResourceResponse(
                        "application/octet-stream",
                        null,
                        200,
                        "OK",
                        mapOf("Cache-Control" to "no-store", "Content-Length" to file.length().toString()),
                        FileInputStream(file),
                    )
                }
                else -> respond(404)
            }
        } catch (e: IOException) {
            Log.e(TAG, "a file of the 3D view could not be read", e)
            if (url.path == MODEL_VIEWER_PAGE_PATH) main.post { if (!released) store.onViewerFailed() }
            respond(404)
        }
    }

    private fun respond(status: Int): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "utf-8",
            status,
            "Not Found",
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0)),
        )

    private companion object {
        const val TAG = "CarModelView"
    }
}
