package ch.orellbuehler.hauswart.android.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.i18n.tr

/** A full-width button; while [pending] it is disabled, shows a spinner and [pendingText] instead of [text]. */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    pending: Boolean = false,
    pendingText: String? = null,
    enabled: Boolean = true,
) {
    Button(
        onClick = onClick,
        enabled = enabled && !pending,
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (pending) ButtonSpinner()
            Text(if (pending) pendingText ?: text else text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The progress inside a filled button: as high as its text, in the colour of its text (pass [color] for other buttons). */
@Composable
fun ButtonSpinner(
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onPrimary,
) {
    CircularProgressIndicator(modifier.size(18.dp), strokeWidth = 2.dp, color = color)
}

/** The progress that takes the place of an icon button in a bar or a row: as big as the button it replaces. */
@Composable
fun IconSpinner(modifier: Modifier = Modifier) {
    Box(modifier.size(48.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
    }
}

/** The delete entry of an overflow menu: red text and a red bin, the same in every menu. */
@Composable
fun DeleteMenuItem(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    DropdownMenuItem(
        text = { Text(tr("common_delete"), color = MaterialTheme.colorScheme.error) },
        modifier = modifier,
        leadingIcon = { Icon(Icons.Outlined.Delete, contentDescription = null, tint = MaterialTheme.colorScheme.error) },
        enabled = enabled,
        onClick = onClick,
    )
}

/** The bottom bar of a form screen: one save button. */
@Composable
fun SaveBar(
    onSave: () -> Unit,
    pending: Boolean,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    Surface(modifier = modifier, color = MaterialTheme.colorScheme.surfaceContainer) {
        PrimaryButton(
            text = tr("common_save"),
            pendingText = tr("common_saving"),
            onClick = onSave,
            pending = pending,
            enabled = enabled,
            modifier = Modifier.padding(horizontal = ScreenPadding, vertical = 12.dp),
        )
    }
}

@Composable
fun ConfirmDialog(
    title: String,
    text: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    destructive: Boolean = false,
    cancelLabel: String = tr("common_cancel"),
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = modifier,
        title = { Text(title) },
        text = if (text.isEmpty()) null else ({ Text(text) }),
        confirmButton = {
            TextButton(
                onClick = onConfirm,
                colors =
                    if (destructive) {
                        ButtonDefaults.textButtonColors(
                            contentColor = MaterialTheme.colorScheme.error,
                        )
                    } else {
                        ButtonDefaults.textButtonColors()
                    },
            ) { Text(confirmLabel, maxLines = 1) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(cancelLabel, maxLines = 1) } },
    )
}
