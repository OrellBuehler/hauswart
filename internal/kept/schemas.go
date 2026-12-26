package kept

import (
	"time"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// The answers of the Kept API. Unknown fields are dropped; a value outside the documented shape fails the whole answer.

type me struct {
	DefaultCurrency string `json:"defaultCurrency"`
	Token           struct {
		Scopes      []string  `json:"scopes"`
		CategoryIDs *[]string `json:"categoryIds"`
	} `json:"token"`
}

type bill struct {
	ID              string  `json:"id"`
	Kind            string  `json:"kind"`
	CreditorName    *string `json:"creditorName"`
	Amount          *int64  `json:"amount"`
	Currency        string  `json:"currency"`
	IssueDate       *string `json:"issueDate"`
	DueDate         *string `json:"dueDate"`
	InvoiceNumber   *string `json:"invoiceNumber"`
	Status          string  `json:"status"`
	Overdue         bool    `json:"overdue"`
	RemainingAmount *int64  `json:"remainingAmount"`
	LastPaymentDate *string `json:"lastPaymentDate"`
	URL             string  `json:"url"`
	UpdatedAt       string  `json:"updatedAt"`
}

type transaction struct {
	ID               string   `json:"id"`
	BookingDate      string   `json:"bookingDate"`
	Amount           int64    `json:"amount"`
	Currency         string   `json:"currency"`
	CounterpartyName *string  `json:"counterpartyName"`
	Description      *string  `json:"description"`
	CategoryID       *string  `json:"categoryId"`
	BillIDs          []string `json:"billIds"`
	URL              string   `json:"url"`
	UpdatedAt        string   `json:"updatedAt"`
}

type category struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	ParentID *string `json:"parentId"`
	Kind     string  `json:"kind"`
}

type account struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Currency string `json:"currency"`
	Type     string `json:"type"`
	Archived bool   `json:"archived"`
}

type link struct {
	ID         string `json:"id"`
	EntityType string `json:"entityType"`
	EntityID   string `json:"entityId"`
}

type page[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"nextCursor"`
}

func object(fields ...schema.Field) *schema.S { return &schema.S{K: schema.Object, Fields: fields} }
func field(name string, s *schema.S) schema.Field {
	return schema.Field{Name: name, S: s}
}
func nullable(s *schema.S) *schema.S { return &schema.S{K: schema.Nullable, Elem: s} }
func array(s *schema.S) *schema.S    { return &schema.S{K: schema.Array, Elem: s} }
func str(checks ...schema.Check) *schema.S {
	return &schema.S{K: schema.String, Checks: checks}
}

func oneOf(values ...string) *schema.S {
	s := &schema.S{K: schema.Enum}
	for _, v := range values {
		s.Values = append(s.Values, v)
	}
	return s
}

func that(test func(string) bool) schema.Check {
	return schema.Check{Op: schema.OpRefine, Test: func(v any) bool { return test(v.(string)) }}
}

func minLen(n int) schema.Check { return schema.Check{Op: schema.OpMinLen, N: float64(n)} }
func maxLen(n int) schema.Check { return schema.Check{Op: schema.OpMaxLen, N: float64(n)} }

func isInstant(s string) bool {
	_, err := time.Parse(time.RFC3339Nano, s)
	return err == nil
}

// Only http(s) ever reaches a link in hauswart: a `javascript:` URL from a server must not pass.
func isWebURL(s string) bool {
	u, ok := netguard.ParseURL(s)
	return ok && (u.Scheme == "http" || u.Scheme == "https") && (u.User == nil || u.User.String() == "")
}

var (
	anyText      = str()
	idText       = str(minLen(1), maxLen(128))
	dateText     = str(that(dates.IsValid))
	instantText  = str(that(isInstant))
	currencyText = str(schema.Check{Op: schema.OpRegex, Re: `^[A-Z]{3}$`})
	webText      = str(maxLen(2048), that(isWebURL))
	integer      = &schema.S{K: schema.Num, Checks: []schema.Check{{Op: schema.OpInt}}}
	boolean      = &schema.S{K: schema.Bool}

	meSchema = object(
		field("id", idText), field("username", anyText), field("displayName", nullable(anyText)), field("locale", anyText),
		field("defaultCurrency", currencyText),
		field("token", object(field("scopes", array(anyText)), field("categoryIds", nullable(array(idText))))),
	)
	billSchema = object(
		field("id", idText), field("kind", oneOf("invoice", "credit_note")), field("creditorName", nullable(anyText)),
		field("amount", nullable(&schema.S{K: schema.Num, Checks: []schema.Check{{Op: schema.OpInt}, {Op: schema.OpGTE}}})),
		field("currency", currencyText), field("issueDate", nullable(dateText)), field("dueDate", nullable(dateText)),
		field("invoiceNumber", nullable(anyText)),
		field("status", oneOf("open", "partially_paid", "paid", "overpaid", "credit_due", "cancelled")),
		field("overdue", boolean), field("paidAmount", integer), field("remainingAmount", nullable(integer)),
		field("lastPaymentDate", nullable(dateText)), field("notes", nullable(anyText)), field("url", webText),
		field("updatedAt", instantText),
	)
	transactionSchema = object(
		field("id", idText), field("accountId", idText), field("bookingDate", dateText), field("amount", integer),
		field("currency", currencyText), field("counterpartyName", nullable(anyText)), field("description", nullable(anyText)),
		field("categoryId", nullable(idText)), field("billIds", array(idText)), field("url", webText),
		field("updatedAt", instantText),
	)
	categorySchema = object(
		field("id", idText), field("name", anyText), field("parentId", nullable(idText)),
		field("kind", oneOf("expense", "income")), field("color", nullable(anyText)), field("updatedAt", instantText),
	)
	accountSchema = object(
		field("id", idText), field("name", anyText), field("currency", currencyText),
		field("type", oneOf("current", "savings", "credit_card", "investment", "pension", "pillar_3a", "cash", "other")),
		field("archived", boolean), field("updatedAt", instantText),
	)
	linkSchema = object(
		field("id", idText), field("entityType", oneOf("bill", "transaction")), field("entityId", idText),
		field("source", anyText), field("label", anyText), field("url", webText), field("createdAt", instantText),
	)
)

func pageSchema(item *schema.S) *schema.S {
	return object(field("items", array(item)), field("nextCursor", nullable(str(minLen(1), maxLen(512)))))
}
