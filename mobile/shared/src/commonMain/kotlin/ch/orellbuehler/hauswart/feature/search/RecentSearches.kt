package ch.orellbuehler.hauswart.feature.search

import ch.orellbuehler.hauswart.platform.KeyValueStore
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * What this person last searched for on this device, the latest first. Plain storage of the device: it never reaches the server, and
 * it goes when the session ends.
 */
internal class RecentSearches(
    private val store: KeyValueStore,
) {
    /** Empty when there are none or they cannot be read. */
    fun list(): List<String> {
        val text = store.load(KEY) ?: return emptyList()
        return runCatching { Json.decodeFromString(SERIALIZER, text) }.getOrNull().orEmpty()
    }

    /** Puts [query] in front; the same words written differently (case, spaces around them) are one search. */
    fun add(query: String) {
        val text = query.trim()
        if (text.length < MIN_LENGTH) return
        val others = list().filterNot { it.equals(text, ignoreCase = true) }
        store.save(KEY, Json.encodeToString(SERIALIZER, (listOf(text) + others).take(MAX)))
    }

    fun clear() = store.delete(KEY)

    private companion object {
        const val KEY = "recent_searches"
        const val MAX = 8
        const val MIN_LENGTH = 2
        val SERIALIZER = ListSerializer(String.serializer())
    }
}
