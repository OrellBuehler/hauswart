package ch.orellbuehler.hauswart.android.ui.floorplan

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitTouchSlopOrCancellation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.feature.floorplan.PlanFit
import ch.orellbuehler.hauswart.feature.floorplan.PlanLine
import ch.orellbuehler.hauswart.feature.floorplan.PlanMarker
import ch.orellbuehler.hauswart.feature.floorplan.PlanPath
import ch.orellbuehler.hauswart.feature.floorplan.PlanPicture
import ch.orellbuehler.hauswart.feature.floorplan.PlanShape
import ch.orellbuehler.hauswart.feature.floorplan.fitPlan

private val minHeight = 220.dp
private val maxHeight = 460.dp
private const val PADDING = 16.0

private class PlanColors(
    val floor: Color,
    val selected: Color,
    val outline: Color,
    val fine: Color,
    val wall: Color,
    val marker: Color,
    val markerText: Color,
    val highlight: Color,
    val highlightText: Color,
    val name: Color,
    val area: Color,
)

/**
 * A plan or one room of it. [labels] writes the name and area into each room, [numbers] the number into each marker. A tap is
 * reported in millimetres of the plan. With [onDrop] the selected room can be dragged; a drag that starts elsewhere scrolls the page.
 */
@Composable
internal fun PlanCanvas(
    picture: PlanPicture,
    description: String,
    modifier: Modifier = Modifier,
    selectedId: String? = null,
    labels: Boolean = false,
    numbers: Boolean = false,
    onTap: ((Double, Double) -> Unit)? = null,
    onDrop: ((Double, Double) -> Unit)? = null,
) {
    val scheme = MaterialTheme.colorScheme
    val colors =
        PlanColors(
            floor = scheme.surfaceContainerHighest,
            selected = scheme.primaryContainer,
            outline = scheme.outlineVariant,
            fine = scheme.onSurfaceVariant,
            wall = scheme.onSurface,
            marker = scheme.onSurfaceVariant,
            markerText = scheme.surface,
            highlight = scheme.primary,
            highlightText = scheme.onPrimary,
            name = scheme.onSurface,
            area = scheme.onSurfaceVariant,
        )
    val measurer = rememberTextMeasurer()
    val nameStyle = MaterialTheme.typography.labelMedium
    val smallStyle = MaterialTheme.typography.labelSmall
    val tap by rememberUpdatedState(onTap)
    val drop by rememberUpdatedState(onDrop)
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val height = (maxWidth * (picture.height / maxOf(1.0, picture.width)).toFloat()).coerceIn(minHeight, maxHeight)
        val fit = fitPlan(picture, maxWidth.value.toDouble(), height.value.toDouble(), PADDING)
        var dragged by remember(picture) { mutableStateOf(Offset.Zero) }
        val tapping =
            if (onTap == null) {
                Modifier
            } else {
                Modifier.pointerInput(fit) {
                    detectTapGestures { at ->
                        tap?.invoke(fit.planX(at.x.toDouble() / density), fit.planY(at.y.toDouble() / density))
                    }
                }
            }
        val selected = picture.shapes.firstOrNull { it.id == selectedId }
        val dragging =
            if (onDrop == null || selected == null) {
                Modifier
            } else {
                Modifier.pointerInput(picture, fit, selectedId) {
                    val only = picture.copy(shapes = listOf(selected))
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        val x = fit.planX(down.position.x.toDouble() / density)
                        val y = fit.planY(down.position.y.toDouble() / density)
                        if (only.shapeAt(x, y) == null) return@awaitEachGesture
                        val start =
                            awaitTouchSlopOrCancellation(down.id) { change, over ->
                                change.consume()
                                dragged = over
                            } ?: return@awaitEachGesture
                        val finished =
                            drag(start.id) { change ->
                                dragged += change.positionChange()
                                change.consume()
                            }
                        if (finished) {
                            val perPixel = 1.0 / (density * fit.scale)
                            drop?.invoke(dragged.x * perPixel, dragged.y * perPixel)
                        } else {
                            dragged = Offset.Zero
                        }
                    }
                }
            }
        Canvas(
            Modifier
                .fillMaxWidth()
                .height(height)
                .semantics { contentDescription = description }
                .then(tapping)
                .then(dragging),
        ) {
            // The chosen room goes last: it lies on top while it is dragged over the others.
            val shapes = picture.painted.sortedBy { it.id == selectedId }

            fun moved(
                shape: PlanShape,
                block: DrawScope.() -> Unit,
            ) {
                val by = if (shape.id == selectedId) dragged else Offset.Zero
                translate(by.x, by.y, block)
            }
            shapes.forEach { shape ->
                moved(shape) { drawShape(shape, fit, colors, shape.id == selectedId) }
            }
            shapes.forEach { shape ->
                moved(shape) {
                    if (labels) drawLabel(shape, fit, colors, measurer, nameStyle, smallStyle)
                    shape.markers.forEach { drawMarker(it, fit, colors, if (numbers) measurer else null, smallStyle) }
                }
            }
        }
    }
}

private fun DrawScope.at(
    fit: PlanFit,
    x: Double,
    y: Double,
) = Offset(fit.x(x).toFloat() * density, fit.y(y).toFloat() * density)

private fun DrawScope.pathOf(
    path: PlanPath,
    fit: PlanFit,
) = Path().apply {
    path.points.forEachIndexed { index, point ->
        val to = at(fit, point.x, point.y)
        if (index == 0) moveTo(to.x, to.y) else lineTo(to.x, to.y)
    }
    if (path.closed) close()
}

private fun DrawScope.drawLines(
    lines: List<PlanLine>,
    fit: PlanFit,
    color: Color,
    width: Float,
) {
    lines.forEach { drawLine(color, at(fit, it.x1, it.y1), at(fit, it.x2, it.y2), width, cap = StrokeCap.Round) }
}

private fun DrawScope.drawShape(
    shape: PlanShape,
    fit: PlanFit,
    colors: PlanColors,
    selected: Boolean,
) {
    drawPath(pathOf(shape.floor, fit), if (selected) colors.selected else colors.floor)
    shape.outlines.forEach { drawPath(pathOf(it, fit), colors.outline, style = Stroke(1.dp.toPx())) }
    drawLines(shape.fine, fit, colors.fine, 1.dp.toPx())
    drawLines(shape.walls, fit, colors.wall, 4.dp.toPx())
}

private fun DrawScope.drawMarker(
    marker: PlanMarker,
    fit: PlanFit,
    colors: PlanColors,
    measurer: TextMeasurer?,
    style: TextStyle,
) {
    val center = at(fit, marker.x, marker.y)
    val radius = if (measurer != null) 11.dp.toPx() else 4.dp.toPx()
    drawCircle(if (marker.highlighted) colors.highlight else colors.marker, radius, center)
    if (marker.highlighted) drawCircle(colors.highlight, radius + 4.dp.toPx(), center, style = Stroke(2.dp.toPx()))
    if (measurer != null) {
        val number =
            measurer.measure(
                marker.number.toString(),
                style.copy(color = if (marker.highlighted) colors.highlightText else colors.markerText),
            )
        drawText(number, topLeft = center - Offset(number.size.width / 2f, number.size.height / 2f))
    }
}

/** The name, and below it the area when the room is high and wide enough for both. */
private fun DrawScope.drawLabel(
    shape: PlanShape,
    fit: PlanFit,
    colors: PlanColors,
    measurer: TextMeasurer,
    nameStyle: TextStyle,
    smallStyle: TextStyle,
) {
    val width = (shape.labelWidth * fit.scale).toFloat() * density
    if (width < 24.dp.toPx()) return
    val room = ((shape.floor.points.maxOf { it.y } - shape.floor.points.minOf { it.y }) * fit.scale).toFloat() * density

    fun measure(
        text: String,
        style: TextStyle,
    ) = measurer.measure(
        text,
        style,
        overflow = TextOverflow.Ellipsis,
        maxLines = 1,
        constraints = Constraints(maxWidth = width.toInt()),
    )
    var name = measure(shape.name, nameStyle.copy(color = colors.name))
    if (name.isLineEllipsized(0)) name = measure(shape.name, smallStyle.copy(color = colors.name))
    if (name.size.height > room) return
    val area =
        measure(shape.area, smallStyle.copy(color = colors.area))
            .takeIf { !it.isLineEllipsized(0) && name.size.height + it.size.height <= room }
    val center = at(fit, shape.label.x, shape.label.y)
    var top = center.y - (name.size.height + (area?.size?.height ?: 0)) / 2f
    drawText(name, topLeft = Offset(center.x - name.size.width / 2f, top))
    top += name.size.height
    area?.let { drawText(it, topLeft = Offset(center.x - it.size.width / 2f, top)) }
}
