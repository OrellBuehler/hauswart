package ch.orellbuehler.hauswart.feature.garage

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ModelBridgeTest {
    private fun obj(message: String): JsonObject = Json.parseToJsonElement(message).jsonObject

    @Test
    fun theAppsMessagesHaveTheShapesThePageExpects() {
        val load = obj(modelLoadMessage("ab12"))
        assertEquals("load", load["type"]?.jsonPrimitive?.content)
        assertEquals("/model.glb?v=ab12", load["url"]?.jsonPrimitive?.content)

        val parts = obj(modelPartsMessage(mapOf("wheels" to listOf("w1", "w2"), "body" to listOf("b"))))
        assertEquals("setParts", parts["type"]?.jsonPrimitive?.content)
        val map = parts["parts"]!!.jsonObject
        assertEquals(MODEL_PARTS.toSet(), map.keys)
        assertEquals(listOf("w1", "w2"), map["wheels"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(0, map["engine"]!!.jsonArray.size)

        assertEquals("wheels", obj(modelActiveMessage("wheels"))["part"]?.jsonPrimitive?.content)
        assertEquals(JsonNull, obj(modelActiveMessage(null))["part"])
        assertEquals(JsonNull, obj(modelActiveMessage("roof"))["part"])

        val theme = obj(modelThemeMessage(null, "#112233"))
        assertEquals(JsonNull, theme["background"])
        assertEquals("#112233", theme["accent"]?.jsonPrimitive?.content)
        assertEquals(MODEL_DEFAULT_ACCENT, obj(modelThemeMessage("red", "url(x)"))["accent"]?.jsonPrimitive?.content)

        assertEquals("true", obj(modelReducedMotionMessage(true))["reduced"]?.jsonPrimitive?.content)
        assertEquals("free", obj(modelTouchModeMessage(true))["mode"]?.jsonPrimitive?.content)
        assertEquals("scroll", obj(modelTouchModeMessage(false))["mode"]?.jsonPrimitive?.content)
    }

    @Test
    fun theLoadAddressTakesOnlyTheHexOfTheSha() {
        assertEquals("/model.glb?v=ab", obj(modelLoadMessage("a\"b/../"))["url"]?.jsonPrimitive?.content)
    }

    @Test
    fun aNodeNameCannotBreakOutOfTheScript() {
        val hostile = "\"); alert(1); (\"   </script>"
        val script = modelScript(modelPartsMessage(mapOf("wheels" to listOf(hostile))))
        assertTrue(script.startsWith("window.hauswartReceive(\""))
        assertTrue(script.endsWith("\");"))
        // the whole message is one string literal: unescaped quotes would end it early
        val literal = script.removePrefix("window.hauswartReceive(").removeSuffix(");")
        val decoded = Json.parseToJsonElement(literal).jsonPrimitive.content
        assertEquals(
            hostile,
            obj(decoded)["parts"]!!
                .jsonObject["wheels"]!!
                .jsonArray[0]
                .jsonPrimitive.content,
        )
    }

    @Test
    fun colorsAreSixHexDigits() {
        assertEquals("#107f6d", modelColor(16, 127, 109))
        assertEquals("#000000", modelColor(-5, 0, 0))
        assertEquals("#ff0000", modelColor(300, 0, 0))
    }

    @Test
    fun thePagesMessagesAreDecodedStrictly() {
        assertEquals(PageMessage(MODEL_PAGE_READY), decodePageMessage("""{"type":"ready"}"""))
        assertEquals(PageMessage(MODEL_PAGE_CONTEXT_LOST), decodePageMessage("""{"type":"contextLost"}"""))
        assertEquals(
            PageMessage(MODEL_PAGE_LOADED, nodes = 12, triangles = 3400),
            decodePageMessage("""{"type":"loaded","nodes":12,"triangles":3400}"""),
        )
        assertEquals(PageMessage(MODEL_PAGE_PICK, node = "Wheel_FL"), decodePageMessage("""{"type":"pick","node":"Wheel_FL"}"""))
        assertEquals(PageMessage(MODEL_PAGE_PICK), decodePageMessage("""{"type":"pick","node":null}"""))
        assertEquals(PageMessage(MODEL_PAGE_ERROR, code = "no_webgl"), decodePageMessage("""{"type":"error","code":"no_webgl"}"""))
        assertEquals(PageMessage(MODEL_PAGE_ERROR, code = "parse_failed"), decodePageMessage("""{"type":"error","code":"something new"}"""))
    }

    @Test
    fun whatIsNotAMessageIsIgnored() {
        listOf(
            "",
            "not json",
            "[]",
            "\"ready\"",
            """{"type":"reboot"}""",
            """{"type":5}""",
            """{"kind":"ready"}""",
            """{"type":"loaded","nodes":"12","triangles":3}""",
            """{"type":"loaded","nodes":-1,"triangles":3}""",
            """{"type":"loaded","nodes":1}""",
            """{"type":"pick"}""",
            """{"type":"pick","node":7}""",
            """{"type":"error","code":null}""",
            """{"type":"error"}""",
        ).forEach { assertNull(decodePageMessage(it), it) }
    }

    @Test
    fun longStringsAreRefused() {
        assertNull(decodePageMessage("""{"type":"pick","node":"${"x".repeat(MODEL_MAX_NODE_NAME + 1)}"}"""))
        assertEquals(
            MODEL_MAX_NODE_NAME,
            decodePageMessage("""{"type":"pick","node":"${"x".repeat(MODEL_MAX_NODE_NAME)}"}""")?.node?.length,
        )
        assertNull(decodePageMessage("""{"type":"ready","padding":"${"x".repeat(MODEL_MAX_PAGE_MESSAGE)}"}"""))
    }

    @Test
    fun aPickedNodeFindsItsPartAndItsMenuRow() {
        val parts = mapOf("wheels" to listOf("w"), "body" to listOf("b"))
        assertEquals("wheels", modelPartOfNode(parts, "w"))
        assertNull(modelPartOfNode(parts, "x"))
        assertEquals("tires", menuPartOfModelPart("wheels"))
        assertEquals("service", menuPartOfModelPart("engine"))
        assertEquals("energy", menuPartOfModelPart("energy"))
        assertEquals("papers", menuPartOfModelPart("body"))
        assertEquals("accessories", menuPartOfModelPart("accessories"))
        assertNull(menuPartOfModelPart("roof"))
    }
}
