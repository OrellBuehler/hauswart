package ch.orellbuehler.hauswart.feature.outbox

/**
 * What a list shows for the things that wait, with the ones that were just sent kept on screen until the list itself has been read
 * again: an item leaves the outbox when the server took it, a moment before the reload that brings it into the list has landed, and
 * between the two a comment or a file would be neither waiting nor there. [show] gives the waiting items and the ones that left meanwhile
 * (made to look like "being sent" by [asSending]), [started] and [landed] bracket every reload of the list. Items the person threw away
 * ([discarded]) do not linger. Used from one thread (the store's).
 */
internal class Lingering<T>(
    private val idOf: (T) -> String,
    private val asSending: (T) -> T,
) {
    private var last: List<T> = emptyList()
    private val gone = LinkedHashMap<String, Pair<T, Int>>()
    private val thrownAway = HashSet<String>()
    private var loads = 0

    /** [waiting] is what the outbox holds now; the result is what to show. */
    fun show(waiting: List<T>): List<T> {
        val ids = waiting.map(idOf).toSet()
        last.filter { idOf(it) !in ids && idOf(it) !in thrownAway && idOf(it) !in gone }.forEach { gone[idOf(it)] = it to loads }
        gone.keys.retainAll { it !in ids }
        thrownAway.retainAll(ids)
        last = waiting
        return waiting + gone.values.map { asSending(it.first) }
    }

    /** The person threw [id] away: it is not a sent one. */
    fun discarded(id: String) {
        thrownAway += id
        gone.remove(id)
    }

    /** A reload of the list begins: returns its number for [landed]. The caller has [show]n what the outbox holds now just before. */
    fun started(): Int = ++loads

    /** The reload [number] has been read and shown: what left the outbox before it began is in the list now. */
    fun landed(number: Int) {
        gone.entries.removeAll { it.value.second < number }
    }

    /** What was sent is in the list by another way (the screen added the server's answer itself). */
    fun clear() {
        gone.clear()
    }
}
