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
                .foregroundStyle(.red)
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
                .foregroundStyle(.red)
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
            if multiline {
                TextField("", text: $text, axis: .vertical)
                    .lineLimit(3 ... 10)
            } else {
                TextField("", text: $text)
                    .keyboardType(keyboard)
                    .textInputAutocapitalization(capitalization)
                    .autocorrectionDisabled(keyboard != .default)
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

/// A calendar date as the server keeps it: `YYYY-MM-DD`, or "" for none.
struct DateEntry: View {
    let label: String
    @Binding var value: String
    var error: String? = nil
    var clearable = true

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if value.isEmpty {
                HStack {
                    Text(label)
                    Spacer()
                    Button(tr("m_date_pick")) {
                        value = AppEnv.app.household.today()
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
                    }
                }
            }
            FieldError(text: error)
        }
    }

    private var dateBinding: Binding<Date> {
        Binding(
            get: { IsoDate.date(from: value) ?? Date() },
            set: { value = IsoDate.string(from: $0) }
        )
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
            HStack {
                TextField("", text: $text)
                    .keyboardType(.decimalPad)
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

/// Cancel and save of a form sheet; see `View.formToolbar`.
private struct FormToolbar: ViewModifier {
    let saving: Bool
    let canSave: Bool
    let saveLabel: String
    let draft: AnyHashable?
    let onCancel: () -> Void
    let onSave: () -> Void
    @State private var untouched: AnyHashable?
    @State private var confirmingDiscard = false

    private var dirty: Bool {
        guard let draft, let untouched else { return false }
        return draft != untouched
    }

    func body(content: Content) -> some View {
        content
            .toolbar {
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
            }
            .interactiveDismissDisabled(dirty || saving)
            .onAppear { if untouched == nil { untouched = draft } }
            .onChange(of: draft) { _, value in
                if untouched == nil { untouched = value }
            }
    }
}

extension View {
    /// Cancel and save in the bar of a form sheet. They are icons: next to two words there is no room for the title.
    /// While `saving` a spinner stands in for the save button; a form that is still loading sets `canSave` to false.
    /// `draft` is what the form holds now, nil while it is loading: once it differs from the first one, closing the
    /// sheet asks before the input is lost.
    func formToolbar(
        saving: Bool,
        canSave: Bool = true,
        saveLabel: String = tr("common_save"),
        draft: AnyHashable? = nil,
        onCancel: @escaping () -> Void,
        onSave: @escaping () -> Void
    ) -> some View {
        modifier(FormToolbar(
            saving: saving, canSave: canSave, saveLabel: saveLabel, draft: draft, onCancel: onCancel, onSave: onSave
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
