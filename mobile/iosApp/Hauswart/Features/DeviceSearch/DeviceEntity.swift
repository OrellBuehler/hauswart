import AppIntents

/// A device, plant or car of the household as the system shows it: in the results of its camera search and in Shortcuts.
/// The texts of an intent are read from the app's bundle by the system (`Localizable.strings`), not from the message files.
struct DeviceEntity: AppEntity {
    let id: String
    let kind: String
    let name: String
    let details: String

    static var typeDisplayRepresentation: TypeDisplayRepresentation {
        TypeDisplayRepresentation(name: "Device")
    }

    static let defaultQuery = DeviceEntityQuery()

    var displayRepresentation: DisplayRepresentation {
        let image = DisplayRepresentation.Image(systemName: symbol)
        if details.isEmpty {
            return DisplayRepresentation(title: "\(name)", image: image)
        }
        return DisplayRepresentation(title: "\(name)", subtitle: "\(details)", image: image)
    }

    private var symbol: String {
        switch kind {
        case "plant": return "leaf"
        case "vehicle": return "car"
        default: return "shippingbox"
        }
    }
}

struct DeviceEntityQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [DeviceEntity] {
        await DeviceLookup.withIds(identifiers)
    }

    func entities(matching string: String) async throws -> [DeviceEntity] {
        await DeviceLookup.named(string)
    }

    func suggestedEntities() async throws -> [DeviceEntity] {
        await DeviceLookup.named("")
    }
}

/// Opens a device in the app: the system runs it when a result of the camera search is tapped, and Shortcuts offers it.
struct OpenDeviceIntent: OpenIntent {
    static var title: LocalizedStringResource {
        "Open device"
    }

    @Parameter(title: "Device")
    var target: DeviceEntity

    @MainActor
    func perform() async throws -> some IntentResult {
        ReminderInbox.shared.offer(kind: "asset", linkId: target.id)
        return .result()
    }
}
