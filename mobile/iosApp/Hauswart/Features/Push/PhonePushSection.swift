import shared
import SwiftUI

/// "Push auf diesem iPhone" in the notification settings: on or off, a test, and what is in the way.
struct PhonePushSection: View {
    let state: PhonePushState
    @Environment(\.openURL) private var openURL

    var body: some View {
        Section(tr("m_push_title")) {
            Text(tr(state.available ? "m_push_description" : "m_push_no_key"))
                .font(.footnote)
                .foregroundStyle(.secondary)
            if state.available || state.enabled {
                ToggleEntry(
                    label: tr("push_on"),
                    isOn: Binding(
                        get: { state.on },
                        set: { if $0 { PushRunner.switchOn() } else { AppEnv.app.push.switchOff() } }
                    )
                )
                .disabled(state.busy)
            }
            if state.blocked {
                FieldError(text: tr("m_push_blocked"))
                Button(tr("m_reminders_open_system")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            }
            if state.enabled, state.available, !state.blocked {
                Button(tr("push_device_test")) { AppEnv.app.push.test() }
                    .disabled(state.busy)
            }
            if let error = state.error {
                FieldError(text: error)
            }
        }
    }
}
