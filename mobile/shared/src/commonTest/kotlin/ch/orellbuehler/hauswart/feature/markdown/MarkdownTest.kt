package ch.orellbuehler.hauswart.feature.markdown

import ch.orellbuehler.hauswart.feature.applink.LINK_DOC
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_ANCHOR
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_APP
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_ATTACHMENT
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_EXTERNAL
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_UNSUPPORTED
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource

class MarkdownTest {
    private fun check(
        expected: String,
        source: String,
    ) = assertEquals(expected, markdownForDisplay(source), source)

    @Test
    fun plainTextAndTheUsualMarkupStayAsTheyAre() {
        check("", "")
        check("", "  \n \n")
        check("Hello **world**", "Hello **world**")
        check("- a\n- b\n\n1. c\n2. d", "- a\n- b\n\n1. c\n2. d")
        check("> quote\n> more", "> quote\n> more")
        check("| a | b |\n|---|---|\n| 1 | 2 |", "| a | b |\n|---|---|\n| 1 | 2 |")
        check("~~gone~~ and `code`", "~~gone~~ and `code`")
        check("a < b and 3 <4", "a < b and 3 <4")
        check("[a link](https://example.org/x_y)", "[a link](https://example.org/x_y)")
        check("Bare https://example.org/a?b=c and mail me@example.org", "Bare https://example.org/a?b=c and mail me@example.org")
    }

    @Test
    fun aTextWithManyEmphasisCharactersShowsThemAsTyped() {
        check("\\*a ".repeat(2000) + "a\\* ".repeat(1999) + "a\\*", "*a ".repeat(2000) + "a* ".repeat(1999) + "a*")
        val flood = "*a ".repeat(MARKDOWN_MAX_EMPHASIS + 1)
        check("${"\\*a ".repeat(MARKDOWN_MAX_EMPHASIS + 1)}\n\n* \\*f\\* \\_c\\_ \\~d\\~", "$flood\n\n* *f* _c_ ~d~")
    }

    @Test
    fun aNormalNoteWithEmphasisIsUntouched() {
        val note = "**Note**: _check_ the ~~old~~ filter\n\n* one\n* two\n\n" + "*x* ".repeat(50)
        check(note.trimEnd(), note)
    }

    @Test
    fun codeIsNotEscapedInATextWithManyEmphasisCharacters() {
        val flood = "*a ".repeat(MARKDOWN_MAX_EMPHASIS + 1)
        val escaped = "\\*a ".repeat(MARKDOWN_MAX_EMPHASIS + 1)
        check("$escaped\n`*x*`\n```\n*y* _z_\n```\n\n    *w*", "$flood\n`*x*`\n```\n*y* _z_\n```\n\n    *w*")
        check("$escaped\n> ```\n> *y*\n> ```", "$flood\n> ```\n> *y*\n> ```")
    }

    @Test
    fun aFenceInsideAQuoteKeepsItsContentAsTyped() {
        check("> ```\n> <div>x</div>\n> ```", "> ```\n> <div>x</div>\n> ```")
        check(">> ```\n>> <b>y</b>\n>> ```\n\\<i>after", ">> ```\n>> <b>y</b>\n>> ```\n<i>after")
        check("> ```\n> <b>y</b>\n\\<i>left the quote", "> ```\n> <b>y</b>\n<i>left the quote")
    }

    @Test
    fun lineEndingsAreNormalisedAndLeadingBlankLinesDropped() {
        check("one\ntwo\nthree", "\n\none\r\ntwo\rthree\n\n")
    }

    @Test
    fun rawHtmlIsShownAsTextNotAsMarkup() {
        check("Filter \\<G4> sizes", "Filter <G4> sizes")
        check("\\<b>bold\\</b>", "<b>bold</b>")
        check("\\<script>alert(1)\\</script>", "<script>alert(1)</script>")
        check("\\<!-- hidden -->", "<!-- hidden -->")
        check("\\<?php echo 1 ?>", "<?php echo 1 ?>")
        check("\\<img src=\"x\" onerror=\"y\">", "<img src=\"x\" onerror=\"y\">")
        check("\\<div>\nx\n\\</div>", "<div>\nx\n</div>")
        check(
            "[x](https://example.org) \\<a href=\"https://example.org\">y\\</a>",
            "[x](https://example.org) <a href=\"https://example.org\">y</a>",
        )
    }

    @Test
    fun anAlreadyEscapedAngleBracketIsNotEscapedTwice() {
        check("\\<b>not html", "\\<b>not html")
        check("\\\\\\<b>", "\\\\<b>")
    }

    @Test
    fun autolinksStayLinks() {
        check("See <https://example.org/a_b> and <me@example.org>.", "See <https://example.org/a_b> and <me@example.org>.")
        check("<mailto:me@example.org>", "<mailto:me@example.org>")
        check("\\<notascheme>", "<notascheme>")
    }

    @Test
    fun codeIsLeftAlone() {
        check("`<b>` and \\<i>", "`<b>` and <i>")
        check("``a <b> ` c``", "``a <b> ` c``")
        check("```\n<div>\n![x](y)\n```\n\\<p>", "```\n<div>\n![x](y)\n```\n<p>")
        check("~~~html\n<div>\n~~~", "~~~html\n<div>\n~~~")
        check("````\n```\n<div>\n````", "````\n```\n<div>\n````")
        check("text\n\n    <div>indented code</div>\n    <b>", "text\n\n    <div>indented code</div>\n    <b>")
    }

    @Test
    fun anUnclosedBacktickRunIsJustText() {
        check("a ` \\<b>", "a ` <b>")
    }

    @Test
    fun aParagraphLineIndentedByFourIsNotCode() {
        check("text\n    \\<b>more", "text\n    <b>more")
    }

    @Test
    fun imagesBecomeLinks() {
        check("[a dog](https://example.org/dog.png)", "![a dog](https://example.org/dog.png)")
        check("before [a dog](https://example.org/dog.png) after", "before ![a dog](https://example.org/dog.png) after")
        check("[https://example.org/dog.png](https://example.org/dog.png)", "![](https://example.org/dog.png)")
        check("[https://example.org/a\\_b\\*.png](https://example.org/a_b*.png)", "![](https://example.org/a_b*.png)")
        check("[https://example.org/x.png](https://example.org/x.png \"Title\")", "![](https://example.org/x.png \"Title\")")
        check("[alt][ref]\n\n[ref]: https://example.org/x.png", "![alt][ref]\n\n[ref]: https://example.org/x.png")
        check("[nested [brackets]](https://example.org/x.png)", "![nested [brackets]](https://example.org/x.png)")
        check("Wow! Look", "Wow! Look")
        check("Wow![note]", "Wow![note]")
        check("[a link](https://example.org)", "[a link](https://example.org)")
    }

    @Test
    fun aHostileLineIsHandledQuickly() {
        val started = TimeSource.Monotonic.markNow()
        listOf("![", "![](", "[[", "<a:", "`a", "> ", "- ").forEach { markdownForDisplay(it.repeat(20_000)) }
        assertTrue(started.elapsedNow() < 5.seconds)
    }

    @Test
    fun wikiLinksPointAtDocumentationPages() {
        check("See [boiler](/docs/boiler).", "See [[boiler]].")
        check("[Boiler manual](/docs/boiler)", "[[boiler|Boiler manual]]")
        check("[Küche & Bad](/docs/kueche-bad)", "[[Küche & Bad]]")
        check("[Hot Water!](/docs/hot-water)", "[[Hot Water!]]")
        check("[[]] [[ ]]", "[[]] [[ ]]")
        check("`[[boiler]]`", "`[[boiler]]`")
        check("\\[[boiler]]", "\\[[boiler]]")
    }

    @Test
    fun slugsFollowTheServer() {
        assertEquals("kueche-bad", slugOf("Küche & Bad"))
        assertEquals("cafe-creme", slugOf("Café Crème"))
        assertEquals("strasse-7", slugOf("Strasse 7"))
        assertEquals("item", slugOf("!!!"))
        assertEquals("a-b", slugOf("  a -- b  "))
        assertEquals(58, slugOf("x".repeat(100)).length)
    }

    @Test
    fun deepNestingLosesItsFirstMarker() {
        val shallow = ">".repeat(MARKDOWN_MAX_NESTING) + " ok"
        check(shallow, shallow)
        val deep = ">".repeat(MARKDOWN_MAX_NESTING + 1) + " deep"
        check("\\" + deep, deep)
        val list = "  ".repeat(MARKDOWN_MAX_NESTING * 2 + 2) + "- item"
        check("- start\n" + list.replace("- item", "\\- item"), "- start\n" + list)
        val ordered = "> ".repeat(MARKDOWN_MAX_NESTING) + "1. item"
        check("\\> " + "> ".repeat(MARKDOWN_MAX_NESTING - 1) + "1. item", ordered)
        check("12. not nested", "12. not nested")
    }

    @Test
    fun linksAreSortedLikeInDocumentationPages() {
        val server = "https://home.example.org"

        class Case(
            val url: String,
            val kind: String,
            val appKind: String? = null,
            val appId: String? = null,
            val value: String? = null,
        )
        listOf(
            Case("/docs/boiler", DOC_LINK_APP, LINK_DOC, "boiler"),
            Case("/tasks/t1", DOC_LINK_APP, LINK_TASK, "t1"),
            Case("$server/tasks/t1", DOC_LINK_APP, LINK_TASK, "t1"),
            Case("/api/v1/attachments/abc_12/content", DOC_LINK_ATTACHMENT, value = "abc_12"),
            Case("$server/api/v1/attachments/xyz/content", DOC_LINK_ATTACHMENT, value = "xyz"),
            Case("https://example.org/manual.pdf", DOC_LINK_EXTERNAL, value = "https://example.org/manual.pdf"),
            Case("http://example.org", DOC_LINK_EXTERNAL),
            Case("mailto:help@example.org", DOC_LINK_EXTERNAL),
            Case("tel:+41000000000", DOC_LINK_EXTERNAL),
            Case("  https://example.org/padded  ", DOC_LINK_EXTERNAL, value = "https://example.org/padded"),
            Case("www.example.org", DOC_LINK_EXTERNAL, value = "https://www.example.org"),
            Case("WWW.example.org/a", DOC_LINK_EXTERNAL, value = "https://WWW.example.org/a"),
            Case("#section", DOC_LINK_ANCHOR),
            Case("//evil.example/docs/boiler", DOC_LINK_UNSUPPORTED),
            Case("javascript:alert(1)", DOC_LINK_UNSUPPORTED),
            Case("file:///etc/passwd", DOC_LINK_UNSUPPORTED),
            Case("data:text/html,x", DOC_LINK_UNSUPPORTED),
            Case("/api/v1/tasks", DOC_LINK_UNSUPPORTED),
            Case("/settings/tokens/x", DOC_LINK_UNSUPPORTED),
            Case("", DOC_LINK_UNSUPPORTED),
        ).forEach { c ->
            val target = classifyMarkdownLink(c.url, server)
            assertEquals(c.kind, target.kind, c.url)
            if (c.value != null) assertEquals(c.value, target.value, c.url)
            if (c.appKind != null) {
                assertEquals(c.appKind, target.link?.kind, c.url)
                assertEquals(c.appId, target.link?.id, c.url)
            }
        }
    }
}
