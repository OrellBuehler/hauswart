import AppIntents

// The system wants these in the app and in the widget extension, and runs both in the app's process: only the app has the
// session, the outbox and the screens. `WidgetRunner` and `QuickInbox` are the app's; the extension has stand-ins (`AppOnly.swift`).

/// The check button of a task on a widget. A `LiveActivityIntent` is run by the app, in the background, without opening it.
struct CompleteTaskIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Complete task"
    static let isDiscoverable = false

    @Parameter(title: "Task")
    var taskId: String

    @Parameter(title: "Title")
    var taskTitle: String

    @Parameter(title: "Occurrence")
    var occurrenceKey: String?

    init() {}

    init(task: WidgetTask) {
        taskId = task.id
        taskTitle = task.title
        occurrenceKey = task.occurrenceKey
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        try await WidgetRunner.complete(taskId: taskId, title: taskTitle, occurrenceKey: occurrenceKey)
        return .result()
    }
}

/// What a control in the Control Center, on the Lock Screen or on the Action button opens.
enum QuickScreen: String, AppEnum, Identifiable {
    case cost
    case receipt
    case scan

    var id: String { rawValue }

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Quick action"

    static let caseDisplayRepresentations: [QuickScreen: DisplayRepresentation] = [
        .cost: "Quick cost",
        .receipt: "Receipt photo",
        .scan: "Scan",
    ]
}

/// Opens the app at a quick action. Shortcuts offers it too, which is how it gets on the Action button before iOS 18.
struct OpenQuickScreenIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open quick action"

    @Parameter(title: "Quick action")
    var target: QuickScreen

    init() {}

    init(_ target: QuickScreen) {
        self.target = target
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        QuickInbox.shared.open(target)
        return .result()
    }
}
