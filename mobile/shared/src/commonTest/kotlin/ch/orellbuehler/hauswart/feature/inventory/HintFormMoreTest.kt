package ch.orellbuehler.hauswart.feature.inventory

import kotlin.test.Test
import kotlin.test.assertEquals

class HintFormMoreTest {
    @Test
    fun aNewHintHoldsNothingInTheSection() {
        assertEquals(0, HintForm(kind = "warning", title = "Nicht hochdrücken", body = "Der Filter reisst.").moreFilled())
    }

    @Test
    fun thePinAndTheGuestSwitchCountWhenTheyAreOn() {
        assertEquals(1, HintForm(pinned = true).moreFilled())
        assertEquals(1, HintForm(guestVisible = true).moreFilled())
        assertEquals(2, HintForm(pinned = true, guestVisible = true).moreFilled())
    }
}
