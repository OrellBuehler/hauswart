package ch.orellbuehler.hauswart.android.ui.garage

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavType
import androidx.navigation.compose.composable
import androidx.navigation.navArgument
import ch.orellbuehler.hauswart.android.ui.nav.Routes

private val idArgument = listOf(navArgument("id") { type = NavType.StringType })

/** The garage: the list of cars, one car and its service, papers and accessories screens (tires and fuel log are vehicle screens). */
fun NavGraphBuilder.garageGraph(nav: NavController) {
    composable(Routes.GARAGE) { GarageScreen(nav) }
    composable(Routes.CAR_ROUTE, arguments = idArgument) { CarScreen(nav, requireNotNull(it.arguments?.getString("id"))) }
    composable(Routes.CAR_SERVICE_ROUTE, arguments = idArgument) { CarServiceScreen(nav, requireNotNull(it.arguments?.getString("id"))) }
    composable(Routes.CAR_PAPERS_ROUTE, arguments = idArgument) { CarPapersScreen(nav, requireNotNull(it.arguments?.getString("id"))) }
    composable(Routes.CAR_ACCESSORIES_ROUTE, arguments = idArgument) {
        AccessoriesScreen(nav, requireNotNull(it.arguments?.getString("id")))
    }
}
