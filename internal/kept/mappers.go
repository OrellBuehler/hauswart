package kept

import (
	"slices"
	"strings"
)

// Longest text an offer carries: the title and name limit.
const maxText = 200

// clean is a text on one line, "" for none.
func clean(value *string) string {
	if value == nil {
		return ""
	}
	return strings.Join(strings.Fields(*value), " ")
}

func clip(text string) string {
	if chars := []rune(text); len(chars) > maxText {
		return string(chars[:maxText-1]) + "…"
	}
	return text
}

// taskStatusOf is the state of a bill's task. A credit note is something to receive, never to pay, so it is paid; so is
// an invoice that was overpaid and awaits its refund.
func taskStatusOf(b bill) string {
	switch {
	case b.Status == "cancelled":
		return "cancelled"
	case b.Kind == "credit_note", b.Status == "paid", b.Status == "overpaid", b.Status == "credit_due":
		return "paid"
	case b.Overdue:
		return "overdue"
	}
	return "open"
}

// billTitle is `Creditor: invoice number`; `?` when the creditor is unknown.
func billTitle(b bill) string {
	creditor := clean(b.CreditorName)
	if creditor == "" {
		creditor = "?"
	}
	if number := clean(b.InvoiceNumber); number != "" {
		creditor += ": " + number
	}
	return clip(creditor)
}

type costSeed struct {
	ExternalRef string   `json:"externalRef"`
	Date        string   `json:"date"`
	AmountMinor int64    `json:"amountMinor"` // expenses are positive, refunds negative
	Currency    string   `json:"currency"`
	Payee       *string  `json:"payee"`
	Description *string  `json:"description"`
	Category    string   `json:"category"`
	BillIDs     []string `json:"billIds"`
	URL         string   `json:"url"`
}

func nonEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// transactionToCostSeed is a transaction as a cost, nil when its category is not mapped.
func transactionToCostSeed(tx transaction, categoryMap map[string]string) *costSeed {
	if tx.CategoryID == nil {
		return nil
	}
	category, mapped := categoryMap[*tx.CategoryID]
	if !mapped {
		return nil
	}
	return &costSeed{ExternalRef: tx.ID, Date: tx.BookingDate, AmountMinor: -tx.Amount, Currency: tx.Currency,
		Payee: nonEmpty(clean(tx.CounterpartyName)), Description: nonEmpty(clean(tx.Description)), Category: category,
		BillIDs: tx.BillIDs, URL: tx.URL}
}

// CHF 100: what a purchase is worth an inventory entry from.
const assetMinPrice = 10_000

type assetSuggestion struct {
	ExternalRef  string `json:"externalRef"`
	Name         string `json:"name"`
	PurchaseDate string `json:"purchaseDate"`
	PriceMinor   int64  `json:"priceMinor"` // always positive
	Currency     string `json:"currency"`
	URL          string `json:"url"`
}

// transactionToAssetSuggestion is a payment that may have bought a device or furniture: at least minPrice going out, in
// one of the categories the household treats as purchases.
func transactionToAssetSuggestion(tx transaction, purchaseCategoryIDs []string, minPrice int64) *assetSuggestion {
	if tx.CategoryID == nil || !slices.Contains(purchaseCategoryIDs, *tx.CategoryID) || tx.Amount >= 0 || -tx.Amount < minPrice {
		return nil
	}
	name := clean(tx.Description)
	if name == "" {
		name = clean(tx.CounterpartyName)
	}
	if name == "" {
		return nil
	}
	return &assetSuggestion{ExternalRef: tx.ID, Name: clip(name), PurchaseDate: tx.BookingDate, PriceMinor: -tx.Amount,
		Currency: tx.Currency, URL: tx.URL}
}
