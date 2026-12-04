package ch.orellbuehler.hauswart.feature.garage

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/*
 * The protocol between the apps and the page of the 3D view (`mobile/viewer/bridge.ts` is its mirror; change both
 * together). The page is the web's car viewer bundled into one HTML file and shown in a web view with JavaScript on.
 * App -> page: JSON objects with a `type`, each handed over as a JavaScript string literal (see [modelScript]).
 * Page -> app: JSON strings, decoded strictly by [decodePageMessage]; the page is untrusted.
 */

/** The fake host of the page and of the model: nothing resolves it, the apps answer every request to it themselves. */
const val MODEL_VIEWER_HOST = "viewer.hauswart.invalid"

/** The origin of the page on Android (requests are answered in `shouldInterceptRequest`). */
const val MODEL_VIEWER_ANDROID_ORIGIN = "https://$MODEL_VIEWER_HOST"

/** The scheme of the page and the model on iOS (a `WKURLSchemeHandler`). */
const val MODEL_VIEWER_IOS_SCHEME = "hauswart-viewer"

const val MODEL_VIEWER_PAGE_PATH = "/car-viewer.html"

/** The one path the model is served at; the page asks for it with `?v=<sha256>`. */
const val MODEL_FILE_PATH = "/model.glb"

/** The page in the app's resources (Android assets, iOS bundle). */
const val MODEL_VIEWER_RESOURCE = "car-viewer"
const val MODEL_VIEWER_RESOURCE_EXTENSION = "html"

/** The name of the one door from the page to the app: `window.hauswartHost.postMessage(string)` / `webkit.messageHandlers.hauswartHost`. */
const val MODEL_HOST_NAME = "hauswartHost"

const val MODEL_PAGE_READY = "ready"
const val MODEL_PAGE_LOADED = "loaded"
const val MODEL_PAGE_PICK = "pick"
const val MODEL_PAGE_ERROR = "error"
const val MODEL_PAGE_CONTEXT_LOST = "contextLost"

/** The codes of the viewer (`ViewerErrorCode`) plus `load_failed`: the page could not fetch the bytes from the app. */
const val MODEL_ERROR_NO_WEBGL = "no_webgl"
const val MODEL_ERROR_PARSE_FAILED = "parse_failed"
const val MODEL_ERROR_NO_MESHES = "no_meshes"
const val MODEL_ERROR_TOO_HEAVY = "too_heavy"
const val MODEL_ERROR_DEGENERATE = "degenerate"
const val MODEL_ERROR_LOAD_FAILED = "load_failed"

private val PAGE_ERROR_CODES =
    setOf(
        MODEL_ERROR_NO_WEBGL,
        MODEL_ERROR_PARSE_FAILED,
        MODEL_ERROR_NO_MESHES,
        MODEL_ERROR_TOO_HEAVY,
        MODEL_ERROR_DEGENERATE,
        MODEL_ERROR_LOAD_FAILED,
    )

/** The parts of a model, in the order of the server's part map. */
val MODEL_PARTS = listOf("wheels", "engine", "energy", "body", "accessories")

/** The longest message and node name the app reads from the page. */
const val MODEL_MAX_PAGE_MESSAGE = 4096
const val MODEL_MAX_NODE_NAME = 800

/**
 * One message of the page, flat so that Swift can read it: [kind] is one of the `MODEL_PAGE_*` constants and only the
 * fields of that kind mean something ([node] and [code] are null otherwise, the counts 0).
 */
data class PageMessage(
    val kind: String,
    /** `pick`: the node's name in the file; null is a tap on the background. */
    val node: String? = null,
    /** `error`: one of the `MODEL_ERROR_*` codes. */
    val code: String? = null,
    /** `loaded`: how many named nodes the model has. */
    val nodes: Int = 0,
    /** `loaded`: how many triangles it has. */
    val triangles: Int = 0,
)

/**
 * What the page said, or null when it is not exactly a message of this protocol: not JSON, not an object, an unknown
 * `type`, a missing or mistyped field, a string over the caps. An unknown error code reads as `parse_failed`.
 */
fun decodePageMessage(raw: String): PageMessage? {
    if (raw.length > MODEL_MAX_PAGE_MESSAGE) return null
    val data: JsonElement =
        try {
            Json.parseToJsonElement(raw)
        } catch (e: SerializationException) {
            return null
        } catch (e: IllegalArgumentException) {
            return null
        }
    val obj = data as? JsonObject ?: return null
    return when (text(obj["type"])) {
        MODEL_PAGE_READY -> PageMessage(MODEL_PAGE_READY)
        MODEL_PAGE_CONTEXT_LOST -> PageMessage(MODEL_PAGE_CONTEXT_LOST)
        MODEL_PAGE_LOADED -> {
            val nodes = count(obj["nodes"]) ?: return null
            val triangles = count(obj["triangles"]) ?: return null
            PageMessage(MODEL_PAGE_LOADED, nodes = nodes, triangles = triangles)
        }
        MODEL_PAGE_PICK -> {
            val node = obj["node"]
            when {
                node == null -> null
                node is JsonNull -> PageMessage(MODEL_PAGE_PICK)
                else -> text(node)?.takeIf { it.length <= MODEL_MAX_NODE_NAME }?.let { PageMessage(MODEL_PAGE_PICK, node = it) }
            }
        }
        MODEL_PAGE_ERROR -> {
            val code = text(obj["code"]) ?: return null
            PageMessage(MODEL_PAGE_ERROR, code = if (code in PAGE_ERROR_CODES) code else MODEL_ERROR_PARSE_FAILED)
        }
        else -> null
    }
}

private fun text(element: JsonElement?): String? = (element as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun count(element: JsonElement?): Int? {
    val primitive = element as? JsonPrimitive ?: return null
    if (primitive.isString) return null
    return primitive.intOrNull?.takeIf { it in 0..100_000_000 }
}

/** `load`: where the page fetches the bytes from (its own origin); [sha256] only keeps the address distinct per file. */
fun modelLoadMessage(sha256: String): String =
    buildJsonObject {
        put("type", "load")
        put("url", "$MODEL_FILE_PATH?v=${sha256.filter { it.isDigit() || it in 'a'..'f' }.take(64)}")
    }.toString()

/** `setParts`: the node names of each part; a missing part is empty. */
fun modelPartsMessage(parts: Map<String, List<String>>): String =
    buildJsonObject {
        put("type", "setParts")
        put(
            "parts",
            buildJsonObject {
                MODEL_PARTS.forEach { part -> put(part, JsonArray((parts[part] ?: emptyList()).map { JsonPrimitive(it) })) }
            },
        )
    }.toString()

/** `setActive`: the model part to pull out of the car, null puts everything back. */
fun modelActiveMessage(part: String?): String =
    buildJsonObject {
        put("type", "setActive")
        put("part", if (part != null && part in MODEL_PARTS) JsonPrimitive(part) else JsonNull)
    }.toString()

/** `setTheme`: colours as `#rrggbb` ([modelColor]); a null [background] leaves the page transparent. */
fun modelThemeMessage(
    background: String?,
    accent: String,
): String =
    buildJsonObject {
        put("type", "setTheme")
        put("background", if (background != null && isModelColor(background)) JsonPrimitive(background) else JsonNull)
        put("accent", if (isModelColor(accent)) accent else MODEL_DEFAULT_ACCENT)
    }.toString()

fun modelReducedMotionMessage(reduced: Boolean): String =
    buildJsonObject {
        put("type", "setReducedMotion")
        put("reduced", reduced)
    }.toString()

/** `setTouchMode`: `free` takes every gesture (the person turns the car in all directions), `scroll` leaves vertical swipes to the screen. */
fun modelTouchModeMessage(free: Boolean): String =
    buildJsonObject {
        put("type", "setTouchMode")
        put("mode", if (free) "free" else "scroll")
    }.toString()

/** The script that hands [message] to the page: a call with one JavaScript string literal, never code built from the message. */
fun modelScript(message: String): String = "window.hauswartReceive(${JsonPrimitive(message)});"

const val MODEL_DEFAULT_ACCENT = "#107f6d"

private val COLOR = Regex("#[0-9a-fA-F]{6}")

private fun isModelColor(value: String): Boolean = COLOR.matches(value)

/** `#rrggbb` of a colour whose channels are 0..255. */
fun modelColor(
    red: Int,
    green: Int,
    blue: Int,
): String {
    fun channel(value: Int): String = value.coerceIn(0, 255).toString(16).padStart(2, '0')
    return "#" + channel(red) + channel(green) + channel(blue)
}

/** The model part a pick of the car selects for a row of the part menu, and back. */
private val MENU_OF_MODEL_PART =
    mapOf("wheels" to "tires", "engine" to "service", "energy" to "energy", "body" to "papers", "accessories" to "accessories")

/** The row of the part menu that shows [modelPart]; null for a part the menu has no row for. */
fun menuPartOfModelPart(modelPart: String): String? = MENU_OF_MODEL_PART[modelPart]

/** The model part of the node [node] in [parts]; null when no part has it. */
fun modelPartOfNode(
    parts: Map<String, List<String>>,
    node: String,
): String? = MODEL_PARTS.firstOrNull { parts[it]?.contains(node) == true }
