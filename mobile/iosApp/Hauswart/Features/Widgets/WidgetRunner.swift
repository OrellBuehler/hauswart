import shared
import SwiftUI
import WidgetKit

/// Writes what the widgets show into the folder they can read, and has them drawn again: when the app starts or comes forward, in the
/// background refresh, and while the app runs whenever something they show changes (`WidgetFeed` in the shared module).
@MainActor
enum WidgetRunner {
    /// How long a check button on a widget waits for the server. The completion is on the device by then: it goes out later.
    private static let answerSeconds = 6.0

    private static let feed = WidgetFeed(app: AppEnv.app)
    private static var watching: StoreSubscription?

    /// Follows the changes while the app runs. Call once.
    static func start() {
        guard watching == nil else { return }
        watching = feed.watch { text in
            publish(text)
        }
    }

    static func refresh() {
        feed.refresh { text in
            publish(text)
        }
    }

    /// The check button of a task on a widget: completes it as the button of a reminder does. The system draws the widget again when this returns.
    static func complete(taskId: String, title: String, occurrenceKey: String?) async throws {
        start()
        let press = ReminderPress(action: "done", taskId: taskId, title: title, occurrenceKey: occurrenceKey, actions: [])
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let end = Once { continuation.resume() }
            ReminderRunner.act(press) {
                feed.refresh { text in
                    publish(text)
                    end.run()
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + answerSeconds) {
                MainActor.assumeIsolated {
                    feed.current { text in
                        publish(text)
                        end.run()
                    }
                }
            }
        }
    }

    private static func publish(_ text: String) {
        if WidgetFile.write(text) { WidgetCenter.shared.reloadAllTimelines() }
    }

    private final class Once {
        private var action: (() -> Void)?

        init(_ action: @escaping () -> Void) {
            self.action = action
        }

        func run() {
            action?()
            action = nil
        }
    }
}

/// The quick action a control or a shortcut asked for; it waits until the main screen shows it.
@MainActor
final class QuickInbox: ObservableObject {
    static let shared = QuickInbox()
    @Published var pending: QuickScreen?

    func open(_ screen: QuickScreen) {
        pending = screen
    }
}

struct QuickSheet: View {
    let screen: QuickScreen
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        switch screen {
        case .cost:
            QuickEntryScreen(bookArg: "")
        case .receipt:
            ReceiptSubmitScreen(startsWithCamera: true)
        case .scan:
            RouteStack {
                SearchScreen(startsScanning: true)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(tr("common_close")) { dismiss() }
                        }
                    }
            }
        }
    }
}
