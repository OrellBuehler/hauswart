package ch.orellbuehler.hauswart.android.ui.receipts

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavType
import androidx.navigation.compose.composable
import androidx.navigation.navArgument
import ch.orellbuehler.hauswart.android.ui.nav.Routes

private const val RECEIPT_SUBMIT = "costs/receipts-submit"
private const val RECEIPT_SUBMIT_ROUTE = "$RECEIPT_SUBMIT?car={car}"

fun NavGraphBuilder.receiptsGraph(nav: NavController) {
    composable(
        Routes.COSTS_RECEIPTS_ROUTE,
        arguments =
            listOf(
                navArgument("status") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
            ),
    ) { entry ->
        ReceiptsScreen(nav, entry.arguments?.getString("status")?.takeIf { it.isNotEmpty() })
    }
    composable(
        RECEIPT_SUBMIT_ROUTE,
        arguments =
            listOf(
                navArgument("car") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
            ),
    ) { entry ->
        ReceiptSubmitScreen(nav, entry.arguments?.getString("car")?.takeIf { it.isNotEmpty() })
    }
}

/** [car] is the vehicle whose fuel log the form is opened from. */
internal fun NavController.openReceiptSubmit(car: String? = null) = navigate(Routes.withQuery(RECEIPT_SUBMIT, "car" to car))
