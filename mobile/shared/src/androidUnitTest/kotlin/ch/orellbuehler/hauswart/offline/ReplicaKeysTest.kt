package ch.orellbuehler.hauswart.offline

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The guard of the copy on the device, the part that needs the source files: every `KeyGroup` of the app is listed in [KEY_GROUPS] (so
 * that `ReplicaSourcesTest` sees its keys), and a cache key is made nowhere but by a group (so that every key is declared with its
 * serializer). What the declared keys must be (written by a source or listed as not yet replicated) is `ReplicaSourcesTest`.
 */
class ReplicaKeysTest {
    private fun sourceDir(): File {
        var dir: File? = File(checkNotNull(System.getProperty("user.dir"))).absoluteFile
        while (dir != null) {
            val candidate = File(dir, "shared/src/commonMain/kotlin")
            if (candidate.isDirectory) return candidate
            dir = dir.parentFile
        }
        error("sources not found from ${System.getProperty("user.dir")}")
    }

    private fun sources() = sourceDir().walkTopDown().filter { it.isFile && it.name.endsWith(".kt") }.toList()

    private val declaration = Regex("""object\s+(\w+)\s*:\s*KeyGroup\(\)""")

    @Test
    fun everyKeyGroupIsListed() {
        val declared =
            sources()
                .flatMap { file -> declaration.findAll(file.readText()).map { it.groupValues[1] } }
                .toSortedSet()
        assertTrue(declared.size >= 8, "found the groups: $declared")
        val listed = KEY_GROUPS.map { it::class.simpleName.orEmpty() }.toSortedSet()
        assertEquals(declared, listed, "a KeyGroup that is missing from KEY_GROUPS (ReplicaSources.kt), or listed twice")
        assertEquals(KEY_GROUPS.size, listed.size)
    }

    @Test
    fun aKeyIsMadeByAGroupAndByNothingElse() {
        val offenders =
            sources()
                .filter { it.name != "CacheKeys.kt" }
                .filter { Regex("""\bCacheKey(Family)?\s*\(""").containsMatchIn(it.readText()) }
                .map { it.name }
        assertEquals(emptyList(), offenders, "construct keys with key(...) or family(...) of a KeyGroup")
    }
}
