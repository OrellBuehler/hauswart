import shared
import SwiftUI

/// Enters what a line of the forecast costs: how long a device lasts and its price, or what doing a task once costs.
struct ForecastValuesSheet: View {
    @StateObject private var model: Observed<ForecastValuesStore, ForecastValuesState>
    @Environment(\.dismiss) private var dismiss

    @State private var loaded = false
    @State private var years = ""
    @State private var price = ""

    private let name: String
    private let onSaved: () -> Void

    init(line: ForecastLine, onSaved: @escaping () -> Void) {
        name = line.title
        self.onSaved = onSaved
        _model = StateObject(
            wrappedValue: Observed(ForecastValuesStore(app: AppEnv.app, source: line.source, ref: line.ref))
        )
    }

    private var form: ForecastValuesForm {
        ForecastValuesForm(years: years, price: price)
    }

    var body: some View {
        let state = model.state
        SheetForm(
            title: state.title,
            saving: state.saving,
            canSave: loaded,
            draft: loaded ? AnyHashable(form) : nil,
            onSave: { model.store.save(form: form) }
        ) {
            if let error = state.loadError {
                ErrorView(error: error) { model.store.retry() }
            } else if !loaded {
                ProgressView()
            } else {
                fields(state)
            }
        }
        .onAppear { fill(state.initial) }
        .onChange(of: state.initial) { _, initial in
            fill(initial)
        }
        .onChange(of: state.saved) { _, saved in
            if saved {
                onSaved()
                dismiss()
            }
        }
    }

    @ViewBuilder
    private func fields(_ state: ForecastValuesState) -> some View {
        Section {
            if state.device {
                TextEntry(
                    label: tr("asset_expected_life"),
                    text: $years,
                    error: state.fieldErrors["years"],
                    keyboard: .numberPad
                )
                hint(state.yearsHint)
            }
            MoneyEntry(label: state.priceLabel, text: $price, currency: state.currency, error: state.fieldErrors["price"])
            hint(state.priceHint)
        } header: {
            Text(name)
                .textCase(nil)
        }
        if state.error != nil {
            Section {
                ErrorBanner(error: state.error)
            }
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.secondary)
    }

    private func fill(_ initial: ForecastValuesForm?) {
        guard !loaded, let initial else { return }
        years = initial.years
        price = initial.price
        loaded = true
    }
}
