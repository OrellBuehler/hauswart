import shared
import SwiftUI

struct RootView: View {
    @StateObject private var model = Observed(RootStore(app: AppEnv.app))
    @StateObject private var navigation = NavigationModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if model.state.signedIn {
                MainTabs(navigation: navigation)
            } else {
                ConnectScreen()
            }
        }
        // Texts come from tr(), which reads the current language: a change rebuilds everything.
        .id(model.state.locale)
        // Date pickers and other system controls follow the app's language, not the phone's.
        .environment(\.locale, AppLocale.current)
        .onAppear {
            AppLock.shared.start()
            ReminderRunner.start()
            PhoneContactRunner.start()
            OutboxRunner.start()
            WidgetRunner.start()
            ShareRunner.start()
            if model.state.signedIn { syncNow() } else { PushRunner.signedOut() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, model.state.signedIn { syncNow() }
            if phase == .background, model.state.signedIn {
                OutboxRunner.appWentToBackground()
                ShareRunner.refreshPlaces()
            }
        }
        .onChange(of: model.state.signedIn) { _, signedIn in
            if signedIn {
                syncNow()
            } else {
                ReminderRunner.signedOut()
                PushRunner.signedOut()
                navigation.reset()
            }
        }
    }

    private func syncNow() {
        ReminderRunner.syncNow()
        PushRunner.renew()
        PhoneContactRunner.syncNow()
        OutboxRunner.syncNow()
        WidgetRunner.refresh()
    }
}

/// The selected tab and the screens pushed on each tab. They live above the view that is rebuilt when the language
/// changes (`.id` in `RootView`), so choosing a language in the settings keeps the person where they are.
@MainActor
final class NavigationModel: ObservableObject {
    // The tab and the pushed screen a launch for the store screenshots asks for; else the first tab.
    @Published var tab = ScreenshotRun.tab
    @Published private var paths = NavigationModel.startPaths()

    func path(_ tab: Int) -> Binding<NavigationPath> {
        Binding(get: { self.paths[tab] ?? NavigationPath() }, set: { self.paths[tab] = $0 })
    }

    func reset() {
        tab = 0
        paths = [:]
    }

    private static func startPaths() -> [Int: NavigationPath] {
        var paths: [Int: NavigationPath] = [:]
        for tab in 0 ... 4 {
            var path = NavigationPath()
            for route in ScreenshotRun.routes(tab: tab) {
                path.append(route)
            }
            paths[tab] = path
        }
        return paths
    }
}

struct MainTabs: View {
    @ObservedObject var navigation: NavigationModel
    @ObservedObject private var reminders = ReminderInbox.shared
    @ObservedObject private var quick = QuickInbox.shared
    @ObservedObject private var lock = AppLock.shared
    @State private var quickScreen: QuickScreen?

    var body: some View {
        TabView(selection: $navigation.tab) {
            RouteStack(path: navigation.path(0)) { DashboardScreen() }
                .tabItem { Label(tr("nav_dashboard"), systemImage: "house") }
                .tag(0)
            RouteStack(path: navigation.path(1)) { destination(for: .tasks) }
                .tabItem { Label(tr("nav_tasks"), systemImage: "checklist") }
                .tag(1)
            RouteStack(path: navigation.path(2)) { destination(for: .costs) }
                .tabItem { Label(tr("nav_costs"), systemImage: "banknote") }
                .tag(2)
            RouteStack(path: navigation.path(3)) { destination(for: .inventory) }
                .tabItem { Label(tr("nav_inventory"), systemImage: "shippingbox") }
                .tag(3)
            RouteStack(path: navigation.path(4)) { MoreScreen() }
                .tabItem { Label(tr("m_nav_more"), systemImage: "ellipsis.circle") }
                .tag(4)
        }
        .sheet(item: $reminders.pending) { link in
            ReminderLinkSheet(link: link)
        }
        .sheet(item: $quickScreen) { screen in
            QuickSheet(screen: screen)
        }
        .onChange(of: quick.pending, initial: true) { _, _ in openQuickScreen() }
        .onChange(of: lock.locked) { _, _ in openQuickScreen() }
        .onOpenURL { url in follow(url) }
    }

    /// Waits until the app is unlocked: the keyboard of the quick cost and the camera would come up while the cover is still there.
    private func openQuickScreen() {
        guard !lock.locked, let screen = quick.pending else { return }
        quick.pending = nil
        quickScreen = screen
    }

    /// A tap on a widget: its links are addresses of the web app. The lists of tasks and costs are tabs.
    private func follow(_ url: URL) {
        guard let link = AppLinkKt.routeForUrl(url: url.path) else { return }
        switch link.kind {
        case "tasks": navigation.tab = 1
        case "costs": navigation.tab = 2
        default: reminders.offer(kind: link.kind, linkId: link.id)
        }
    }
}
