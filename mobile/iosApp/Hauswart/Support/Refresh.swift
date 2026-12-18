import SwiftUI

extension View {
    /// Pull to refresh. The shared stores start the work and return at once, so a bare `.refreshable` takes its spinner
    /// away before anything has loaded and the person pulls again. This one keeps the spinner up for a moment, as the
    /// Android app does.
    func pullToRefresh(_ refresh: @escaping () -> Void) -> some View {
        refreshable {
            refresh()
            try? await _Concurrency.Task.sleep(for: .milliseconds(800))
        }
    }
}
