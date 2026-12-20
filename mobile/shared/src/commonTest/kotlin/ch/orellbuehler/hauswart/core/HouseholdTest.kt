package ch.orellbuehler.hauswart.core

import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.testing.TestApp
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

class HouseholdTest {
    private val server = TestApp().also { it.signIn() }

    @AfterTest
    fun tearDown() = server.close()

    @Test
    fun membersCarryTheirShareOfSharedCosts() =
        runTest {
            server.household()
            val member =
                server.app.household
                    .get()
                    .members
                    .single()
            assertEquals("Anna", member.name)
            assertEquals(10000L, member.ownershipBps)
        }

    @Test
    fun anErrorCarriesTheDetailsOfTheResponse() =
        runTest {
            server.onError(
                "GET",
                "/api/v1/household",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"code":"lower_than_previous","reading":{"value":50000}}""",
            )
            val failure =
                assertFailsWith<ApiException> {
                    server.app.api.household
                        .householdGet()
                }
            val error = uiErrorOf(failure)
            assertEquals("lower_than_previous", error.detailCode)
            assertEquals("lower_than_previous", (error.details as JsonObject)["code"]!!.jsonPrimitive.content)
        }

    @Test
    fun anErrorWithoutAResponseHasNoDetails() {
        assertNull(uiErrorOf(IllegalStateException("boom")).details)
        assertTrue(uiErrorOf(IllegalStateException("boom")).fields.isEmpty())
    }

    @Test
    fun theHouseholdOfTheLastVisitServesWithoutTheServer() =
        runTest {
            server.household("Example Home")
            val online = server.app.household.get()
            server.app.household.clear()

            server.offline = true
            val offline = server.app.household.get()
            assertEquals(online, offline)
            assertEquals(
                "Anna",
                server.app.household.members
                    .single()
                    .name,
            )

            // the device's answer does not stay for good: the next call asks the server again
            server.offline = false
            server.household("Renamed Home")
            server.app.household.refresh()
            assertEquals(
                "Renamed Home",
                server.app.household.info.value
                    ?.name,
            )
        }

    @Test
    fun theFeaturesAreAnsweredFromTheDeviceWithoutWaitingWhenTheServerIsKnownToBeUnreachable() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            server.app.household.get()
            server.app.household
                .clear()
            // a server that takes seconds to answer, and a connection that is known to be down
            server.latencyMillis = 5_000
            server.app.connection.lost()
            val before = server.requestsTo("GET", "/api/v1/household").size
            withContext(Dispatchers.Default) {
                withTimeout(2.seconds) {
                    assertTrue(server.app.household.supports("idempotency"))
                    assertFalse(server.app.household.supports("something-newer"))
                }
            }
            assertEquals(before, server.requestsTo("GET", "/api/v1/household").size)
        }

    @Test
    fun aHouseholdKnownFromTheDeviceAnswersWithoutAskingAgainInTheForeground() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            server.app.household.get()
            server.app.household
                .clear()
            server.offline = true
            // read from the device (the server cannot be reached), then answered from memory
            assertTrue(server.app.household.supports("sync"))
            assertTrue(server.app.household.supports("sync"))
        }

    @Test
    fun theCurrencyChoicesStartWithTheHouseholdsAndTheEntrysOwn() =
        runTest {
            // an older server does not name the currencies: the list the app was built with stands in
            server.household()
            server.app.household.get()
            val choices = server.app.household.currencyChoices("KWD")
            assertEquals(listOf("CHF", "KWD"), choices.take(2))
            assertEquals(choices.distinct(), choices)
            assertTrue("EUR" in choices)

            server.on(
                "GET",
                "/api/v1/household",
                """{"name":"Example Home","timezone":"Europe/Zurich","currency":"EUR","currencies":["CHF","EUR","SEK"],"handoverDate":null,
                    "settings":{"dueSoonDays":7,"digestTime":"07:00","defectDeadlineMonths":24},"updatedAt":"2026-01-01T00:00:00.000Z"}""",
            )
            server.app.household.refresh()
            assertEquals(listOf("EUR", "CHF", "SEK"), server.app.household.currencyChoices())
        }

    @Test
    fun withNothingKeptTheFailureIsTheCallersToShow() =
        runTest {
            server.offline = true
            assertFailsWith<ApiException> { server.app.household.get() }
            assertNull(server.app.household.info.value)
        }
}
