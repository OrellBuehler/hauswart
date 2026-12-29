package ch.orellbuehler.hauswart.android.ui.forecast

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.input.KeyboardType
import ch.orellbuehler.hauswart.android.ui.LocalApp
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.MoneyField
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.inventory.FormDialog
import ch.orellbuehler.hauswart.feature.forecast.ForecastLine
import ch.orellbuehler.hauswart.feature.forecast.ForecastValuesStore
import ch.orellbuehler.hauswart.i18n.tr

/** Enters what a [line] of the forecast costs: how long a device lasts and its price, or what doing a task once costs. */
@Composable
internal fun ForecastValuesDialog(
    line: ForecastLine,
    onDismiss: () -> Unit,
    onSaved: () -> Unit,
) {
    val app = LocalApp.current
    val store = remember(line.key) { ForecastValuesStore(app, line.source, line.ref) }
    DisposableEffect(store) { onDispose { store.close() } }
    val state = store.collect()
    val initial = state.initial
    var form by remember(initial) { mutableStateOf(initial) }
    LaunchedEffect(state.saved) { if (state.saved) onSaved() }
    FormDialog(
        title = state.title,
        onDismiss = onDismiss,
        onSave = { form?.let(store::save) },
        pending = state.saving,
        dirty = form != initial,
    ) {
        Text(line.title)
        val current = form
        val loadError = state.loadError
        when {
            loadError != null -> {
                InlineError(loadError.message)
                TextButton(onClick = store::retry) { Text(tr("common_retry"), maxLines = 1) }
            }
            current == null -> CircularProgressIndicator()
            else -> {
                if (state.device) {
                    TextField(
                        tr("asset_expected_life"),
                        current.years,
                        { form = current.copy(years = it) },
                        error = state.fieldErrors["years"],
                        hint = state.yearsHint,
                        keyboardType = KeyboardType.Number,
                    )
                }
                MoneyField(
                    state.priceLabel,
                    current.price,
                    { form = current.copy(price = it) },
                    currency = state.currency,
                    error = state.fieldErrors["price"],
                    hint = state.priceHint,
                )
                state.error?.let { InlineError(it.message) }
            }
        }
    }
}
