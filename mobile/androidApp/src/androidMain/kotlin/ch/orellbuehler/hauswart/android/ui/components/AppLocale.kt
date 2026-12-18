package ch.orellbuehler.hauswart.android.ui.components

import android.content.res.Configuration
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import ch.orellbuehler.hauswart.i18n.I18n
import java.util.Locale

/**
 * Shows [content] in the language of the app instead of the phone's. The app's language is a setting of its own that the
 * system does not know, so what the platform writes by itself (the month and weekday names and the hints of the Material
 * pickers) follows the phone unless it is composed in here.
 */
@Composable
fun WithAppLocale(content: @Composable () -> Unit) {
    val base = LocalContext.current
    val configuration = LocalConfiguration.current
    val language = I18n.locale
    val localized =
        remember(base, configuration, language) {
            val next = Configuration(configuration).apply { setLocale(Locale.forLanguageTag(language)) }
            next to base.createConfigurationContext(next)
        }
    CompositionLocalProvider(
        LocalConfiguration provides localized.first,
        LocalContext provides localized.second,
        content = content,
    )
}
