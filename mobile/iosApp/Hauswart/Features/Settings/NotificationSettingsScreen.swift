import shared
import SwiftUI

/// The caller's push preferences: whether, which kinds, quiet hours and the services that receive them.
struct NotificationSettingsScreen: View {
    @StateObject private var model = Observed(NotificationSettingsStore(app: AppEnv.app))
    @StateObject private var push = Observed(PhonePushStore(app: AppEnv.app))
    @State private var manual = ""
    @State private var notice: String?
    @State private var confirmingDiscard = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let state = model.state
        content(state)
            .navigationTitle(tr("settings_tab_notifications"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Unsaved changes: cancel stands in for the back button, so leaving asks first.
                if state.dirty || state.saving {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            if state.dirty { confirmingDiscard = true } else { dismiss() }
                        } label: {
                            Label(tr("common_cancel"), systemImage: "xmark")
                                .labelStyle(.iconOnly)
                        }
                        .confirmationDialog(
                            tr("form_discard_title"), isPresented: $confirmingDiscard, titleVisibility: .visible
                        ) {
                            Button(tr("form_discard_confirm"), role: .destructive) { dismiss() }
                            Button(tr("form_discard_keep"), role: .cancel) {}
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(state.saving ? tr("common_saving") : tr("common_save")) {
                        model.store.save()
                    }
                    .disabled(!state.dirty || state.saving || state.loading)
                }
            }
            .navigationBarBackButtonHidden(state.dirty || state.saving)
            .onChange(of: state.justSaved) { _, saved in
                if saved {
                    notice = tr("notify_saved")
                    model.store.consumeSaved()
                }
            }
            // The person may come back from the system settings, where they allowed or blocked notifications.
            .onAppear { PushRunner.checkPermission() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { PushRunner.checkPermission() }
            }
            .onChange(of: push.state.notice) { _, text in
                if let text {
                    notice = text
                    push.store.consumeNotice()
                }
            }
            .noticeBar($notice)
    }

    @ViewBuilder
    private func content(_ state: NotificationSettingsState) -> some View {
        if state.loading {
            LoadingView()
        } else if let error = state.error {
            ErrorView(error: error) { model.store.refresh() }
        } else {
            // Push from the household's own server needs no Home Assistant, so its part shows only when there is something in it.
            let ownPush = push.state.supported && push.state.available
            List {
                if push.state.supported {
                    PhonePushSection(state: push.state)
                }
                Section {
                    if !ownPush {
                        Text(tr("notify_description"))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    ToggleEntry(
                        label: tr("notify_push_enabled"),
                        isOn: binding(state.pushEnabled) { model.store.setPushEnabled(value: $0) },
                        hint: tr("notify_push_enabled_hint")
                    )
                    if !state.pushEnabled, push.state.enabled {
                        FieldError(text: tr("notify_off"))
                    }
                }
                if !ownPush || state.connected || !state.targets.isEmpty {
                    targetsSection(state)
                }
                Section(tr("notify_stages_title")) {
                    Text(tr("notify_stages_hint"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    ForEach(state.stages, id: \.stage) { row in
                        ToggleEntry(
                            label: row.title,
                            isOn: binding(row.enabled) { model.store.setStage(stage: row.stage, enabled: $0) },
                            hint: row.hint
                        )
                    }
                }
                MoreSections(
                    filled: moreFilled(state),
                    summary: state.moreSummary,
                    invalid: state.moreInvalid
                ) {
                    Section(tr("notify_manual_title")) {
                        HStack(alignment: .top) {
                            TextEntry(
                                label: tr("notify_manual_label"),
                                text: $manual,
                                error: state.manualError,
                                capitalization: .never
                            )
                            Button(tr("common_add")) {
                                // Emptied when the entry was taken; kept for a correction when the store found fault with it.
                                if model.store.addManual(name: manual) { manual = "" }
                            }
                            .buttonStyle(.bordered)
                        }
                        Text(tr("notify_manual_hint"))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Section {
                        ToggleEntry(
                            label: tr("notify_quiet_title"),
                            isOn: binding(state.quietOn) { model.store.setQuietOn(value: $0) },
                            hint: state.quietHint
                        )
                        if state.quietOn {
                            ChoiceEntry(
                                label: tr("notify_quiet_start"),
                                selection: stringBinding(state.quietStart) { model.store.setQuietStart(value: $0) },
                                options: settingsChoices(state.timeOptions)
                            )
                            ChoiceEntry(
                                label: tr("notify_quiet_end"),
                                selection: stringBinding(state.quietEnd) { model.store.setQuietEnd(value: $0) },
                                options: settingsChoices(state.timeOptions)
                            )
                        }
                    }
                }
                if let saveError = state.saveError {
                    Section {
                        FieldError(text: saveError)
                    }
                }
            }
        }
    }

    private func targetsSection(_ state: NotificationSettingsState) -> some View {
        Section(tr("notify_targets_title")) {
            Text(tr("notify_targets_hint"))
                .font(.footnote)
                .foregroundStyle(.secondary)
            if !state.connected {
                VStack(alignment: .leading, spacing: 4) {
                    Text(tr("notify_not_connected_title"))
                        .font(.subheadline.weight(.semibold))
                    Text(tr("notify_not_connected_body"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            if let servicesError = state.servicesError {
                FieldError(text: servicesError + " " + tr("notify_services_failed"))
            }
            if state.connected, state.servicesError == nil, state.targets.isEmpty {
                Text(tr("notify_services_empty"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            ForEach(state.targets, id: \.target) { row in
                ToggleEntry(
                    label: row.title,
                    isOn: binding(row.enabled) { model.store.setTarget(target: row.target, enabled: $0) },
                    hint: row.missing ? row.service + " · " + tr("notify_target_missing") : row.service
                )
            }
            if state.noTarget {
                Text(tr("notify_no_target"))
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        }
    }

    private func moreFilled(_ state: NotificationSettingsState) -> Int {
        let typed = !manual.trimmingCharacters(in: .whitespaces).isEmpty
        return Int(NotificationFormMoreKt.notifyMoreFilled(quietOn: state.quietOn, manualTyped: typed))
    }

    private func binding(_ value: Bool, set: @escaping (Bool) -> Void) -> Binding<Bool> {
        Binding(get: { value }, set: set)
    }

    private func stringBinding(_ value: String, set: @escaping (String) -> Void) -> Binding<String> {
        Binding(get: { value }, set: set)
    }
}
