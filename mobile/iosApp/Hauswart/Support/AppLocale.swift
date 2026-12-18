import Foundation
import shared

/// The language of the app (`I18n`) as a `Locale`, for what the system writes: date pickers, names of currencies. The phone's
/// region stays where the language has a variant for it (de_CH, en_CH), so a date is ordered as the person is used to; a
/// region the language does not know (German on a phone set to the US) would order the date the American way.
enum AppLocale {
    static var current: Locale {
        let language = I18n.shared.locale
        guard let region = Locale.current.region?.identifier else { return Locale(identifier: language) }
        let regional = language + "_" + region
        return Locale.availableIdentifiers.contains(regional) ? Locale(identifier: regional) : Locale(identifier: language)
    }
}
