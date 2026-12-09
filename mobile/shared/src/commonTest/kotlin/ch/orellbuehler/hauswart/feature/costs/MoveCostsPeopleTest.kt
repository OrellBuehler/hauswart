package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Moving entries into a group book: the server's two refusals are told apart from a closed book. */
class MoveCostsPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private suspend fun refused(details: String): MoveCostsState {
        server.costsPeopleHousehold()
        val store = MoveCostsStore(app, MovePick(listOf("c1", "c2"), listOf("b1"), 0))
        store.await { !it.loading }
        store.chooseBook("g1")
        server.onError(
            "POST",
            "/api/v1/costs/move-to-book",
            HttpStatusCode.BadRequest,
            "invalid_request",
            details = details,
        )
        store.move()
        val state = store.await { !it.moving && it.bookError != null }
        store.close()
        return state
    }

    @Test
    fun entriesThatNameSomebodyTheGroupBookLacksSayHowManyAndWhere() =
        runTest {
            val state = refused("""{"body":{"formErrors":[],"fieldErrors":{"bookId":["x"]}},"code":"book_people","entryCount":2}""")
            assertEquals(tr("costs_move_book_people", "count" to 2, "book" to "Reise"), state.bookError)
            assertNull(state.doneText)
            assertNull(state.error)
        }

    @Test
    fun entriesSplitByOwnershipCannotGoIntoAGroupBook() =
        runTest {
            val state = refused("""{"body":{"formErrors":[],"fieldErrors":{"bookId":["x"]}},"code":"book_split","entryCount":1}""")
            assertEquals(tr("costs_move_book_split", "count" to 1, "book" to "Reise"), state.bookError)
        }

    @Test
    fun aRefusalWithoutAKnownCodeIsAClosedBook() =
        runTest {
            val state = refused("""{"body":{"formErrors":[],"fieldErrors":{"bookId":["x"]}},"code":"something_new"}""")
            assertEquals(tr("costs_move_book_closed"), state.bookError)
        }
}
