import shared
import SwiftUI

struct LoadingView: View {
    var body: some View {
        ProgressView()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ErrorView: View {
    let error: UiError
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label(error.message, systemImage: error.isNetwork ? "wifi.slash" : "exclamationmark.triangle")
        } actions: {
            Button(tr("common_retry"), action: retry)
                .buttonStyle(.bordered)
        }
    }
}

struct EmptyStateView: View {
    let title: String
    var message: String = ""
    var systemImage: String = "tray"

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            Text(message)
        }
        // Inside a list the state is not a card on a grey row; outside one these do nothing.
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}

struct ComingSoonScreen: View {
    let title: String

    var body: some View {
        EmptyStateView(title: title, message: tr("m_coming_soon"), systemImage: "hammer")
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
    }
}

/// A message under a form field or a section; nothing when there is none.
struct FieldError: View {
    let text: String?

    var body: some View {
        if let text, !text.isEmpty {
            Text(text)
                .font(.footnote)
                .foregroundStyle(Tone.red)
        }
    }
}

/// A banner for a failed action inside a screen that keeps showing its content.
struct ErrorBanner: View {
    let error: UiError?

    var body: some View {
        if let error {
            Label(error.message, systemImage: "exclamationmark.triangle")
                .font(.footnote)
                .foregroundStyle(Tone.red)
        }
    }
}

struct TextEntry: View {
    let label: String
    @Binding var text: String
    var error: String? = nil
    var keyboard: UIKeyboardType = .default
    var capitalization: TextInputAutocapitalization = .sentences
    var multiline = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            if multiline {
                TextField("", text: $text, axis: .vertical)
                    .lineLimit(3 ... 10)
                    .accessibilityLabel(label)
            } else {
                TextField("", text: $text)
                    .keyboardType(keyboard)
                    .textInputAutocapitalization(capitalization)
                    .autocorrectionDisabled(keyboard != .default)
                    .accessibilityLabel(label)
            }
            FieldError(text: error)
        }
    }
}

struct Choice: Hashable {
    let value: String
    let label: String
}

struct ChoiceEntry: View {
    let label: String
    @Binding var selection: String
    let options: [Choice]

    var body: some View {
        Picker(label, selection: $selection) {
            ForEach(options, id: \.value) { option in
                Text(option.label).tag(option.value)
            }
        }
    }
}

struct ToggleEntry: View {
    let label: String
    @Binding var isOn: Bool
    var hint: String = ""

    var body: some View {
        Toggle(isOn: $isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                if !hint.isEmpty {
                    Text(hint)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// A calendar date as the server keeps it: `YYYY-MM-DD`, or "" for none. An empty date offers a picker that starts on
/// today and sets nothing until the person confirms a day.
struct DateEntry: View {
    let label: String
    @Binding var value: String
    var error: String? = nil
    var clearable = true
    @State private var picking = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if value.isEmpty {
                HStack {
                    Text(label)
                    Spacer()
                    Button(tr("m_date_pick")) {
                        picking = true
                    }
                    .buttonStyle(.borderless)
                }
            } else {
                HStack {
                    DatePicker(label, selection: dateBinding, displayedComponents: .date)
                    if clearable {
                        Button {
                            value = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(tr("m_date_clear"))
                    }
                }
            }
            FieldError(text: error)
        }
        .environment(\.locale, AppLocale.current)
        .sheet(isPresented: $picking) {
            DatePickSheet(title: label, start: IsoDate.date(from: AppEnv.app.household.today()) ?? Date()) { date in
                value = IsoDate.string(from: date)
            }
        }
    }

    private var dateBinding: Binding<Date> {
        Binding(
            get: { IsoDate.date(from: value) ?? Date() },
            set: { value = IsoDate.string(from: $0) }
        )
    }
}

/// The calendar a person picks a first date from; the date is only handed back with the check mark.
private struct DatePickSheet: View {
    let title: String
    let onPick: (Date) -> Void
    @State private var date: Date
    @Environment(\.dismiss) private var dismiss

    init(title: String, start: Date, onPick: @escaping (Date) -> Void) {
        self.title = title
        self.onPick = onPick
        _date = State(initialValue: start)
    }

    var body: some View {
        NavigationStack {
            DatePicker(title, selection: $date, displayedComponents: .date)
                .datePickerStyle(.graphical)
                .labelsHidden()
                .padding(.horizontal)
                .frame(maxHeight: .infinity, alignment: .top)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            dismiss()
                        } label: {
                            Label(tr("common_cancel"), systemImage: "xmark")
                                .labelStyle(.iconOnly)
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button {
                            onPick(date)
                            dismiss()
                        } label: {
                            Label(tr("m_common_ok"), systemImage: "checkmark")
                                .labelStyle(.iconOnly)
                        }
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .environment(\.locale, AppLocale.current)
    }
}

/// Conversion between `YYYY-MM-DD` and the `Date` a `DatePicker` works with. Both directions use
/// the device's calendar day, so a picked day comes back as the same day.
enum IsoDate {
    private static let formatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    static func date(from value: String) -> Date? {
        formatter.date(from: value)
    }

    static func string(from date: Date) -> String {
        formatter.string(from: date)
    }
}

/// An amount as typed ("12.50"); the store parses it. `currency` is shown behind the field.
struct MoneyEntry: View {
    let label: String
    @Binding var text: String
    let currency: String
    var error: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            HStack {
                TextField("", text: $text)
                    .keyboardType(.decimalPad)
                    .accessibilityLabel(label)
                Text(currency)
                    .foregroundStyle(.secondary)
            }
            FieldError(text: error)
        }
    }
}

/// A currency, always chosen from the household's list (`HouseholdContext.currencyChoices`), never typed.
struct CurrencyEntry: View {
    let label: String
    @Binding var selection: String
    var error: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Picker(label, selection: $selection) {
                ForEach(AppEnv.app.household.currencyChoices(current: selection), id: \.self) { code in
                    Text(Self.title(code)).tag(code)
                }
            }
            FieldError(text: error)
        }
    }

    /// "CHF – Schweizer Franken" in the language of the app.
    private static func title(_ code: String) -> String {
        guard let name = AppLocale.current.localizedString(forCurrencyCode: code), name != code else { return code }
        return code + " – " + name
    }
}

/// The optional part of a form, after the sections everybody needs (mobile/CLAUDE.md, "Forms"). A row opens and closes the
/// sections in `content`; `filled` says how many of their fields hold something other than the default, `summary` names a
/// default that changes the meaning of the entry, and `invalid` (a field inside has an error) opens it; it stays open when the
/// error is corrected.
struct MoreSections<Content: View>: View {
    var filled: Int = 0
    var summary: String = ""
    var invalid = false
    @ViewBuilder let content: () -> Content

    @State private var open = false

    private var isOpen: Bool { open || invalid }

    var body: some View {
        Section {
            Button {
                withAnimation { open = invalid || !open }
            } label: {
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr("form_more"))
                            .foregroundStyle(Color.primary)
                        if !summary.isEmpty {
                            Text(summary)
                                .font(.footnote)
                                .foregroundStyle(Color.secondary)
                                .multilineTextAlignment(.leading)
                        }
                    }
                    Spacer(minLength: 0)
                    if filled > 0 {
                        Text(tr("form_more_filled", ["count": filled]))
                            .font(.footnote)
                            .foregroundStyle(Color.secondary)
                    }
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color(uiColor: .tertiaryLabel))
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .accessibilityValue(tr(isOpen ? "m_form_more_open" : "m_form_more_closed"))
            .onAppear { if invalid { open = true } }
            .onChange(of: invalid) { _, value in
                if value { open = true }
            }
        }
        if isOpen {
            content()
        }
    }
}

/// A label with its value on a detail screen; nothing when the value is empty.
struct ValueRow: View {
    let label: String
    let value: String?
    /// The value is free text: shown as Markdown under its label.
    var markdown = false

    var body: some View {
        if let value, !value.isEmpty {
            if markdown {
                VStack(alignment: .leading, spacing: 4) {
                    Text(label)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    MarkdownText(value)
                }
            } else {
                LabeledContent(label) {
                    Text(value)
                        .multilineTextAlignment(.trailing)
                }
            }
        }
    }
}

/// The button in the bar of a list that opens its filters: filled while one is in use, and the count is read aloud.
struct FilterButton: View {
    let count: Int32
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(
                count > 0 ? tr("tasks_filters") + " (" + String(count) + ")" : tr("tasks_filters"),
                systemImage: count > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle"
            )
        }
    }
}

struct Badge: View {
    let text: String
    var color: Color = .secondary

    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .foregroundStyle(color)
            .background(color.opacity(0.15), in: Capsule())
    }
}

/// For a `Label` on a filled button. In a list a `Label` draws its icon in the accent colour and gives it a wide
/// column: on a filled button the icon vanishes and the text is off centre.
struct FilledButtonLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 8) {
            configuration.icon
            configuration.title
        }
    }
}

extension LabelStyle where Self == FilledButtonLabelStyle {
    static var filledButton: FilledButtonLabelStyle { FilledButtonLabelStyle() }
}

extension Color {
    /// The bar at the bottom that tells what was done: dark on a light screen, a little lighter than black on a dark one,
    /// so it stays apart from the screen in both.
    static let toastBackground = Color(uiColor: UIColor {
        $0.userInterfaceStyle == .dark ? UIColor(white: 0.24, alpha: 0.97) : UIColor(white: 0.0, alpha: 0.85)
    })
}

/// Cancel and save of a form sheet; see `View.formToolbar`.
private struct FormToolbar: ViewModifier {
    let saving: Bool
    let canSave: Bool
    let saveLabel: String
    let draft: AnyHashable?
    let changed: Bool
    let pushed: Bool
    let onCancel: () -> Void
    let onSave: () -> Void
    @State private var untouched: AnyHashable?
    @State private var confirmingDiscard = false

    private var dirty: Bool {
        guard let draft, let untouched else { return false }
        return changed || draft != untouched
    }

    func body(content: Content) -> some View {
        content
            .toolbar {
                // A pushed form has its back button; once something was typed, cancel stands in for it so leaving asks.
                if !pushed || dirty || saving {
                    ToolbarItem(placement: .cancellationAction) {
                        Button {
                            if dirty { confirmingDiscard = true } else { onCancel() }
                        } label: {
                            Label(tr("common_cancel"), systemImage: "xmark")
                                .labelStyle(.iconOnly)
                        }
                        .confirmationDialog(
                            tr("form_discard_title"), isPresented: $confirmingDiscard, titleVisibility: .visible
                        ) {
                            Button(tr("form_discard_confirm"), role: .destructive, action: onCancel)
                            Button(tr("form_discard_keep"), role: .cancel) {}
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                            .accessibilityLabel(tr("common_saving"))
                    } else {
                        Button(action: onSave) {
                            Label(saveLabel, systemImage: "checkmark")
                                .labelStyle(.iconOnly)
                        }
                        .disabled(!canSave)
                    }
                }
                // Once per form, so the bars of several fields never pile up. The number pads have no return key.
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(tr("m_keyboard_done")) {
                        UIApplication.shared.sendAction(
                            #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
                        )
                    }
                }
            }
            .interactiveDismissDisabled(dirty || saving)
            .navigationBarBackButtonHidden(pushed && (dirty || saving))
            // A sheet does not reliably take the language set on the root view; its date pickers must follow the app.
            .environment(\.locale, AppLocale.current)
            .onAppear { if untouched == nil { untouched = draft } }
            .onChange(of: draft) { _, value in
                if untouched == nil { untouched = value }
            }
    }
}

extension View {
    /// Tells VoiceOver that a chip or a row that is a choice is the chosen one.
    func selectedTrait(_ selected: Bool) -> some View {
        accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// A small icon button gets the 44 pt target Apple asks for, without making the icon bigger.
    func iconButtonTarget() -> some View {
        frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }

    /// Cancel and save in the bar of a form sheet. They are icons: next to two words there is no room for the title.
    /// While `saving` a spinner stands in for the save button; a form that is still loading sets `canSave` to false.
    /// `draft` is what the form holds now, nil while it is loading: once it differs from the first one, closing the
    /// sheet asks before the input is lost, and from the start when the form is `changed` already (it goes on with what was
    /// typed elsewhere). A `pushed` form keeps its back button until something was typed.
    func formToolbar(
        saving: Bool,
        canSave: Bool = true,
        saveLabel: String = tr("common_save"),
        draft: AnyHashable? = nil,
        changed: Bool = false,
        pushed: Bool = false,
        onCancel: @escaping () -> Void,
        onSave: @escaping () -> Void
    ) -> some View {
        modifier(FormToolbar(
            saving: saving, canSave: canSave, saveLabel: saveLabel, draft: draft, changed: changed, pushed: pushed,
            onCancel: onCancel, onSave: onSave
        ))
    }

    /// The standard confirmation before something is deleted.
    func confirmDelete(
        _ title: String,
        message: String,
        isPresented: Binding<Bool>,
        action: @escaping () -> Void
    ) -> some View {
        confirmationDialog(title, isPresented: isPresented, titleVisibility: .visible) {
            Button(tr("common_delete"), role: .destructive, action: action)
            Button(tr("common_cancel"), role: .cancel) {}
        } message: {
            Text(message)
        }
    }
}
