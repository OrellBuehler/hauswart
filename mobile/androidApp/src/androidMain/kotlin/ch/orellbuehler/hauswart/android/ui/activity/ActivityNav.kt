package ch.orellbuehler.hauswart.android.ui.activity

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavType
import androidx.navigation.compose.composable
import androidx.navigation.navArgument
import ch.orellbuehler.hauswart.android.ui.nav.Routes

private val recordArguments =
    listOf("type", "id").map { name ->
        navArgument(name) {
            type = NavType.StringType
            defaultValue = ""
        }
    }

fun NavGraphBuilder.activityGraph(nav: NavController) {
    composable(Routes.ACTIVITY_ROUTE, arguments = recordArguments) { entry ->
        ActivityScreen(nav, entry.arguments?.getString("type").orEmpty(), entry.arguments?.getString("id").orEmpty())
    }
}
