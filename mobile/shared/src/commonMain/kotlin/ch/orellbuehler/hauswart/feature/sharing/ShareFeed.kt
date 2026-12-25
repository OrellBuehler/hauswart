package ch.orellbuehler.hauswart.feature.sharing

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.Defect
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.core.StoreSubscription
import ch.orellbuehler.hauswart.feature.defects.DefectKeys
import ch.orellbuehler.hauswart.feature.defects.isActiveDefectStatus
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

/**
 * What the share sheet, a process of its own, needs to send as the person who is signed in. It holds the device token: the platform
 * keeps it where it keeps the token itself (the keychain), in a part only the app and its share sheet can read.
 */
@Serializable
internal data class ShareAccess(
    val server: String,
    val token: String,
    val user: User,
    val locale: String,
    /** What the server can do (`GET /household`), so that the sheet need not ask first. */
    val features: List<String> = emptyList(),
)

/** The devices and the open defects the share sheet offers without a connection, in a file. */
@Serializable
internal data class SharePlaces(
    /** Whose they are, see [HauswartApp.offlineOwner]: another person's are not shown. */
    val owner: String,
    val assets: List<SharePlace>,
    val defects: List<SharePlace>,
)

@Serializable
internal data class SharePlace(
    val id: String,
    val title: String,
    val detail: String,
)

internal fun sharePlaces(
    owner: String,
    assets: List<Asset>,
    defects: List<Defect>,
): SharePlaces =
    SharePlaces(
        owner = owner,
        assets =
            assets
                .filter { it.archivedAt == null }
                .map { SharePlace(it.id, it.name, joined(it.manufacturer, it.model, it.vehicle?.plate, it.roomName)) }
                .sortedBy { it.title.lowercase() },
        defects =
            defects
                .filter { isActiveDefectStatus(it.status) }
                .sortedByDescending { it.createdAt }
                .map { SharePlace(it.id, it.title, joined(it.assetName, it.roomName)) },
    )

private fun joined(vararg parts: String?): String = parts.filterNot { it.isNullOrBlank() }.joinToString(" · ")

/** Reads what [ShareFeed] wrote; null for nothing, or for what another version of the app wrote. */
internal inline fun <reified T> readShared(text: String?): T? =
    text?.let {
        try {
            ApiHttp.JSON.decodeFromString<T>(it)
        } catch (e: SerializationException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        }
    }

/** The app's side of the share sheet: hands the platform what [ShareSheetStore] needs, as texts to put where the sheet can read them. */
class ShareFeed(
    private val app: HauswartApp,
) {
    /**
     * Hands over the access now and whenever it changes (sign-in and sign-out, the language, what the server can do), until the
     * subscription is cancelled. Null when nobody is signed in: the old one must be deleted.
     */
    fun watchAccess(onAccess: (String?) -> Unit): StoreSubscription {
        val job =
            app.background.launch {
                if (app.session.state.value.signedIn) app.household.recall()
                combine(app.session.state, app.localeFlow, app.household.info) { _, _, _ -> access() }
                    .distinctUntilChanged()
                    .collect { onAccess(it) }
            }
        return StoreSubscription(job)
    }

    /** Hands over the devices and defects this device knows of, on the main thread; null when nobody is signed in. */
    fun places(onPlaces: (String?) -> Unit) {
        app.background.launch { onPlaces(places()) }
    }

    internal fun access(): String? {
        val server = app.session.serverUrl ?: return null
        val user = app.session.user ?: return null
        val token = app.session.token ?: return null
        val access = ShareAccess(server, token, user, app.locale, app.household.features)
        return ApiHttp.JSON.encodeToString(ShareAccess.serializer(), access)
    }

    internal suspend fun places(): String? {
        val owner = app.offlineOwner() ?: return null
        val assets = app.offline.load(InventoryKeys.ASSETS_ALL.name, InventoryKeys.ASSETS_ALL.serializer)?.value
        val defects = app.offline.load(DefectKeys.LIST.name, DefectKeys.LIST.serializer)?.value
        val places = sharePlaces(owner, assets.orEmpty(), defects.orEmpty())
        return ApiHttp.JSON.encodeToString(SharePlaces.serializer(), places)
    }
}
