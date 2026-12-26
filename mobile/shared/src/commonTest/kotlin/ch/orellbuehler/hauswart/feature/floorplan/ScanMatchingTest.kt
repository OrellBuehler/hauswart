package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.decodeAsset
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import kotlin.test.Test
import kotlin.test.assertEquals

class ScanMatchingTest {
    private fun room(
        id: String,
        name: String,
    ): Room = ApiHttp.JSON.decodeFromString(Room.serializer(), roomJson(id, name))

    private val rooms =
        listOf(room("k", "Küche"), room("wk", "Waschküche"), room("b1", "Bad oben"), room("b2", "WC"), room("s", "Schlafzimmer"))

    private fun asset(
        name: String,
        roomId: String? = null,
        kind: String = "device",
        archived: Boolean = false,
    ) = decodeAsset(assetJson(name, name, kind = kind, roomId = roomId, archived = archived))

    @Test
    fun aRoomIsFoundByWhatItIsCalled() {
        fun suggested(
            type: String?,
            onPlan: Set<String> = emptySet(),
            taken: Set<String> = emptySet(),
        ) = suggestRoom(type, rooms, onPlan, taken)?.id
        assertEquals("k", suggested(TYPE_KITCHEN))
        assertEquals("wk", suggested(TYPE_LAUNDRY))
        assertEquals("b1", suggested(TYPE_BATH))
        assertEquals("b2", suggested(TYPE_BATH, onPlan = setOf("b1")), "the one that is on no plan yet comes first")
        assertEquals("b2", suggested(TYPE_BATH, taken = setOf("b1")))
        assertEquals("s", suggested(TYPE_BEDROOM, onPlan = setOf("s")), "a room scanned again")
        assertEquals(null, suggested(TYPE_BEDROOM, taken = setOf("s")))
        assertEquals(null, suggested(TYPE_LIVING))
        assertEquals(null, suggested(null))
    }

    @Test
    fun aKitchenIsNotTheLaundryRoom() {
        assertEquals("k", suggestRoom(TYPE_KITCHEN, rooms.reversed(), emptySet(), emptySet())?.id)
    }

    @Test
    fun aDeviceIsFoundByItsNameInTheRoomOrInNone() {
        val household =
            listOf(
                asset("Kühl-Gefrier-Kombi", roomId = "k"),
                asset("Kühlschrank Keller", roomId = "wk"),
                asset("Backofen"),
                asset("Schwedenofen", roomId = "k"),
                asset("Alter Geschirrspüler", roomId = "k", archived = true),
                asset("WC-Spülung", roomId = "b1"),
                asset("Herd", roomId = "k"),
                asset("TV-Möbel", roomId = "s"),
            )

        fun found(
            roomId: String?,
            vararg kinds: String,
            taken: Set<String> = emptySet(),
        ) = matchDevices(kinds.toList(), household, roomId, taken).map { it?.name }
        assertEquals(
            listOf("Kühl-Gefrier-Kombi", "Backofen", "Herd", null, null),
            found("k", "refrigerator", "oven", "stove", "dishwasher", "refrigerator"),
        )
        assertEquals(listOf("Schwedenofen"), found("k", "fireplace"))
        assertEquals(listOf<String?>(null), found("k", "refrigerator", taken = setOf("Kühl-Gefrier-Kombi")))
        assertEquals(listOf<String?>(null), found(null, "refrigerator"), "a device of another room is not taken away from it")
        assertEquals(listOf<String?>("WC-Spülung"), found("b1", "toilet"))
        assertEquals(listOf<String?>(null), found("k", "table"))
    }

    @Test
    fun aDishwasherAndAHairDryerDoNoLaundry() {
        fun found(vararg names: String) =
            matchDevices(listOf("washer_dryer", "dishwasher"), names.map { asset(it, roomId = "k") }, "k", emptySet()).map { it?.name }
        assertEquals(listOf("Washing machine", "Dishwasher"), found("Dishwasher", "Washing machine"))
        assertEquals(listOf(null, "Abwaschmaschine"), found("Abwaschmaschine"))
        assertEquals(listOf<String?>(null, null), found("Haartrockner", "Hair dryer"))
        assertEquals(listOf("Tumbler", null), found("Tumbler"))
    }
}
