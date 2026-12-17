package ch.orellbuehler.hauswart.android.ui.components

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import ch.orellbuehler.hauswart.i18n.tr

/**
 * What the back arrow of a form does: [onLeave], or a question first while the form is [dirty] (differs from what it
 * started with). The back gesture asks too.
 */
@Composable
fun rememberFormLeave(
    dirty: Boolean,
    onLeave: () -> Unit,
): () -> Unit {
    var asking by rememberSaveable { mutableStateOf(false) }
    BackHandler(enabled = dirty) { asking = true }
    if (asking) {
        ConfirmDialog(
            title = tr("form_discard_title"),
            text = "",
            confirmLabel = tr("form_discard_confirm"),
            onConfirm = {
                asking = false
                onLeave()
            },
            onDismiss = { asking = false },
            destructive = true,
            cancelLabel = tr("form_discard_keep"),
        )
    }
    return { if (dirty) asking = true else onLeave() }
}
