package ch.orellbuehler.hauswart.feature.outbox

import kotlin.test.Test
import kotlin.test.assertEquals

class LingeringTest {
    private val lingering = Lingering<String>({ it.substringBefore(':') }, { it.substringBefore(':') + ":sending" })

    @Test
    fun anItemThatLeftTheOutboxStaysAsSendingUntilTheReloadAfterItLanded() {
        assertEquals(listOf("a:wait"), lingering.show(listOf("a:wait")))
        // the outbox gave it up, the list has not been read again yet
        assertEquals(listOf("a:sending"), lingering.show(emptyList()))
        val reload = lingering.started()
        assertEquals(listOf("a:sending"), lingering.show(emptyList()))
        lingering.landed(reload)
        assertEquals(emptyList(), lingering.show(emptyList()))
    }

    @Test
    fun aReloadThatBeganBeforeTheItemLeftDoesNotRemoveIt() {
        lingering.show(listOf("a:wait"))
        val early = lingering.started()
        lingering.show(emptyList())
        lingering.landed(early)
        assertEquals(listOf("a:sending"), lingering.show(emptyList()))
        lingering.landed(lingering.started())
        assertEquals(emptyList(), lingering.show(emptyList()))
    }

    @Test
    fun anItemTheScreenAddedItselfOrThePersonDiscardedDoesNotLinger() {
        lingering.show(listOf("a:wait", "b:wait"))
        lingering.discarded("a")
        assertEquals(listOf("b:sending"), lingering.show(emptyList()))
        lingering.clear()
        assertEquals(emptyList(), lingering.show(emptyList()))
    }

    @Test
    fun theOrderOfWhatWaitsIsKeptAndTheSentOnesComeAfterIt() {
        lingering.show(listOf("a:wait", "b:wait", "c:wait"))
        assertEquals(listOf("b:wait", "c:wait", "a:sending"), lingering.show(listOf("b:wait", "c:wait")))
    }
}
