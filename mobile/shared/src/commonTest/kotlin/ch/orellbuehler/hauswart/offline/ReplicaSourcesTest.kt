package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.testing.TestApp
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.builtins.serializer
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** What the sources of the copy say they write against what they write, and the declared cache keys against the sources (the other half of the guard is `ReplicaKeysTest`, which looks for groups that are not listed). */
class ReplicaSourcesTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    @Test
    fun everySourceWritesExactlyTheKeysItDeclares() =
        runTest {
            ReplicaWorld(server).publish()
            val written = mutableSetOf<String>()
            app.offline.onSave = { written += it }
            app.replica.syncAndAwait()
            written -= Replica.INDEX_KEY
            val declared = REPLICA_SOURCES.flatMap { it.keys }
            val undeclared = written.filter { key -> declared.none { keyMatches(key, it) } }
            assertEquals(emptyList(), undeclared, "keys written that no source declares")
            val unwritten = declared.filter { pattern -> written.none { keyMatches(it, pattern) } }
            assertEquals(emptyList(), unwritten, "keys declared that the first pass never wrote")
        }

    @Test
    fun theSourcesAreNamedOnceAndAskForTopicsTheServerHas() {
        assertEquals(REPLICA_SOURCES.size, REPLICA_SOURCES.map { it.name }.toSet().size)
        REPLICA_SOURCES.forEach { source ->
            assertTrue(source.topics.isNotEmpty(), source.name)
            assertTrue(Replica.SYNC_TOPICS.containsAll(source.topics), "${source.name} names a topic the server does not have")
        }
    }

    @Test
    fun everyDeclaredKeyIsWrittenByASourceOrListedAsNotYetReplicatedWithAReason() {
        val declared = KEY_GROUPS.flatMap { it.patterns }
        assertEquals(declared.size, declared.toSet().size, "a key is declared once")
        val sourced = REPLICA_SOURCES.flatMap { it.keys }.toSet()

        // a source may own a narrower part of a family (`comments.defect.*` of `comments.*`): the rest is kept when its screen was shown
        fun narrows(
            part: String,
            whole: String,
        ) = part != whole && keyMatches(part, whole)
        val unowned = declared.filter { d -> d !in sourced && sourced.none { narrows(it, d) } && d !in NOT_YET_REPLICATED }
        assertEquals(
            emptyList(),
            unowned,
            "declared keys that no source writes: add them to the source of their area or to NOT_YET_REPLICATED",
        )
        NOT_YET_REPLICATED.forEach { (pattern, reason) ->
            assertTrue(pattern in declared, "$pattern is listed as not yet replicated but declared by no group")
            assertTrue(reason.isNotBlank(), pattern)
        }
        val undeclared = sourced.filter { s -> s !in declared && declared.none { narrows(s, it) } }
        assertEquals(emptyList(), undeclared, "keys a source names that no group declares")
    }

    @Test
    fun theCheckSeesAKeyNoSourceWrites() {
        val orphan =
            object : KeyGroup() {
                val ONE = key("orphan.one", String.serializer())
            }
        val sourced = REPLICA_SOURCES.flatMap { it.keys }.toSet()
        assertTrue(orphan.patterns.single() !in sourced && orphan.patterns.single() !in NOT_YET_REPLICATED)
    }

    @Test
    fun noKeyIsDeclaredByTwoSourcesAndNotYetReplicated() {
        val declared = REPLICA_SOURCES.flatMap { it.keys }
        NOT_YET_REPLICATED.keys.forEach { notYet ->
            assertTrue(declared.none { keyMatches(notYet.removeSuffix("*"), it) || keyMatches(it.removeSuffix("*"), notYet) }, notYet)
        }
    }
}
