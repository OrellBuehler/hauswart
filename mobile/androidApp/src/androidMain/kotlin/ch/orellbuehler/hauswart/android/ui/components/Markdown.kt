package ch.orellbuehler.hauswart.android.ui.components

import android.widget.Toast
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.android.ui.LocalApp
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.docs.rememberDocLinkHandler
import ch.orellbuehler.hauswart.android.ui.nav.LocalNav
import ch.orellbuehler.hauswart.android.ui.sections.viewFile
import ch.orellbuehler.hauswart.feature.markdown.MarkdownLinkStore
import ch.orellbuehler.hauswart.feature.markdown.markdownForDisplay
import ch.orellbuehler.hauswart.i18n.tr
import com.mikepenz.markdown.compose.MarkdownElement
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.markdownAnnotator
import com.mikepenz.markdown.model.markdownAnnotatorConfig
import com.mikepenz.markdown.model.markdownDimens
import com.mikepenz.markdown.model.markdownPadding
import com.mikepenz.markdown.model.rememberMarkdownState
import org.intellij.markdown.MarkdownTokenTypes

/**
 * A free-text field of the household (a note, a description, a comment) shown as Markdown: lists, quotes, tables, code, links, bold
 * and italic. What reads as raw HTML or an image is text or a link ([markdownForDisplay]), so nothing is loaded from outside. A tap on
 * a link opens the page or device in the app, the attachment in the system viewer, or the address in the browser, mail or phone app.
 * The text keeps [style] and [color] (the colour of the surrounding content by default); headings are bold lines of the same size.
 */
@Composable
fun MarkdownText(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = LocalTextStyle.current,
    color: Color = Color.Unspecified,
) {
    val context = LocalContext.current
    val app = LocalApp.current
    val links = remember(app) { MarkdownLinkStore(app) }
    DisposableEffect(links) { onDispose { links.close() } }
    val linkState = links.collect()
    val cannotOpen = remember(context) { { Toast.makeText(context, tr("m_cannot_open"), Toast.LENGTH_SHORT).show() } }
    val onLink = rememberDocLinkHandler(LocalNav.current, links::linkTarget, links::openAttachment, cannotOpen)
    val uriHandler =
        remember(onLink) {
            object : UriHandler {
                override fun openUri(uri: String) {
                    onLink(uri)
                }
            }
        }

    LaunchedEffect(linkState.opened) {
        val opened = linkState.opened ?: return@LaunchedEffect
        links.clearOpened()
        if (!context.viewFile(opened.file)) cannotOpen()
    }
    LaunchedEffect(linkState.error) {
        val error = linkState.error ?: return@LaunchedEffect
        Toast.makeText(context, error.message, Toast.LENGTH_SHORT).show()
        links.dismissError()
    }

    val source = remember(text) { markdownForDisplay(text) }
    val state = rememberMarkdownState(source, retainState = true, immediate = true)
    val scheme = MaterialTheme.colorScheme
    val textColor = color.takeOrElse { LocalContentColor.current }
    val base = style.copy(color = Color.Unspecified)
    val bold = base.copy(fontWeight = FontWeight.Bold)
    val monospace = base.copy(fontFamily = FontFamily.Monospace)

    CompositionLocalProvider(LocalUriHandler provides uriHandler) {
        Markdown(
            markdownState = state,
            colors =
                markdownColor(
                    text = textColor,
                    codeBackground = textColor.copy(alpha = 0.08f),
                    dividerColor = scheme.outlineVariant,
                    tableBackground = textColor.copy(alpha = 0.04f),
                ),
            typography =
                markdownTypography(
                    h1 = bold,
                    h2 = bold,
                    h3 = bold,
                    h4 = bold,
                    h5 = bold,
                    h6 = bold,
                    text = base,
                    code = monospace,
                    inlineCode = monospace.copy(fontSize = TextUnit.Unspecified),
                    quote = base.copy(fontStyle = FontStyle.Italic),
                    paragraph = base,
                    ordered = base,
                    bullet = base,
                    list = base,
                    textLink = TextLinkStyles(SpanStyle(color = scheme.primary, textDecoration = TextDecoration.Underline)),
                    table = base,
                    alertTitle = bold,
                ),
            modifier = modifier.fillMaxWidth(),
            padding =
                markdownPadding(
                    block = 6.dp,
                    list = 2.dp,
                    listItemTop = 2.dp,
                    listItemBottom = 2.dp,
                    blockQuote = PaddingValues(horizontal = 8.dp),
                ),
            dimens = markdownDimens(tableCellWidth = 120.dp, tableCellPadding = 8.dp),
            annotator = markdownAnnotator(config = markdownAnnotatorConfig(eolAsNewLine = true)),
            success = { success, components, columnModifier ->
                Column(columnModifier) {
                    success.node.children
                        .filter { it.type != MarkdownTokenTypes.EOL }
                        .forEachIndexed { index, node ->
                            MarkdownElement(node, components, success.content, includeSpacer = index > 0)
                        }
                }
            },
        )
    }
}
