import shared
import SwiftUI

/// What each person paid when several people paid an entry: one amount per person, the sum and a "take the rest"
/// per field.
struct PayersEditor: View {
    let payers: PayersView
    let error: String?
    let onAmount: (String, String) -> Void
    let onRest: (String) -> Void

    var body: some View {
        Group {
            Text(tr("m_payers_hint"))
                .font(.footnote)
                .foregroundStyle(.secondary)
            ForEach(payers.fields, id: \.personId) { field in
                MoneyEntry(label: field.label, text: amountBinding(field), currency: payers.currency)
                if let rest = field.restLabel {
                    Button(rest) { onRest(field.personId) }
                        .buttonStyle(.borderless)
                }
            }
            if let status = payers.status {
                Text(status)
                    .font(.footnote)
                    .foregroundStyle(payers.ok ? Color.secondary : Color.red)
            }
            FieldError(text: error)
        }
    }

    private func amountBinding(_ field: PayerFieldView) -> Binding<String> {
        Binding(
            get: { field.value },
            set: { onAmount(field.personId, $0) }
        )
    }
}

/// The conversion of an entry or a payment in another currency into the household currency: the rate and the
/// converted amount, each worked out from the other; whichever was typed last is what the server is told.
struct ConversionEditor: View {
    let conversion: ConversionView
    let onRate: (String) -> Void
    let onConverted: (String) -> Void
    let onClear: () -> Void

    var body: some View {
        Group {
            TextEntry(
                label: conversion.rateLabel,
                text: rateBinding,
                error: conversion.rateError,
                keyboard: .decimalPad
            )
            MoneyEntry(
                label: conversion.convertedLabel,
                text: convertedBinding,
                currency: conversion.householdCurrency,
                error: conversion.convertedError
            )
            Text(conversion.hint)
                .font(.footnote)
                .foregroundStyle(.secondary)
            if conversion.canClear {
                Button(tr("m_conversion_clear")) { onClear() }
                    .buttonStyle(.borderless)
            }
        }
    }

    private var rateBinding: Binding<String> {
        Binding(
            get: { conversion.rate },
            set: { onRate($0) }
        )
    }

    private var convertedBinding: Binding<String> {
        Binding(
            get: { conversion.converted },
            set: { onConverted($0) }
        )
    }
}
