package ch.orellbuehler.hauswart.android.ui.garage

import ch.orellbuehler.hauswart.feature.garage.MODEL_MAX_PAGE_MESSAGE
import kotlin.test.Test
import kotlin.test.assertEquals

class ModelPageDoorTest {
    private val queue = mutableListOf<() -> Unit>()
    private val received = mutableListOf<String>()
    private val door = ModelPageDoor(post = { queue += it }) { received += it }

    private fun runQueue() {
        val work = queue.toList()
        queue.clear()
        work.forEach { it() }
    }

    @Test
    fun aMessageOfTheProtocolIsPostedAndHandled() {
        door.postMessage("""{"type":"loaded","nodes":4,"triangles":100}""")
        assertEquals(1, queue.size)
        runQueue()
        assertEquals(listOf("""{"type":"loaded","nodes":4,"triangles":100}"""), received)
    }

    @Test
    fun aMessageOverTheCapOrOutsideTheProtocolIsDroppedBeforeItIsPosted() {
        door.postMessage("""{"type":"pick","node":"${"x".repeat(MODEL_MAX_PAGE_MESSAGE)}"}""")
        door.postMessage("{")
        door.postMessage("""{"type":"hack"}""")
        assertEquals(0, queue.size)
    }

    @Test
    fun aSecondReadyOfTheSamePageLoadIsDropped() {
        door.postMessage("""{"type":"ready"}""")
        door.postMessage("""{"type":"ready"}""")
        assertEquals(1, queue.size)
        runQueue()
        door.postMessage("""{"type":"ready"}""")
        assertEquals(0, queue.size)
        assertEquals(1, received.size)
    }

    @Test
    fun aFloodOfPicksQueuesOneAtATime() {
        repeat(1000) { door.postMessage("""{"type":"pick","node":"a"}""") }
        assertEquals(1, queue.size)
        runQueue()
        door.postMessage("""{"type":"pick","node":"b"}""")
        assertEquals(1, queue.size)
        runQueue()
        assertEquals(2, received.size)
    }

    @Test
    fun otherMessagesAreNotHeldBackByAPendingPick() {
        door.postMessage("""{"type":"pick","node":"a"}""")
        door.postMessage("""{"type":"loaded","nodes":1,"triangles":1}""")
        door.postMessage("""{"type":"contextLost"}""")
        assertEquals(3, queue.size)
    }
}
