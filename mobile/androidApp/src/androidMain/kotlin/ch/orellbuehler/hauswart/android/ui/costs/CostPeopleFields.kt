package ch.orellbuehler.hauswart.android.ui.costs

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.MoneyField
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.feature.costs.ConversionView
import ch.orellbuehler.hauswart.feature.costs.PayersView
import ch.orellbuehler.hauswart.i18n.tr

/** What each person paid when several people paid an entry: one amount per person, the sum and a "take the rest" per field. */
@Composable
fun PayersEditor(
    payers: PayersView,
    error: String?,
    onAmount: (String, String) -> Unit,
    onRest: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr("m_payers_hint"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        payers.fields.forEach { field ->
            MoneyField(
                label = field.label,
                value = field.value,
                onChange = { onAmount(field.personId, it) },
                currency = payers.currency,
            )
            field.restLabel?.let { label ->
                TextButton(onClick = { onRest(field.personId) }) { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        }
        payers.status?.let {
            val scheme = MaterialTheme.colorScheme
            Text(it, style = MaterialTheme.typography.bodySmall, color = if (payers.ok) scheme.onSurfaceVariant else scheme.error)
        }
        error?.let { InlineError(it) }
    }
}

/**
 * The conversion of an entry or a payment in another currency into the household currency: the rate and the converted
 * amount, each worked out from the other, whichever was typed last is what the server is told.
 */
@Composable
fun ConversionEditor(
    conversion: ConversionView,
    onRate: (String) -> Unit,
    onConverted: (String) -> Unit,
    onClear: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextField(
            label = conversion.rateLabel,
            value = conversion.rate,
            onChange = onRate,
            error = conversion.rateError,
            keyboardType = KeyboardType.Decimal,
        )
        MoneyField(
            label = conversion.convertedLabel,
            value = conversion.converted,
            onChange = onConverted,
            currency = conversion.householdCurrency,
            error = conversion.convertedError,
        )
        Text(conversion.hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (conversion.canClear) {
            TextButton(onClick = onClear) { Text(tr("m_conversion_clear"), maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
    }
}
