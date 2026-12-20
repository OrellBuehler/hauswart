package ch.orellbuehler.hauswart.android.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.nav.open
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_OUTBOX
import ch.orellbuehler.hauswart.i18n.tr

/** "Offline. Stand: ..." above what is the last answer the device kept; nothing while [text] is null. The caller pads it. */
@Composable
fun OfflineNote(
    text: String?,
    modifier: Modifier = Modifier,
) {
    if (text == null) return
    Text(
        text,
        modifier,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** What a form says once its entry was kept on the device instead of sent: the [text], [extra] buttons and one to close. */
@Composable
fun QueuedNotice(
    text: String,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    extra: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier.padding(ScreenPadding),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Icons.Outlined.CloudOff, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
        extra?.invoke()
        PrimaryButton(text = tr("common_close"), onClick = onClose)
    }
}

/**
 * What a thing says about the changes of it that wait in the outbox: "Wartet auf den Versand", or that one was refused (with its
 * reason), which opens the screen "Noch nicht gesendet" where it can be sent again or discarded. Nothing while both are null.
 */
@Composable
fun PendingHints(
    waitingText: String?,
    refusedText: String?,
    nav: NavController,
    modifier: Modifier = Modifier,
) {
    waitingText?.let { Text(it, modifier, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    refusedText?.let {
        Text(
            it,
            modifier.clickable { nav.open(AppLink(LINK_OUTBOX, null)) },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
        )
    }
}

/**
 * What a section of a detail screen says when its list could not be read, with a retry: "Ohne Verbindung nicht verfügbar" in muted text
 * when there is no connection and nothing kept on the device, the error otherwise. It never takes the screen down.
 */
@Composable
fun SectionLoadFailure(
    error: UiError,
    onRetry: () -> Unit,
) {
    if (error.isNetwork) {
        Text(error.message, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    } else {
        InlineError(error.message)
    }
    TextButton(onClick = onRetry) { Text(tr("common_retry")) }
}
