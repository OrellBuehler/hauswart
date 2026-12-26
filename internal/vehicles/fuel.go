package vehicles

import (
	"cmp"
	"slices"
)

// Fill is what the consumption needs of a fuel log entry.
type Fill struct {
	ID       string  `json:"id"`
	Date     string  `json:"date"`
	Odometer float64 `json:"odometer"`
	Quantity float64 `json:"quantity"`
	Unit     string  `json:"unit"`
	// AmountMinor is nil when the amount is unknown or not in the household currency: the cost of a stretch is then
	// unknown too.
	AmountMinor *int64 `json:"amountMinor"`
	// FullTank: only a full fill closes a stretch.
	FullTank bool `json:"fullTank"`
	// MissedPrevious: a fill before this one is missing from the log, so no stretch reaches back past it.
	MissedPrevious bool `json:"missedPrevious"`
}

// Stretch goes from one full fill to the next: what was filled in between, the closing fill included, over the distance.
type Stretch struct {
	// FillID is the full fill that closes the stretch.
	FillID   string  `json:"fillId"`
	Date     string  `json:"date"`
	Unit     string  `json:"unit"`
	Distance float64 `json:"distance"`
	Quantity float64 `json:"quantity"`
	// ConsumptionPer100 is litres or kWh per 100 distance units.
	ConsumptionPer100 float64 `json:"consumptionPer100"`
	AmountMinor       *int64  `json:"amountMinor"`
	// CostPerDistanceMinor is minor units per distance unit; nil when some amount is unknown.
	CostPerDistanceMinor *float64 `json:"costPerDistanceMinor"`
}

// Stretches is the consumption by the full-to-full method, chronological. Litres and kWh are counted apart (a plug-in
// hybrid has both). Nothing is said about the first full fill, about a fill after a gap or about an odometer that did
// not go up, and partial fills before the first full one are ignored.
func Stretches(fills []Fill) []Stretch {
	out := []Stretch{}
	for _, unit := range []string{"l", "kWh"} {
		var chain []Fill
		for _, f := range fills {
			if f.Unit == unit {
				chain = append(chain, f)
			}
		}
		slices.SortStableFunc(chain, func(a, b Fill) int {
			return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.Odometer, b.Odometer))
		})
		var anchor *Fill
		quantity, amount := 0.0, new(int64(0))
		for i := range chain {
			fill := &chain[i]
			if fill.MissedPrevious {
				anchor, quantity, amount = nil, 0, new(int64(0))
			}
			if anchor != nil {
				quantity += fill.Quantity
				if amount != nil && fill.AmountMinor != nil {
					amount = new(*amount + *fill.AmountMinor)
				} else {
					amount = nil
				}
			}
			if !fill.FullTank {
				continue
			}
			if anchor != nil {
				if distance := fill.Odometer - anchor.Odometer; distance > 0 {
					s := Stretch{FillID: fill.ID, Date: fill.Date, Unit: unit, Distance: distance, Quantity: quantity,
						ConsumptionPer100: quantity / distance * 100, AmountMinor: amount}
					if amount != nil {
						s.CostPerDistanceMinor = new(float64(*amount) / distance)
					}
					out = append(out, s)
				}
			}
			anchor, quantity, amount = fill, 0, new(int64(0))
		}
	}
	slices.SortStableFunc(out, func(a, b Stretch) int { return cmp.Compare(a.Date, b.Date) })
	return out
}

// PricePerUnit is the price of a unit of what was filled, in minor units (a rate, not an amount); nil without an amount.
func PricePerUnit(amountMinor *int64, quantity float64) *float64 {
	if amountMinor == nil || quantity <= 0 {
		return nil
	}
	return new(float64(*amountMinor) / quantity)
}

// AverageConsumption is the quantity over the distance of all stretches together, per 100: long stretches weigh more
// than short ones. Nil without a stretch.
func AverageConsumption(stretches []Stretch) *float64 {
	var distance, quantity float64
	for _, s := range stretches {
		distance += s.Distance
		quantity += s.Quantity
	}
	if distance <= 0 {
		return nil
	}
	return new(quantity / distance * 100)
}
