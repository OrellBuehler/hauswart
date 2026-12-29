import shared
import SwiftUI

/// The sheet that is open: the values of a line, or the form of a device nobody wrote a date down for.
private enum ForecastSheet: Identifiable {
    case values(ForecastLine)
    case device(String)

    var id: String {
        switch self {
        case let .values(line): return "values-" + line.key
        case let .device(id): return "device-" + id
        }
    }
}

/// What the next 12 months will cost: the total, the months, where it comes from, and what is not counted and why.
struct ForecastScreen: View {
    @StateObject private var model = Observed(ForecastStore(app: AppEnv.app))
    @State private var sheet: ForecastSheet?
    @State private var leftOutOpen = false

    var body: some View {
        content(model.state)
            .navigationTitle(tr("forecast_title"))
            .navigationBarTitleDisplayMode(.inline)
            .sheet(item: $sheet) { item in
                switch item {
                case let .values(line):
                    ForecastValuesSheet(line: line) { model.store.valuesSaved(title: line.title) }
                case let .device(id):
                    AssetEditScreen(id: id, kind: "device", roomId: nil, parentId: nil)
                }
            }
    }

    @ViewBuilder
    private func content(_ state: ForecastState) -> some View {
        if state.loading {
            LoadingView()
        } else if let error = state.error, !state.loaded {
            ErrorView(error: error) { model.store.refresh() }
        } else if state.empty {
            EmptyStateView(
                title: tr("forecast_empty_title"),
                message: tr("forecast_empty_body"),
                systemImage: "chart.line.uptrend.xyaxis"
            )
        } else {
            list(state)
        }
    }

    private func list(_ state: ForecastState) -> some View {
        List {
            messages(state)
            total(state)
            if let month = state.month {
                months(state, month: month)
            }
            ForEach(state.areas, id: \.area) { area in
                Section {
                    lines(area.lines, state)
                } header: {
                    HStack {
                        Label(area.label, systemImage: symbol(for: area.area))
                        Spacer(minLength: 8)
                        Text(area.total)
                            .lineLimit(1)
                    }
                    .textCase(nil)
                    .accessibilityElement(children: .combine)
                }
            }
            if !state.noAmount.isEmpty {
                Section {
                    lines(state.noAmount, state)
                } header: {
                    Text(tr("forecast_no_amount_title"))
                } footer: {
                    Text(tr("forecast_no_amount_hint"))
                }
            }
            if !state.possible.isEmpty {
                Section {
                    lines(state.possible, state)
                } header: {
                    Text(tr("forecast_possible_title"))
                } footer: {
                    Text(tr("forecast_possible_hint"))
                }
            }
            if !state.undated.isEmpty {
                Section {
                    ForEach(state.undated, id: \.id) { device in
                        Button(device.name) { sheet = .device(device.id) }
                    }
                } header: {
                    Text(tr("forecast_undated_title"))
                } footer: {
                    Text(tr("forecast_undated_hint"))
                }
            }
            if !state.leftOut.isEmpty {
                leftOut(state)
            }
            Section {
                Text(tr("forecast_tasks_hint"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .pullToRefresh { model.store.refresh() }
    }

    @ViewBuilder
    private func messages(_ state: ForecastState) -> some View {
        if let text = state.offlineText {
            Section {
                OfflineNote(text: text)
            }
        }
        if let notice = state.notice {
            Section {
                CostsNoticeRow(message: notice) { model.store.dismissNotice() }
            }
        }
        if state.actionError != nil {
            Section {
                ErrorBanner(error: state.actionError)
            }
        } else if state.error != nil {
            Section {
                ErrorBanner(error: state.error)
            }
        }
    }

    private func total(_ state: ForecastState) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 2) {
                Text(state.period)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(state.total)
                    .font(.title.weight(.semibold))
                Text(state.perMonth)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            ForecastLegendRow(
                certainty: ForecastTextKt.CERTAINTY_CERTAIN,
                label: tr("forecast_certain"),
                hint: tr("forecast_certain_hint"),
                amount: state.certain
            )
            ForecastLegendRow(
                certainty: ForecastTextKt.CERTAINTY_ESTIMATED,
                label: tr("forecast_estimated"),
                hint: tr("forecast_estimated_hint"),
                amount: state.estimated
            )
        } footer: {
            if let note = state.possibleNote {
                Text(note)
            }
        }
    }

    private func months(_ state: ForecastState, month: ForecastMonthView) -> some View {
        Section {
            ForecastChart(columns: state.columns, top: state.chartTop, selected: month.month) { model.store.selectMonth(month: $0) }
                .listRowSeparator(.hidden)
            HStack {
                Button {
                    model.store.previousMonth()
                } label: {
                    Image(systemName: "chevron.left")
                        .iconButtonTarget()
                }
                .buttonStyle(.borderless)
                .disabled(!month.canPrevious)
                .accessibilityLabel(tr("budgets_prev_month"))
                Spacer(minLength: 0)
                VStack(spacing: 2) {
                    Text(month.part.isEmpty ? month.title : month.title + " (" + month.part + ")")
                        .font(.subheadline.weight(.semibold))
                    Text(month.total)
                        .font(.subheadline)
                }
                .multilineTextAlignment(.center)
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
                Button {
                    model.store.nextMonth()
                } label: {
                    Image(systemName: "chevron.right")
                        .iconButtonTarget()
                }
                .buttonStyle(.borderless)
                .disabled(!month.canNext)
                .accessibilityLabel(tr("budgets_next_month"))
            }
            if month.payments.isEmpty {
                Text(tr("forecast_month_empty"))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            ForEach(month.payments, id: \.key) { payment in
                if let link = payment.link, let route = Route.from(link: link) {
                    NavigationLink(value: route) { ForecastPaymentRow(payment: payment) }
                } else {
                    ForecastPaymentRow(payment: payment)
                }
            }
        } header: {
            Text(tr("forecast_by_month"))
        }
    }

    private func leftOut(_ state: ForecastState) -> some View {
        Section {
            DisclosureGroup(isExpanded: $leftOutOpen) {
                lines(state.leftOut, state)
            } label: {
                HStack {
                    Text(tr("forecast_left_out_title"))
                    Spacer(minLength: 8)
                    Text(state.leftOutCount)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        } footer: {
            Text(tr("forecast_left_out_hint"))
        }
    }

    private func lines(_ lines: [ForecastLine], _ state: ForecastState) -> some View {
        ForEach(lines, id: \.key) { line in
            ForecastLineRow(
                line: line,
                busy: state.busyKey != nil,
                onEdit: { sheet = .values(line) },
                onExclude: { model.store.exclude(key: line.key) },
                onCount: { model.store.count(key: line.key) }
            )
        }
    }

    private func symbol(for area: String) -> String {
        switch area {
        case "insurance": return "shield"
        case "regular": return "repeat"
        case "maintenance": return "wrench.and.screwdriver"
        case "replacement": return "arrow.triangle.2.circlepath"
        case "bills": return "doc.text"
        default: return "banknote"
        }
    }
}

private struct ForecastLegendRow: View {
    let certainty: String
    let label: String
    let hint: String
    let amount: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            ForecastSwatch(certainty: certainty)
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Text(amount)
                .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct ForecastPaymentRow: View {
    let payment: ForecastPaymentView

    var body: some View {
        HStack(spacing: 8) {
            Text(payment.date)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .frame(minWidth: 44, alignment: .leading)
            Text(payment.title)
                .font(.subheadline)
            Spacer(minLength: 4)
            ForecastSwatch(certainty: payment.certainty)
            Text(payment.amount)
                .font(.subheadline)
                .lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([payment.date, payment.title, payment.amount, payment.certaintyLabel].joined(separator: ", "))
    }
}

/// One thing that costs: where the amount comes from under its title, the amount and a menu at the end; a tap opens what it is about.
private struct ForecastLineRow: View {
    let line: ForecastLine
    let busy: Bool
    let onEdit: () -> Void
    let onExclude: () -> Void
    let onCount: () -> Void
    @Environment(\.pushRoute) private var pushRoute

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 8) {
                if let link = line.link, let route = Route.from(link: link), let push = pushRoute {
                    Button {
                        push(route)
                    } label: {
                        texts
                    }
                    .buttonStyle(.plain)
                } else {
                    texts
                }
                if let label = line.countLabel {
                    Button(label) { onCount() }
                        .buttonStyle(.bordered)
                        .disabled(busy)
                }
                if line.asksPrice {
                    Button(tr("forecast_enter_price")) { onEdit() }
                        .buttonStyle(.bordered)
                }
            }
            if line.canExclude || line.editLabel != nil {
                menu
            }
        }
    }

    private var texts: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(line.title)
                    .lineLimit(3)
                if !line.reason.isEmpty { small(line.reason) }
                if !line.basis.isEmpty {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        ForecastSwatch(certainty: line.certainty)
                        small(line.basis)
                    }
                }
                if !line.life.isEmpty { small(line.life) }
                if !line.rhythm.isEmpty { small(line.rhythm) }
            }
            Spacer(minLength: 4)
            Text(line.amount)
                .font(line.strong ? .subheadline.weight(.semibold) : .subheadline)
                .foregroundStyle(line.strong ? Color.primary : Color.secondary)
                .lineLimit(1)
        }
        .contentShape(Rectangle())
    }

    private func small(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.secondary)
    }

    private var menu: some View {
        Menu {
            if let label = line.editLabel {
                Button {
                    onEdit()
                } label: {
                    Label(label, systemImage: "pencil")
                }
            }
            if line.canExclude {
                Button {
                    onExclude()
                } label: {
                    Label(tr("forecast_exclude"), systemImage: "eye.slash")
                }
                .disabled(busy)
            }
        } label: {
            Image(systemName: "ellipsis.circle")
                .iconButtonTarget()
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(tr("forecast_actions", ["name": line.title]))
    }
}
