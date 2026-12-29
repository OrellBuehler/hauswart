package ch.orellbuehler.hauswart.android.ui.forecast

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import ch.orellbuehler.hauswart.android.ui.nav.Routes

fun NavGraphBuilder.forecastGraph(nav: NavController) {
    composable(Routes.COSTS_FORECAST) { ForecastScreen(nav) }
}
