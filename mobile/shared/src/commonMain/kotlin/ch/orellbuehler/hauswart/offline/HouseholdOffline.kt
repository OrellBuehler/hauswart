package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.generated.Household
import ch.orellbuehler.hauswart.api.generated.UsersDirectoryResponse

/**
 * What `HouseholdContext` keeps for reading without a connection: the household (time zone, currency, features) and the people.
 * Both are read by nearly every screen, so they are the first source of the copy.
 */
internal object HouseholdKeys : KeyGroup() {
    val HOUSEHOLD = key("household", Household.serializer())
    val USERS = key("users.directory", UsersDirectoryResponse.serializer())
}

/**
 * The household and its people. The replica asks the server itself and not through `HouseholdContext.refresh()`, which falls back to
 * the device's copy when the connection drops (the source would then be stamped current with an old answer) and holds the context's
 * lock while it loads (every store's `get()` would wait for the replica's paced requests). The answers are kept and then installed.
 */
internal val HOUSEHOLD_SOURCE =
    ReplicaSource("household", setOf("household"), keysOf(HouseholdKeys.HOUSEHOLD, HouseholdKeys.USERS)) {
        val household = app.api.household.householdGet()
        val directory = app.api.users.usersDirectory()
        keep(HouseholdKeys.HOUSEHOLD, household)
        keep(HouseholdKeys.USERS, directory)
        checkpoint()
        app.household.install(household, directory)
    }
