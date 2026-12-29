---
paths:
  - "internal/core/costs_forecast.go"
  - "internal/forecast/**"
  - "internal/engine/project*.go"
  - "internal/mcp/tools_cost_forecast.go"
  - "src/lib/api/schemas/cost-forecast.ts"
  - "src/lib/costs/forecast*.ts"
  - "src/lib/components/costs/forecast-*"
  - "src/routes/*/costs/forecast/**"
  - "tests/api/v1/costs/forecast.test.ts"
  - "mobile/**/forecast/**"
  - "mobile/**/Forecast/**"
---

# Cost forecast

What the next 12 months will cost, worked out at every request from what the household has written down anyway. Nothing of it is stored but
the household's decisions (`cost_forecast_choices`, migration `0048`).

- **Contract**: `GET /costs/forecast` (`read`, no parameters) and `PUT /costs/forecast/choices` (`costs:write`; `{source, ref, choice}`, `choice`
  `include`, `exclude` or null to take it back). The feature is named `costForecast` in `API_FEATURES`. The window is today to the day before
  today in a year, so what is paid once a year is in it once; the first and the last month are usually cut (`months[].from` / `to`).
- **A line** (`items`) is one thing that costs, with `payments` by date. Its identity is `source` + `ref`. Sources, in the order that wins when two mean the
  same payments:
  1. `recurring`: active recurring costs by their rule (`money.Rule`), in a group book what the members bear (`householdPart`).
  2. `insurance`: policies with a premium, by `startDate` and `premiumPeriod`. A premium booked up to 45 days early is not expected again (`paidAhead`). After
     `endDate` a policy with `renewal` `fixed` is over, one with `auto` goes on as an estimate.
  3. `task`: every date a task comes due (`engine.Project`), times its cost: `expectedCostMinor`, else the average of the last three times it was
     done (the entries booked for its service log entry, or the cost noted there), else the parts the stock will not have by then (`partsToBuy`, by date over all tasks).
     A task without any of these is not listed, one with an expected cost of 0 neither.
  4. `history`: payments that repeat in the booked entries of the last 800 days and stand nowhere else, such as those to the community of owners.
     `forecast.FindRhythm`: 1, 2, 3, 6 or 12 months apart, at least three in a row (two for a year), the next not long overdue. Everyday categories
     (`everydayCategories`), fuel fills, entries of a defect or the service log and those of a recurring cost are left out, and so is what matches a policy that ended. `ref` is a hash of book, category and
     name, so the decision outlives the next payment.
  5. `replacement`: a device whose age reaches its expected life: from `installedDate`, else `purchaseDate`, plus `expectedLifeYears`, else `usualLifeYears`
     (`forecast.UsualLife`, by words in the name and the category; the years follow the Swiss tables tenants and landlords use, smoke detectors 10). Not before the
     warranty ends. The price is `replacementCostMinor`, else the purchase booked for the device. Vehicles and plants only count with years somebody entered.
     Devices with a life but no date are in `assetsWithoutDate`.
  - `bill` (open bills of the finance app) is not in that order: see below.
- **States** (`state`): only `counted` is in the totals. `possible`: the device is past its life already; it can fail any day, has no date and is in `possibleMinor` alone.
  `no_amount`: it comes, but nobody knows the price (devices only). `duplicate` (names the line that counts), `excluded`, `other_currency` (nobody can say the rate of a payment to come),
  `not_expense` (equity).
- **Known or estimated** is said per payment (`certain`): a recurring cost, a premium of the current term and a bill are agreed, everything else is a guess, also a task's expected cost. `basis`
  says where the amount comes from, `basedOn` how many payments an average is of. Totals, months and areas keep the two apart; so does every screen.
- **The same payment counts once** (`internal/forecast/match.go`, pure). `same` compares the **yearly totals** of two lines of different sources and wants a reason
  that fits how close they are: a shared word and area (20 %), the same device and area (5 %), a shared word (2 %), two insurance lines of the same amount (1 %). A one-off task on a device with at least
  half its price is its replacement. `Duplicates` gives the best pairs first, and each line stands for one line per source; `joinPolicies` takes one payment for several policies of an
  insurer. **A bill** (`BillOf`) that falls within 20 days of a payment of nearly the same amount says what that payment really is: it takes its date and amount in that line and is
  itself a `duplicate`.
- **The household has the last word**: `include` keeps a line apart from the others, `exclude` takes it out. An excluded line still takes its duplicates with it, so the payment
  does not come back under another name.
- **Activity log**: the new fields of tasks and devices are in it like every field, the decisions are not (they change no record).
- **Not built on purpose**: everyday spending (groceries, fuel), price increases, income, a choice of the period, forecasts per book or person.
- **`engine.Project`** (`internal/engine/project.go`) is every date a task comes due until a day, when each time is done on its day; late counts once, today. What nobody can foresee (a
  state condition) gives its next date or none. At most 400.
- **Web page** `/costs/forecast` (menu of the costs page and the tab "Auswertung"): total and average, a column per month (`ForecastChart`; the selected month's payments below, with
  buttons for the months because a column is narrower than a finger), the lines by area, devices without a price, devices past their life, devices without a date, and closed at the end "Nicht mitgezählt" with the reason
  and "Trotzdem zählen" / "Wieder mitzählen". **Agreed is filled, estimated is hatched** (`ForecastFill`, `ForecastSwatch`), always with the word next to it. `lib/costs/forecast.ts` holds the
  words and the grouping, `forecast-values.ts` reads the fields for years and prices (task form, asset form and `ForecastValuesDialog`, which edits both from the page). Both forms have
  the new fields in "Weitere Angaben"; amounts are in the household's currency, one stored in another keeps it. A bill's task has no such field: the sync writes it.
- **Apps** (`feature/forecast` in `mobile/shared`, `mobile/CLAUDE.md`): the same screen from the menu of the costs tab and the same fields in the forms, both only with a server that has the
  feature. The copy on the device keeps the last forecast (`costs.forecast`), so it opens offline with its age. `ForecastText.kt` has the words and cases of `lib/costs/forecast.ts`: change both.
- **MCP**: `get_cost_forecast`, `decide_cost_forecast`; `expectedCost` on tasks, `expectedLifeYears` and `replacementCost` on assets.
- **Sync**: `cost_forecast_choices` is in the topic `costs`. The forecast reads from `costs`, `insurance`, `tasks`, `assets` and `parts`, so a client asks again when any of them moves.
