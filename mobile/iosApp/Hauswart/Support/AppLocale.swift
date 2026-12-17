import Foundation
import shared

/// The language of the app (`I18n`) as a `Locale`, for what the system writes: date pickers, names of currencies. The region
/// stays the phone's, so the order of a date and the first day of the week are what the person is used to.
enum AppLocale {
    static var current: Locale {
        let language = I18n.shared.locale
        guard let region = Locale.current.region?.identifier else { return Locale(identifier: language) }
        return Locale(identifier: language + "_" + region)
    }
}
