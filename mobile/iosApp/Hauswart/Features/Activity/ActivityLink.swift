import shared
import SwiftUI

/// At the end of a detail screen: who changed this entry and what belongs to it, as a section of a `List`. A server
/// from before the activity log has no such row.
struct ActivityLink: View {
    let entityType: String
    let entityId: String

    var body: some View {
        if ActivityLink.available {
            Section {
                NavigationLink(value: Route.activity(entityType, entityId)) {
                    ActivityLink.label
                }
            }
        }
    }

    static var available: Bool {
        AppEnv.app.household.features.contains(HauswartAppKt.FEATURE_ACTIVITY)
    }

    static var label: some View {
        Label(tr("activity_show"), systemImage: "clock.arrow.circlepath")
    }
}
