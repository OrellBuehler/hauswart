import shared
import SwiftUI

/// A plan or one room of it. The shared code decides what is drawn; here it is only laid on the screen.
///
/// `labels` writes name and area into each room, `numbers` the number into each marker. A tap and a drag are reported in
/// millimetres of the plan. The canvas is one picture for VoiceOver: everything on it is also in the list below it.
struct PlanCanvas: View {
    let picture: PlanPicture
    let label: String
    var labels = false
    var numbers = false
    var selectedId: String? = nil
    var onTap: ((Double, Double) -> Void)? = nil
    /// With it a room can be dragged: which one, and how far.
    var onMove: ((String, Double, Double) -> Void)? = nil

    private struct Dragged {
        let id: String
        var by: CGSize
    }

    @GestureState private var dragged: Dragged? = nil

    private static let padding = 16.0

    var body: some View {
        GeometryReader { proxy in
            let fit = PlanPictureKt.fitPlan(
                picture: picture,
                width: Double(proxy.size.width),
                height: Double(proxy.size.height),
                padding: Self.padding
            )
            Canvas { context, _ in
                draw(in: context, fit: fit)
            }
            .contentShape(Rectangle())
            .gesture(tapGesture(fit))
            .simultaneousGesture(dragGesture(fit), including: onMove == nil ? .subviews : .all)
        }
        .allowsHitTesting(onTap != nil || onMove != nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isImage)
    }

    private func tapGesture(_ fit: PlanFit) -> some Gesture {
        SpatialTapGesture()
            .onEnded { value in
                onTap?(fit.planX(screen: Double(value.location.x)), fit.planY(screen: Double(value.location.y)))
            }
    }

    private func dragGesture(_ fit: PlanFit) -> some Gesture {
        DragGesture(minimumDistance: 4)
            .updating($dragged) { value, state, _ in
                if let id = state?.id ?? shapeId(at: value.startLocation, fit: fit) {
                    state = Dragged(id: id, by: value.translation)
                }
            }
            .onEnded { value in
                guard let id = shapeId(at: value.startLocation, fit: fit) else { return }
                onMove?(id, Double(value.translation.width) / fit.scale, Double(value.translation.height) / fit.scale)
            }
    }

    private func shapeId(at point: CGPoint, fit: PlanFit) -> String? {
        picture.shapeToDrag(
            x: fit.planX(screen: Double(point.x)),
            y: fit.planY(screen: Double(point.y)),
            selectedId: selectedId
        )?.id
    }

    // MARK: Drawing

    private var chosenId: String? { dragged?.id ?? selectedId }

    private func draw(in context: GraphicsContext, fit: PlanFit) {
        // The chosen room goes last: it lies on top while it is dragged over the others.
        let shapes = picture.painted.filter { $0.id != chosenId } + picture.painted.filter { $0.id == chosenId }
        for shape in shapes {
            drawShape(shape, in: moved(context, shape), fit: fit)
        }
        for shape in shapes {
            let layer = moved(context, shape)
            if labels { drawLabel(shape, in: layer, fit: fit) }
            for marker in shape.markers {
                drawMarker(marker, in: layer, fit: fit)
            }
        }
    }

    private func moved(_ context: GraphicsContext, _ shape: PlanShape) -> GraphicsContext {
        guard let dragged, dragged.id == shape.id else { return context }
        var layer = context
        layer.translateBy(x: dragged.by.width, y: dragged.by.height)
        return layer
    }

    private func point(_ x: Double, _ y: Double, _ fit: PlanFit) -> CGPoint {
        CGPoint(x: fit.x(plan: x), y: fit.y(plan: y))
    }

    private func path(_ outline: PlanPath, _ fit: PlanFit) -> Path {
        var path = Path()
        path.addLines(outline.points.map { point($0.x, $0.y, fit) })
        if outline.closed { path.closeSubpath() }
        return path
    }

    private func path(_ lines: [PlanLine], _ fit: PlanFit) -> Path {
        var path = Path()
        for line in lines {
            path.move(to: point(line.x1, line.y1, fit))
            path.addLine(to: point(line.x2, line.y2, fit))
        }
        return path
    }

    private func drawShape(_ shape: PlanShape, in context: GraphicsContext, fit: PlanFit) {
        let floor = path(shape.floor, fit)
        // A solid ground first: the fills are see-through, and a dragged room must cover what it lies on.
        context.fill(floor, with: .color(Color(.systemBackground)))
        context.fill(floor, with: .color(shape.id == chosenId ? Color.accentColor.opacity(0.25) : Color(.secondarySystemFill)))
        for outline in shape.outlines {
            context.stroke(path(outline, fit), with: .color(Color(.systemGray2)), lineWidth: 1)
        }
        context.stroke(path(shape.fine, fit), with: .color(.secondary), lineWidth: 1)
        context.stroke(
            path(shape.walls, fit),
            with: .color(.primary),
            style: StrokeStyle(lineWidth: 4, lineCap: .round)
        )
    }

    private func drawMarker(_ marker: PlanMarker, in context: GraphicsContext, fit: PlanFit) {
        let center = point(marker.x, marker.y, fit)
        let radius: CGFloat = numbers ? 11 : 4
        let color = marker.highlighted ? Color.accentColor : Color(.systemGray)
        context.fill(circle(center, radius), with: .color(color))
        if marker.highlighted {
            context.stroke(circle(center, radius + 4), with: .color(color), lineWidth: 2)
        }
        if numbers {
            context.draw(
                Text(String(marker.number)).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.white),
                at: center
            )
        }
    }

    private func circle(_ center: CGPoint, _ radius: CGFloat) -> Path {
        Path(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    }

    /// The name, and below it the area when the room is wide and high enough for both.
    private func drawLabel(_ shape: PlanShape, in context: GraphicsContext, fit: PlanFit) {
        let width = CGFloat(shape.labelWidth * fit.scale)
        guard width >= 24 else { return }
        let free = CGSize(width: CGFloat.infinity, height: CGFloat.infinity)
        let height = path(shape.floor, fit).boundingRect.height

        var name = context.resolve(Text(shape.name).font(.caption.weight(.medium)).foregroundStyle(Color.primary))
        var nameSize = name.measure(in: free)
        if nameSize.width > width {
            name = context.resolve(Text(shape.name).font(.caption2).foregroundStyle(Color.primary))
            nameSize = name.measure(in: free)
        }
        guard nameSize.height <= height else { return }
        let area = context.resolve(Text(shape.area).font(.caption2).foregroundStyle(Color.secondary))
        let areaSize = area.measure(in: free)
        let both = areaSize.width <= width && nameSize.height + areaSize.height <= height

        let center = point(shape.label.x, shape.label.y, fit)
        let top = center.y - (nameSize.height + (both ? areaSize.height : 0)) / 2
        let nameWidth = min(nameSize.width, width)
        context.draw(name, in: CGRect(x: center.x - nameWidth / 2, y: top, width: nameWidth, height: nameSize.height))
        if both {
            context.draw(
                area,
                in: CGRect(
                    x: center.x - areaSize.width / 2,
                    y: top + nameSize.height,
                    width: areaSize.width,
                    height: areaSize.height
                )
            )
        }
    }
}
