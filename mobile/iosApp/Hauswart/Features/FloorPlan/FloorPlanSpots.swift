import shared
import SwiftUI

/// The room on its floor plan, for the room's own page; nothing while it is on none. The page is a `List`.
struct RoomOnPlanSection: View {
    @StateObject private var model: Observed<FloorPlanSpotStore, FloorPlanSpotState>

    init(roomId: String) {
        _model = StateObject(wrappedValue: Observed(FloorPlanSpotStore(app: AppEnv.app, roomId: roomId, assetId: nil)))
    }

    var body: some View {
        if let picture = model.state.picture, let shapeId = model.state.shapeId {
            Section(tr("floorplan_title")) {
                NavigationLink(value: Route.floorPlan(shapeId, nil, nil)) {
                    PlanCanvas(picture: picture, label: tr("floorplan_show"))
                        .frame(height: 180)
                }
            }
        }
    }
}

/// The way from a device's page to where it stands on the floor plan; nothing while it is on none. The page is made of cards.
struct AssetOnPlanCard: View {
    private let assetId: String
    @StateObject private var model: Observed<FloorPlanSpotStore, FloorPlanSpotState>

    init(assetId: String) {
        self.assetId = assetId
        _model = StateObject(wrappedValue: Observed(FloorPlanSpotStore(app: AppEnv.app, roomId: nil, assetId: assetId)))
    }

    var body: some View {
        if model.state.shapeId != nil {
            CardSection(title: "") {
                LinkRow(route: Route.floorPlan(nil, nil, assetId)) {
                    Label(tr("floorplan_show"), systemImage: "map")
                }
            }
        }
    }
}
