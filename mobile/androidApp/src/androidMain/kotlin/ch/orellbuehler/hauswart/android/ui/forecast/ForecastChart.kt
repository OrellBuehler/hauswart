package ch.orellbuehler.hauswart.android.ui.forecast

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.feature.forecast.CERTAINTY_CERTAIN
import ch.orellbuehler.hauswart.feature.forecast.CERTAINTY_ESTIMATED
import ch.orellbuehler.hauswart.feature.forecast.ForecastColumn

private val ChartHeight = 160.dp
private val BarTop = RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp)
private val Square = RoundedCornerShape(0.dp)

/** What is agreed is filled, what is estimated is hatched: the two differ without the colour as well. */
private fun Modifier.forecastFill(
    certain: Boolean,
    color: Color,
    shape: Shape,
): Modifier =
    clip(shape).drawBehind {
        if (certain) {
            drawRect(color)
            return@drawBehind
        }
        val gap = 5.dp.toPx()
        var x = -size.height
        while (x < size.width) {
            drawLine(color.copy(alpha = 0.55f), Offset(x, size.height), Offset(x + size.height, 0f), strokeWidth = 1.5.dp.toPx())
            x += gap
        }
        val line = 1.dp.toPx()
        drawRect(
            color.copy(alpha = 0.8f),
            topLeft = Offset(line / 2, line / 2),
            size = Size(size.width - line, size.height - line),
            style = Stroke(line),
        )
    }

/** The key of the legend and of every row: filled, hatched, or half of each. It says nothing to a screen reader, the text beside it does. */
@Composable
internal fun ForecastSwatch(
    certainty: String,
    modifier: Modifier = Modifier,
) {
    val color = MaterialTheme.colorScheme.tertiary
    Row(modifier.size(12.dp).clip(RoundedCornerShape(3.dp)), horizontalArrangement = Arrangement.spacedBy(1.dp)) {
        if (certainty != CERTAINTY_ESTIMATED) Box(Modifier.weight(1f).fillMaxHeight().forecastFill(true, color, Square))
        if (certainty != CERTAINTY_CERTAIN) Box(Modifier.weight(1f).fillMaxHeight().forecastFill(false, color, Square))
    }
}

/** One column per month under a line at [top]; a tap selects the month whose payments stand below. */
@Composable
internal fun ForecastChart(
    columns: List<ForecastColumn>,
    top: String,
    selected: String?,
    onSelect: (String) -> Unit,
) {
    val grid = MaterialTheme.colorScheme.outlineVariant
    Column {
        Text(
            top,
            Modifier.clearAndSetSemantics { },
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            Modifier
                .fillMaxWidth()
                .drawBehind {
                    val line = 1.dp.toPx()
                    val dashes = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx()))
                    listOf(0f, 0.5f, 1f).forEach { part ->
                        val y = ChartHeight.toPx() * part
                        drawLine(grid, Offset(0f, y), Offset(size.width, y), line, pathEffect = if (part < 1f) dashes else null)
                    }
                }.selectableGroup(),
        ) {
            columns.forEach { column ->
                MonthColumn(column, column.month == selected, Modifier.weight(1f)) { onSelect(column.month) }
            }
        }
    }
}

@Composable
private fun MonthColumn(
    column: ForecastColumn,
    active: Boolean,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    val color = MaterialTheme.colorScheme.tertiary
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        modifier
            .clip(RoundedCornerShape(6.dp))
            .background(if (active) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f) else Color.Transparent)
            .selectable(selected = active, role = Role.Tab, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = column.summary
                role = Role.Tab
                selected = active
                onClick {
                    onClick()
                    true
                }
            },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            Modifier.height(ChartHeight).widthIn(max = 40.dp).fillMaxWidth(0.6f),
            verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.Bottom),
        ) {
            if (column.estimated > 0f) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 4.dp)
                        .height(ChartHeight * column.estimated)
                        .forecastFill(false, color, BarTop),
                )
            }
            if (column.certain > 0f) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 2.dp)
                        .height(ChartHeight * column.certain)
                        .forecastFill(true, color, if (column.estimated > 0f) Square else BarTop),
                )
            }
        }
        Text(
            column.initial,
            Modifier.padding(top = 4.dp),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = if (active) FontWeight.Bold else null,
            color = if (active) MaterialTheme.colorScheme.onSurface else muted,
            maxLines = 1,
        )
        Text(column.year, Modifier.padding(bottom = 4.dp), style = MaterialTheme.typography.labelSmall, color = muted, maxLines = 1)
    }
}
