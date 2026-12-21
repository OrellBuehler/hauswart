package ch.orellbuehler.hauswart.offline

import kotlinx.serialization.KSerializer

/**
 * A name a kept answer is stored under, with the serializer that reads and writes it: one key, one type. Keys are made only by
 * a [KeyGroup] (an `object` in a `<Feature>Offline.kt`), so that every key of the app is declared in one place that a test can
 * list, and so that the name and the serializer cannot drift apart.
 */
internal sealed interface KeyPattern {
    /** The name, or, for a [CacheKeyFamily], its prefix followed by `*`. */
    val pattern: String
}

internal class CacheKey<T> internal constructor(
    val name: String,
    val serializer: KSerializer<T>,
) : KeyPattern {
    override val pattern: String get() = name
}

/** Keys of one shape that differ in a part of the name (an id, a book and a year): [prefix] ends with a dot. */
internal class CacheKeyFamily<T> internal constructor(
    val prefix: String,
    val serializer: KSerializer<T>,
) : KeyPattern {
    override val pattern: String get() = "$prefix*"

    /** The key of the member named by [parts], joined with dots after the prefix. */
    fun of(vararg parts: String): CacheKey<T> = CacheKey(prefix + parts.joinToString("."), serializer)
}

/**
 * The keys of one area. Declare them as `val`s of an `object` that extends this, in the area's `<Feature>Offline.kt`, and list the
 * object in [KEY_GROUPS] (`ReplicaSources.kt`). `ReplicaSourcesTest` fails for a key that no [ReplicaSource] writes and that
 * [NOT_YET_REPLICATED] does not list, and `ReplicaKeysTest` fails for a group that is not in [KEY_GROUPS].
 */
internal abstract class KeyGroup {
    private val declared = mutableListOf<KeyPattern>()

    /** Every key and family this group declares. */
    val patterns: List<String> get() = declared.map { it.pattern }

    protected fun <T> key(
        name: String,
        serializer: KSerializer<T>,
    ): CacheKey<T> = CacheKey(name, serializer).also { declared += it }

    protected fun <T> family(
        prefix: String,
        serializer: KSerializer<T>,
    ): CacheKeyFamily<T> {
        require(prefix.endsWith(".")) { "a family prefix ends with a dot: $prefix" }
        return CacheKeyFamily(prefix, serializer).also { declared += it }
    }
}

/** The patterns of [keys], for the list of a [ReplicaSource]. */
internal fun keysOf(vararg keys: KeyPattern): List<String> = keys.map { it.pattern }
