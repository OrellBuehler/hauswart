import Combine
import LocalAuthentication
import shared
import SwiftUI
import UIKit

/// The app lock: asks for Face ID (or Touch ID, or the passcode) and covers the app until it is unlocked, and whenever it is not in
/// front, so the app switcher shows nothing. When it locks is decided in the shared module (`AppLockStore`).
///
/// The cover is a window of its own: a view inside the app would lie below its sheets.
@MainActor
final class AppLock: ObservableObject {
    static let shared = AppLock()

    @Published private(set) var locked: Bool
    /// What the switch in the settings shows; it goes back when the person was not recognised.
    @Published private(set) var switchedOn: Bool
    @Published private(set) var failure: String?

    private let model: Observed<AppLockStore, AppLockState>
    private var watchers: Set<AnyCancellable> = []
    private var cover: UIWindow?
    private var inFront = false
    /// Asks once by itself after a start or a return; the prompt makes the app inactive for a moment, which must not ask again.
    private var asksByItself = true
    private var asking = false

    /// Read from the store itself: `model` may hear of a change a moment later.
    private var state: AppLockState { (model.store.value as AppLockState?) ?? model.state }

    private init() {
        let model = Observed(AppLockStore(app: AppEnv.app))
        self.model = model
        locked = model.state.locked
        switchedOn = model.state.enabled
    }

    /// Call when the first view appears, before anything is drawn. Further calls do nothing.
    func start() {
        guard watchers.isEmpty else { return }
        model.$state.sink { [weak self] _ in self?.apply() }.store(in: &watchers)
        on(UIApplication.willResignActiveNotification) { lock in
            lock.inFront = false
            lock.apply()
        }
        on(UIApplication.didEnterBackgroundNotification) { lock in
            lock.asksByItself = true
            lock.model.store.appWentToBackground()
        }
        on(UIApplication.willEnterForegroundNotification) { lock in
            lock.model.store.appCameBack()
            lock.apply()
        }
        on(UIApplication.didBecomeActiveNotification) { lock in lock.cameToFront() }
        if UIApplication.shared.applicationState == .active { cameToFront() }
    }

    func unlock() {
        ask(reason: tr("m_lock_reason_unlock")) { [weak self] recognised in
            if recognised { self?.model.store.unlocked() }
        }
    }

    func setEnabled(_ on: Bool) {
        guard !asking, on != state.enabled else { return }
        switchedOn = on
        ask(reason: on ? tr("m_lock_reason_on") : tr("m_lock_reason_off")) { [weak self] recognised in
            guard let self else { return }
            if recognised { self.model.store.setEnabled(on: on) }
            self.switchedOn = recognised ? on : !on
        }
    }

    /// "Face ID", "Touch ID" or the word for the passcode: what this iPhone asks for first.
    static func method() -> String {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return tr("m_lock_passcode") }
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        default: return tr("m_lock_passcode")
        }
    }

    private func on(_ name: NSNotification.Name, _ action: @escaping (AppLock) -> Void) {
        NotificationCenter.default.publisher(for: name)
            .sink { [weak self] _ in
                if let self { action(self) }
            }
            .store(in: &watchers)
    }

    private func cameToFront() {
        inFront = true
        apply()
        if state.locked, asksByItself { unlock() }
        asksByItself = false
    }

    private func apply() {
        let state = self.state
        if locked != state.locked { locked = state.locked }
        if state.enabled, state.locked || !inFront {
            showCover()
        } else {
            cover?.isHidden = true
            cover = nil
        }
        if state.locked {
            // A keyboard would lie above the cover.
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
    }

    private func showCover() {
        guard cover == nil else { return }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first else { return }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.rootViewController = UIHostingController(rootView: AppLockCover())
        window.accessibilityViewIsModal = true
        window.isHidden = false
        cover = window
    }

    private func ask(reason: String, _ done: @escaping (Bool) -> Void) {
        guard !asking else { return }
        failure = nil
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else {
            failure = tr("m_lock_no_passcode")
            // Not at once: the switch has to have moved before it can go back.
            DispatchQueue.main.async {
                MainActor.assumeIsolated { done(false) }
            }
            return
        }
        asking = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { recognised, error in
            if let error { NSLog("the app was not unlocked: %@", error.localizedDescription) }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    self.asking = false
                    done(recognised)
                }
            }
        }
    }
}

/// What lies over the app: its name, and the way back in while it is locked.
struct AppLockCover: View {
    @ObservedObject private var lock = AppLock.shared

    var body: some View {
        ZStack {
            Color(.systemBackground)
                .ignoresSafeArea()
            VStack(spacing: 20) {
                Image(systemName: "house.fill")
                    .font(.system(size: 44))
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
                Text(tr("app_name"))
                    .font(.largeTitle.weight(.bold))
                if lock.locked {
                    FieldError(text: lock.failure)
                        .multilineTextAlignment(.center)
                    Button(tr("m_lock_unlock")) { lock.unlock() }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                }
            }
            .padding(24)
        }
    }
}

/// The switch in the settings. Turning it on and off both ask first: on, so that it surely works, and off, so that nobody else can.
struct AppLockSection: View {
    @ObservedObject private var lock = AppLock.shared

    var body: some View {
        Section {
            Toggle(tr("m_lock_toggle", ["method": AppLock.method()]), isOn: enabled)
            FieldError(text: lock.failure)
        } header: {
            Text(tr("m_lock_title"))
        } footer: {
            Text(tr("m_lock_hint"))
        }
    }

    private var enabled: Binding<Bool> {
        Binding(
            get: { lock.switchedOn },
            set: { lock.setEnabled($0) }
        )
    }
}
