import SwiftUI

/// Every destination that is pushed on a navigation stack. Link with
/// `NavigationLink(value: Route.contact(id)) { ... }`; `destination(for:)` maps a route to its
/// screen. A feature adds its cases to its own block here and in `destination(for:)`.
enum Route: Hashable {
    // Tabs
    case tasks
    case costs

    // Sections of "More"
    case appointments
    case inventory
    case garage
    case rooms
    case plants
    case docs
    case documents
    case defects
    case parts
    case contacts
    case emergency
    case warranties
    case insurance
    case notifications
    /// The activity log; with the type and the id of a record its history alone.
    case activity(String?, String?)
    case search
    case settings
    case outbox

    // Details other features link to
    case task(String)
    case appointment(String)
    case asset(String)
    /// An asset with the part of its car that `/assets/<id>?part=` names; any other asset ignores the part.
    case assetPart(String, String)
    case room(String)
    /// The floor plan, opened on a shape of it, on a room or where an asset stands; all nil for the whole plan.
    case floorPlan(String?, String?, String?)
    case doc(String)
    case defect(String)
    case part(String)
    case contact(String)
    case cost(String)
    case insurancePolicy(String)

    // Garage: one car (the id is the asset id) and its screens; tires and fuel log are the vehicle screens
    case car(String)
    case carService(String)
    case carPapers(String)
    case carAccessories(String)

    // Tasks: the list with the tasks behind a count of the dashboard (`CountTile.due`)
    case tasksDue(String)
    // Tasks: a new task, optionally for an asset
    case taskNew(String?)

    // Defects: the form for a new defect, optionally for an asset and a room
    case defectNew(String?, String?)
    // Documentation: the saved states of a page (by address)
    case docHistory(String)
    // Settings sub-screens
    case settingsNotifications
    case settingsReminders
    case settingsContactSync
    case settingsHousehold
    case settingsIntegrations
    case settingsIntegration(String)
    case settingsCalendar
    case settingsLicenses

    // Costs: balances and settlements of a book (`all` for every book, else the id of a book)
    case costsBalances(String)

    // Vehicles: the screens of a vehicle (the id is the asset id; `vehicleTireSet` takes the id of the set)
    case vehicleOdometer(String)
    case vehicleTires(String)
    case vehicleTireSet(String)
    case vehicleFuel(String)
    case vehicleStats(String)
    // Costs: the forecast, budgets, recurring costs, the finance inbox, receipts (the status to list or `all`), books and tags
    case costsForecast
    case costsBudgets
    case costsRecurring
    case recurringDetail(String)
    case costsInbox
    case costsReceipts(String)
    case costBooks
    case costTags
    // Costs: the entries that wait for a review (every book and year), and the report of a book (`all` or an id) for a year (0 = this year)
    case costsReview
    case costsReport(String, Int)
}

/// Returns a type-erased view on purpose: a `switch` over this many cases inside a view builder
/// costs the compiler more time than it is given.
@MainActor
func destination(for route: Route) -> AnyView {
    switch route {
    // Contacts
    case .contacts: return AnyView(ContactsScreen())
    case let .contact(id): return AnyView(ContactDetailScreen(id: id))

    // Settings
    case .settings: return AnyView(SettingsScreen())
    case .outbox: return AnyView(PendingScreen())
    case .settingsNotifications: return AnyView(NotificationSettingsScreen())
    case .settingsReminders: return AnyView(ReminderSettingsScreen())
    case .settingsContactSync: return AnyView(PhoneContactsScreen())
    case .settingsHousehold: return AnyView(HouseholdSettingsScreen())
    case .settingsIntegrations: return AnyView(IntegrationsScreen())
    case let .settingsIntegration(kind): return AnyView(IntegrationScreen(kind: kind))
    case .settingsCalendar: return AnyView(CalendarTargetsScreen())
    case .settingsLicenses: return AnyView(LicensesScreen())

    // Tasks
    case .tasks: return AnyView(TasksScreen())
    case let .tasksDue(due): return AnyView(TasksScreen(due: due))
    case let .task(id): return AnyView(TaskDetailScreen(id: id))
    case let .taskNew(assetId): return AnyView(TaskEditScreen(id: nil, assetId: assetId, embedded: true))

    // Appointments
    case .appointments: return AnyView(AppointmentsScreen())
    case let .appointment(id): return AnyView(AppointmentDetailScreen(id: id))

    // Inventory, rooms, plants, warranties
    case .inventory: return AnyView(InventoryScreen())
    case let .asset(id): return AnyView(AssetDetailScreen(id: id, part: nil))
    case let .assetPart(id, part): return AnyView(AssetDetailScreen(id: id, part: part))
    case .garage: return AnyView(GarageScreen())
    case let .car(id): return AnyView(CarScreen(id: id))
    case let .carService(id): return AnyView(CarServiceScreen(id: id))
    case let .carPapers(id): return AnyView(CarPapersScreen(id: id))
    case let .carAccessories(id): return AnyView(AccessoriesScreen(carId: id))
    case .rooms: return AnyView(RoomsScreen())
    case let .room(id): return AnyView(RoomDetailScreen(id: id))
    case let .floorPlan(shapeId, roomId, assetId):
        return AnyView(FloorPlanScreen(shapeId: shapeId, roomId: roomId, assetId: assetId))
    case .plants: return AnyView(PlantsScreen())
    case .warranties: return AnyView(WarrantiesScreen())

    // Documentation and documents
    case .docs: return AnyView(DocsScreen())
    case let .doc(slug): return AnyView(DocScreen(slug: slug))
    case let .docHistory(slug): return AnyView(DocRevisionsScreen(slug: slug))
    case .documents: return AnyView(DocumentsScreen())
    case .emergency: return AnyView(EmergencyScreen())

    // Defects and parts
    case .defects: return AnyView(DefectsScreen())
    case let .defect(id): return AnyView(DefectDetailScreen(id: id))
    case let .defectNew(assetId, roomId):
        return AnyView(DefectEditScreen(id: nil, assetId: assetId, roomId: roomId, embedded: true, onSaved: nil))
    case .parts: return AnyView(PartsScreen())
    case let .part(id): return AnyView(PartDetailScreen(id: id))

    // Costs
    case .costs: return AnyView(CostsScreen())
    case let .cost(id): return AnyView(CostDetailScreen(id: id))
    case let .costsBalances(book): return AnyView(BalancesScreen(bookArg: book))
    case .costsForecast: return AnyView(ForecastScreen())
    case .costsBudgets: return AnyView(BudgetsScreen())
    case .costsRecurring: return AnyView(RecurringScreen())
    case let .recurringDetail(id): return AnyView(RecurringDetailScreen(id: id))
    case .costsInbox: return AnyView(InboxScreen())
    case let .costsReceipts(status): return AnyView(ReceiptsScreen(status: status))
    case .costBooks: return AnyView(CostBooksScreen())
    case .costTags: return AnyView(CostTagsScreen())
    case .costsReview: return AnyView(CostsScreen(reviewAll: true))
    case let .costsReport(book, year): return AnyView(CostsReportScreen(bookArg: book, year: year))

    // Insurance
    case .insurance: return AnyView(InsuranceScreen())
    case let .insurancePolicy(id): return AnyView(InsuranceDetailScreen(id: id))

    // Notifications and search
    case .notifications: return AnyView(NotificationsScreen())
    case let .activity(entityType, entityId):
        return AnyView(ActivityScreen(entityType: entityType, entityId: entityId))
    case .search: return AnyView(SearchScreen())

    // Vehicles
    case let .vehicleOdometer(id): return AnyView(OdometerScreen(assetId: id))
    case let .vehicleTires(id): return AnyView(TireSetsScreen(assetId: id))
    case let .vehicleTireSet(id): return AnyView(TireSetDetailScreen(id: id))
    case let .vehicleFuel(id): return AnyView(FuelLogScreen(assetId: id))
    case let .vehicleStats(id): return AnyView(VehicleStatsScreen(assetId: id))
    }
}

/// A navigation stack whose pushed screens are `Route`s. `initial` are screens that are already
/// pushed when the stack appears; with `path` the caller keeps the pushed screens, so they survive the stack being rebuilt
/// (a change of the language rebuilds the whole app, see `NavigationModel`).
struct RouteStack<Root: View>: View {
    private let root: () -> Root
    private let outer: Binding<NavigationPath>?
    @State private var own: NavigationPath

    init(initial: [Route] = [], @ViewBuilder root: @escaping () -> Root) {
        self.root = root
        outer = nil
        var path = NavigationPath()
        for route in initial {
            path.append(route)
        }
        _own = State(initialValue: path)
    }

    init(path: Binding<NavigationPath>, @ViewBuilder root: @escaping () -> Root) {
        self.root = root
        outer = path
        _own = State(initialValue: NavigationPath())
    }

    private var path: Binding<NavigationPath> { outer ?? $own }

    var body: some View {
        NavigationStack(path: path) {
            root()
                .navigationDestination(for: Route.self) { route in
                    destination(for: route)
                }
        }
        .environment(\.pushRoute, { route in path.wrappedValue.append(route) })
    }
}

private struct PushRouteKey: EnvironmentKey {
    static let defaultValue: ((Route) -> Void)? = nil
}

extension EnvironmentValues {
    /// Pushes a screen on the `RouteStack` the view is in; nil outside one. Text that links to a page of the app (a Markdown
    /// text) uses it.
    var pushRoute: ((Route) -> Void)? {
        get { self[PushRouteKey.self] }
        set { self[PushRouteKey.self] = newValue }
    }
}
