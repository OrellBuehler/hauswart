package ch.orellbuehler.hauswart.feature.search

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SearchMatchTest {
    @Test
    fun foldsCaseAndAccents() {
        assertEquals("kuche elan straße", foldText("KÜCHE Élan Straße"))
        assertEquals("kuche", foldText("ku\u0308che"), "an accent written as a sign of its own")
    }

    @Test
    fun wordsAreLettersAndDigitsWhateverStandsBetweenThem() {
        assertEquals(listOf("winter", "reifen", "2026", "vorne"), wordsOf("Winter-Reifen \"2026\" (vorne)"))
        assertEquals(emptyList(), wordsOf("\"*()-:^"))
    }

    @Test
    fun wordsTypedWithoutUmlautsAreAlsoReadWithThem() {
        assertEquals(listOf("kueche", "kuche"), spellings("kueche"))
        assertEquals(listOf("kuche"), spellings("küche"))
        assertEquals(listOf("feuer"), spellings("feuer"))
        assertEquals(listOf("kuechenfeuer", "kuchenfeuer"), spellings("kuechenfeuer"))
    }

    @Test
    fun wordsAreLookedForInsideOthersFromThreeLettersOrFourCharactersWithADigitOn() {
        assertFalse(searchableInside("öl"))
        assertTrue(searchableInside("tür"))
        assertFalse(searchableInside("r12"))
        assertTrue(searchableInside("1234"))
    }

    /** The table of `match.test.ts`. */
    @Test
    fun typosAreCountedInsideOfACompoundToo() {
        listOf(
            Triple("reiffen", "winterreifen", 1),
            Triple("riefen", "winterreifen", 1),
            Triple("haftplicht", "privathaftpflicht", 1),
            Triple("geschirspuhler", "geschirrspuler", 2),
            Triple("wachmaschine", "waschmaschine", 1),
            Triple("boilr", "boiler", 1),
            Triple("golv", "golf", 1),
            Triple("golv", "golfschlager", null),
            Triple("boiler", "kuhlschrank", null),
            Triple("reifen", "reifen", 0),
            Triple("heizung", "luftung", null),
        ).forEach { (word, term, expected) ->
            assertEquals(expected, typos(word, term, allowedTypos(word)), "$word $term")
        }
    }

    @Test
    fun typosAreAllowedByLengthNeverInANumber() {
        assertEquals(listOf(0, 1, 1, 2, 0), listOf("tür", "golf", "heizkess", "heizkesse", "sn12345678").map(::allowedTypos))
    }

    @Test
    fun onlyTheClosestTermsAreKept() {
        val terms = listOf("geschirrspuler", "geschirrspulmittel", "winterreifen")
        assertEquals(setOf("geschirrspuler"), closestTerms("geschirspüler", terms))
        assertEquals(emptySet(), closestTerms("tür", listOf("tor")))
        assertEquals(setOf("kuche"), closestTerms("kuechne", listOf("kuche", "keller")))
    }

    @Test
    fun aTextThatMentionsASecretEndsAtItsFirstBlock() {
        assertEquals("Code beim Eingang\n", withoutSecrets("Code beim Eingang\n:::secret\n1234\n:::"))
        assertEquals("Achtung ::: hier", withoutSecrets("Achtung ::: hier"))
    }
}
