/// Stand-ins for what only the app has. The system runs the intents in the app; if it ever ran one here, the task stays
/// unchecked and the person sees that nothing happened.
@MainActor
enum WidgetRunner {
    struct NotInTheApp: Error {}

    static func complete(taskId _: String, title _: String, occurrenceKey _: String?) async throws {
        throw NotInTheApp()
    }
}

@MainActor
final class QuickInbox {
    static let shared = QuickInbox()

    func open(_: QuickScreen) {}
}
