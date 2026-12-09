package ch.orellbuehler.hauswart.android.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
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
