import SwiftUI

/// The colour of a tone the shared module names: "overdue", "due", "ok", "muted", "normal".
///
/// The system's red, orange and green are too pale for small text on a white background (about 3.5, 2 and 2.2 to 1);
/// light mode gets a darker shade, dark mode keeps the system colour.
enum Tone {
    static let red = adaptive(light: UIColor(red: 0.78, green: 0.0, blue: 0.05, alpha: 1), dark: .systemRed)
    static let orange = adaptive(light: UIColor(red: 0.70, green: 0.35, blue: 0.0, alpha: 1), dark: .systemOrange)
    static let green = adaptive(light: UIColor(red: 0.0, green: 0.50, blue: 0.16, alpha: 1), dark: .systemGreen)

    static func color(_ tone: String) -> Color {
        switch tone {
        case "overdue": return red
        case "due": return orange
        case "ok": return green
        case "muted": return .secondary
        default: return .primary
        }
    }

    private static func adaptive(light: UIColor, dark: UIColor) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }
}
