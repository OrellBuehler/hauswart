package money

import (
	"cmp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// Ledger is who paid what and who bears what over any set of entries and payments. The year summary and the running
// balances both count this way, so the numbers cannot drift apart. All amounts are in the household currency.
type Ledger struct {
	Paid, Share, Sent, Received map[string]int64
	// Unassigned counts split entries without a payer: they cannot be settled until somebody is named.
	Unassigned int64
}

func NewLedger() *Ledger {
	return &Ledger{Paid: map[string]int64{}, Share: map[string]int64{}, Sent: map[string]int64{}, Received: map[string]int64{}}
}

// Entry is what the ledger needs to know of a cost entry. HouseholdMinor is what the entry comes to in the household
// currency when it is in another one, nil when AmountMinor already is.
type Entry struct {
	AmountMinor    int64   `json:"amountMinor"`
	SplitMode      string  `json:"splitMode"`
	PaidByUserID   *string `json:"paidByUserId"`
	HouseholdMinor *int64  `json:"householdMinor"`
}

func (e Entry) total() int64 {
	if e.HouseholdMinor != nil {
		return *e.HouseholdMinor
	}
	return e.AmountMinor
}

// ConvertParts divides target among people in proportion to the size of their weights: this is how each person's part
// in the currency of an entry becomes one in the household currency without losing a cent.
func ConvertParts(weights []int64, target int64) []int64 {
	if len(weights) == 0 {
		return []int64{}
	}
	sizes := make([]int64, len(weights))
	for i, w := range weights {
		sizes[i] = max(w, -w)
	}
	return Allocate(target, sizes)
}

// HouseholdParts is AmountsFor in the household currency.
func HouseholdParts(e Entry, shares []Share) []Part {
	parts := AmountsFor(e.AmountMinor, shares)
	if e.HouseholdMinor == nil {
		return parts
	}
	weights := make([]int64, len(parts))
	for i, p := range parts {
		weights[i] = p.AmountMinor
	}
	for i, amount := range ConvertParts(weights, *e.HouseholdMinor) {
		parts[i].AmountMinor = amount
	}
	return parts
}

// Book adds one entry: each payer paid what they paid, each share bears its part. An entry that is not split is
// nobody's business; a split one without a payer is only counted.
func (l *Ledger) Book(e Entry, shares []Share, payerRows []PersonAmount) {
	if e.SplitMode == contract.CostSplitModeNone || len(shares) == 0 {
		return
	}
	paying := PayersOf(e.AmountMinor, e.PaidByUserID, payerRows)
	if len(paying) == 0 {
		l.Unassigned++
		return
	}
	if len(paying) == 1 {
		l.Paid[paying[0].UserID] += e.total()
	} else {
		weights := make([]int64, len(paying))
		for i, p := range paying {
			weights[i] = p.AmountMinor
		}
		for i, paid := range Allocate(e.total(), weights) {
			l.Paid[paying[i].UserID] += paid
		}
	}
	for _, p := range HouseholdParts(e, shares) {
		l.Share[p.UserID] += p.AmountMinor
	}
}

// BookPayment adds a payment between two people: it moves the balances, it is not a cost.
func (l *Ledger) BookPayment(from, to string, amount int64) {
	l.Sent[from] += amount
	l.Received[to] += amount
}

// Involves says whether anything of the person is in the ledger.
func (l *Ledger) Involves(id string) bool {
	_, paid := l.Paid[id]
	_, share := l.Share[id]
	_, sent := l.Sent[id]
	_, received := l.Received[id]
	return paid || share || sent || received
}

// HouseholdSpend is what an entry costs the household: all of it, except in a group book, where the people outside the
// household bear their parts themselves.
func HouseholdSpend(e Entry, shares []Share, group bool) int64 {
	if !group || e.SplitMode == contract.CostSplitModeNone || len(shares) == 0 {
		return e.total()
	}
	sum := int64(0)
	for _, p := range HouseholdParts(e, shares) {
		if !p.Outside {
			sum += p.AmountMinor
		}
	}
	return sum
}

// Named is a person a balance is listed for.
type Named struct {
	ID      string  `json:"id"`
	Name    *string `json:"name"`
	Outside bool    `json:"outside,omitzero"`
}

// Balance is where a person stands: paid - share + sent - received, positive when the others owe them.
type Balance struct {
	UserID        string  `json:"userId"`
	UserName      *string `json:"userName"`
	Outside       bool    `json:"outside,omitzero"`
	PaidMinor     int64   `json:"paidMinor"`
	ShareMinor    int64   `json:"shareMinor"`
	SentMinor     int64   `json:"sentMinor"`
	ReceivedMinor int64   `json:"receivedMinor"`
	BalanceMinor  int64   `json:"balanceMinor"`
}

// Balances is one row per person, by name. The balances of one currency add up to zero.
func (l *Ledger) Balances(people []Named) []Balance {
	out := make([]Balance, len(people))
	for i, p := range people {
		b := Balance{UserID: p.ID, UserName: p.Name, Outside: p.Outside,
			PaidMinor: l.Paid[p.ID], ShareMinor: l.Share[p.ID], SentMinor: l.Sent[p.ID], ReceivedMinor: l.Received[p.ID]}
		b.BalanceMinor = b.PaidMinor - b.ShareMinor + b.SentMinor - b.ReceivedMinor
		out[i] = b
	}
	name := func(b Balance) string {
		if b.UserName == nil {
			return ""
		}
		return *b.UserName
	}
	slices.SortStableFunc(out, func(a, b Balance) int {
		return cmp.Or(collate.Compare(name(a), name(b)), strings.Compare(a.UserID, b.UserID))
	})
	return out
}

// Transfer is a payment that would square a part of the balances.
type Transfer struct {
	FromUserID  string `json:"fromUserId"`
	ToUserID    string `json:"toUserId"`
	AmountMinor int64  `json:"amountMinor"`
}

// Settle is the payments that square the balances: the largest debtor pays the largest creditor until nothing is left.
func Settle(balances []Balance) []Transfer {
	type side struct {
		id   string
		left int64
	}
	var debtors, creditors []side
	for _, b := range balances {
		switch {
		case b.BalanceMinor < 0:
			debtors = append(debtors, side{b.UserID, -b.BalanceMinor})
		case b.BalanceMinor > 0:
			creditors = append(creditors, side{b.UserID, b.BalanceMinor})
		}
	}
	for _, sides := range [][]side{debtors, creditors} {
		slices.SortStableFunc(sides, func(a, b side) int {
			return cmp.Or(cmp.Compare(b.left, a.left), strings.Compare(a.id, b.id))
		})
	}
	out := []Transfer{}
	for d, c := 0, 0; d < len(debtors) && c < len(creditors); {
		pay := min(debtors[d].left, creditors[c].left)
		out = append(out, Transfer{debtors[d].id, creditors[c].id, pay})
		debtors[d].left -= pay
		creditors[c].left -= pay
		if debtors[d].left == 0 {
			d++
		}
		if creditors[c].left == 0 {
			c++
		}
	}
	return out
}

// MayRecordPayment is who may record, change or delete a payment: the person who receives it, any member when the
// receiver is outside the household (nobody else could confirm it), and an administrator.
func MayRecordPayment(callerID, role, receiverID string, outside bool) bool {
	return role == contract.UserRoleAdmin || outside || receiverID == callerID
}
