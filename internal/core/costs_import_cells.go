package core

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/sheet"
)

// Amounts while a sheet is read are counted in fine units, 1/10000 of a minor unit, so that values with more decimals
// than the currency has (Splitwise writes 33.333333) stay exact enough to be weights; they become minor units by largest
// remainder or by rounding, never through a float sum.
const (
	importFine       = 10_000
	importFineDigits = 4
	// importValueChars is the longest text that is ever an amount or a date; longer is refused before any pattern.
	importValueChars = 64
	// maxSafeInteger is the largest integer JavaScript counts exactly.
	maxSafeInteger = 1<<53 - 1
)

// plainDecimal is a number as plain decimal text with at most 15 significant digits: 19.989999999999998 is "19.99".
func plainDecimal(value float64) string {
	rounded, err := strconv.ParseFloat(strconv.FormatFloat(value, 'e', 14, 64), 64)
	if err != nil || rounded == 0 {
		rounded = 0
	}
	return strconv.FormatFloat(rounded, 'f', -1, 64)
}

var decimalRE = regexp.MustCompile(`^([+-])?(\d*)(?:\.(\d*))?$`)

// fineOfDecimal reads a plain decimal in fine units of a currency with exponent decimals, rounded half away from zero
// beyond the fine precision; false when it is too large to count exactly.
func fineOfDecimal(text string, exponent int) (int64, bool) {
	m := decimalRE.FindStringSubmatch(text)
	if m == nil || m[2] == "" && m[3] == "" {
		return 0, false
	}
	whole, fraction := strings.TrimLeft(m[2], "0"), m[3]
	scale := exponent + importFineDigits
	padded := fraction + strings.Repeat("0", max(0, scale+1-len(fraction)))
	digits := strings.TrimLeft(whole+padded[:scale], "0")
	if len(digits) > 16 {
		return 0, false
	}
	fine, err := strconv.ParseInt("0"+digits, 10, 64)
	if err != nil {
		return 0, false
	}
	if padded[scale] >= '5' {
		fine++
	}
	if fine > maxSafeInteger {
		return 0, false
	}
	if m[1] == "-" {
		fine = -fine
	}
	return fine, true
}

// minorOfFine rounds fine units half away from zero to whole minor units.
func minorOfFine(fine int64) int64 {
	abs := max(fine, -fine)
	out := abs / importFine
	if (abs%importFine)*2 >= importFine {
		out++
	}
	if fine < 0 {
		return -out
	}
	return out
}

var currencySymbols = map[string]string{
	"€": "EUR", "$": "USD", "US$": "USD", "£": "GBP", "¥": "JPY", "FR.": "CHF", "FR": "CHF", "SFR.": "CHF", "SFR": "CHF",
}

// isoCurrencies are the codes JavaScript knows (`Intl.supportedValuesOf("currency")`), so "STK" of "12 Stk" is none.
var isoCurrencies = func() map[string]bool {
	out := map[string]bool{}
	for _, code := range strings.Fields(`ADP AED AFA AFN ALK ALL AMD ANG AOA AOK AON AOR ARA ARL ARM ARP ARS ATS AUD AWG
		AZM AZN BAD BAM BAN BBD BDT BEC BEF BEL BGL BGM BGN BGO BHD BIF BMD BND BOB BOL BOP BOV BRB BRC BRE BRL BRN BRR BRZ
		BSD BTN BUK BWP BYB BYN BYR BZD CAD CDF CHE CHF CHW CLE CLF CLP CNH CNX CNY COP COU CRC CSD CSK CUC CUP CVE CYP CZK
		DDM DEM DJF DKK DOP DZD ECS ECV EEK EGP ERN ESA ESB ESP ETB EUR FIM FJD FKP FRF GBP GEK GEL GHC GHS GIP GMD GNF GNS
		GQE GRD GTQ GWE GWP GYD HKD HNL HRD HRK HTG HUF IDR IEP ILP ILR ILS INR IQD IRR ISJ ISK ITL JMD JOD JPY KES KGS KHR
		KMF KPW KRH KRO KRW KWD KYD KZT LAK LBP LKR LRD LSL LTL LTT LUC LUF LUL LVL LVR LYD MAD MAF MCF MDC MDL MGA MGF MKD
		MKN MLF MMK MNT MOP MRO MRU MTL MTP MUR MVP MVR MWK MXN MXP MXV MYR MZE MZM MZN NAD NGN NIC NIO NLG NOK NPR NZD OMR
		PAB PEI PEN PES PGK PHP PKR PLN PLZ PTE PYG QAR RHD ROL RON RSD RUB RUR RWF SAR SBD SCR SDD SDG SDP SEK SGD SHP SIT
		SKK SLE SLL SOS SRD SRG SSP STD STN SUR SVC SYP SZL THB TJR TJS TMM TMT TND TOP TPE TRL TRY TTD TWD TZS UAH UAK UGS
		UGX USD USN USS UYI UYP UYU UYW UZS VEB VED VEF VES VND VNN VUV WST XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XEU XFO
		XFU XOF XPD XPF XPT XRE XSU XTS XUA XXX YDD YER YUD YUM YUN YUR ZAL ZAR ZMK ZMW ZRN ZRZ ZWD ZWG ZWL ZWR`) {
		out[code] = true
	}
	return out
}()

// currencyOf is a symbol or name first ("SFr" is CHF, not "SFR"), then a real ISO 4217 code; "" for anything else.
func currencyOf(token string) string {
	upper := strings.ToUpper(token)
	if symbol, ok := currencySymbols[upper]; ok {
		return symbol
	}
	if isoCurrencies[upper] {
		return upper
	}
	return ""
}

// currencyOfText reads a currency column: a code or `€`, `$`, `£`, `¥`, `Fr.`, `SFr`; "" otherwise.
func currencyOfText(text string) string {
	trimmed := js.Trim(text)
	if js.Len(trimmed) > 8 {
		return ""
	}
	return currencyOf(trimmed)
}

// spaceClass is what JavaScript's `\s` matches.
const spaceClass = `[\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`

var (
	// The forms a currency takes before an amount, in the order they are tried.
	currencyPrefixes = []*regexp.Regexp{
		regexp.MustCompile(`^[A-Za-z]{3}\.`), regexp.MustCompile(`^[A-Za-z]{2}\.`), regexp.MustCompile(`^[A-Za-z]\.`),
		regexp.MustCompile(`^[A-Za-z]{3}\$`), regexp.MustCompile(`^[A-Za-z]{3}`), regexp.MustCompile(`^[A-Za-z]{2}\$`),
		regexp.MustCompile(`^[A-Za-z]{2}`), regexp.MustCompile(`^[€$£¥]`),
	}
	afterPrefix    = regexp.MustCompile(`^(?:` + spaceClass + `|[\d+\-−(.,])`)
	currencySuffix = regexp.MustCompile(`(?:^|[^A-Za-z])([A-Za-z]{2,3}\.?)$|([€$£¥])$`)
	beforeSuffix   = regexp.MustCompile(`(?:` + spaceClass + `|[\d.,)])$`)
	grouping       = regexp.MustCompile(spaceClass + `|['’]`)
	amountDigits   = regexp.MustCompile(`^[\d.,]+$`)
)

type amountText struct {
	ok, ambiguous bool
	// decimal has "." as the point and no grouping, signed.
	decimal, currency string
	percent           bool
}

// readAmountText reads a text amount: `1'234.50`, `1 234,50`, `1.234,50`, `-12.50`, `(12.50)`, `12.50-`, `CHF 12.50`,
// `12,50 €`, `50 %`. One "." or "," before exactly three digits (`1.234`) reads both ways: separator decides ("." or
// ",", "" for none), else it is ambiguous.
func readAmountText(input, separator string) (out amountText) {
	text := js.Trim(input)
	if js.Len(text) > importValueChars {
		return out
	}
	negative := false
	if len(text) > 1 && text[0] == '(' && text[len(text)-1] == ')' {
		negative, text = true, js.Trim(text[1:len(text)-1])
	}
	for _, form := range currencyPrefixes {
		token := form.FindString(text)
		if token == "" || !afterPrefix.MatchString(text[len(token):]) {
			continue
		}
		if code := currencyOf(token); code != "" {
			out.currency, text = code, strings.TrimLeftFunc(text[len(token):], isJSSpace)
		}
		break
	}
	if m := currencySuffix.FindStringSubmatch(text); m != nil && out.currency == "" {
		token := m[1] + m[2]
		rest := text[:len(text)-len(token)]
		if code := currencyOf(token); code != "" && beforeSuffix.MatchString(rest) {
			out.currency, text = code, rest
		}
	}
	text = js.Trim(text)
	if rest, ok := strings.CutSuffix(text, "%"); ok {
		out.percent, text = true, js.Trim(rest)
	}
	minus := func(r rune) bool { return r == '-' || r == '−' }
	first, firstSize := utf8.DecodeRuneInString(text)
	last, lastSize := utf8.DecodeLastRuneInString(text)
	switch {
	case minus(first):
		negative, text = !negative, js.Trim(text[firstSize:])
	case first == '+':
		text = js.Trim(text[firstSize:])
	case minus(last):
		negative, text = !negative, js.Trim(text[:len(text)-lastSize])
	}
	text = grouping.ReplaceAllString(text, "")
	if !amountDigits.MatchString(text) || !strings.ContainsAny(text, "0123456789") {
		return amountText{}
	}
	dots, commas := strings.Count(text, "."), strings.Count(text, ",")
	point := ""
	switch {
	case dots > 0 && commas > 0:
		point = ","
		if strings.LastIndex(text, ".") > strings.LastIndex(text, ",") {
			point = "."
		}
	case dots+commas == 1:
		mark := ","
		if dots == 1 {
			mark = "."
		}
		whole, fraction, _ := strings.Cut(text, mark)
		if len(fraction) == 3 && len(whole) >= 1 && len(whole) <= 3 && whole != "0" {
			if separator == "" {
				return amountText{ambiguous: true}
			}
			if separator == mark {
				point = mark
			}
		} else {
			point = mark
		}
	}
	group := ","
	if point == "," || point == "" && dots > 0 {
		group = "."
	}
	parts := []string{text}
	if point != "" {
		parts = strings.Split(text, point)
	}
	if len(parts) > 2 {
		return amountText{}
	}
	// Grouping separators stand between groups of three digits.
	groups := strings.Split(parts[0], group)
	if len(groups) > 1 {
		if groups[0] == "" {
			return amountText{}
		}
		for _, g := range groups[1:] {
			if len(g) != 3 {
				return amountText{}
			}
		}
	}
	whole, fraction := strings.Join(groups, ""), ""
	if len(parts) == 2 {
		fraction = parts[1]
	}
	if strings.ContainsAny(fraction, ".,") {
		return amountText{}
	}
	out.decimal = whole
	if out.decimal == "" {
		out.decimal = "0"
	}
	if negative {
		out.decimal = "-" + out.decimal
	}
	if fraction != "" {
		out.decimal += "." + fraction
	}
	out.ok = true
	return out
}

var lastSeparator = regexp.MustCompile(`(\d)([.,])(\d+)\D*$`)

// columnDecimalSeparator is the separator the text amounts of a column use, judged from those that read one way only
// (`12,50`, `1.234,5`, `12.5`): "" when none decides or they disagree.
func columnDecimalSeparator(texts []string) string {
	dot, comma := 0, 0
	for _, raw := range texts {
		if js.Len(raw) > importValueChars {
			continue
		}
		text := grouping.ReplaceAllString(raw, "")
		m := lastSeparator.FindStringSubmatch(text)
		if m == nil {
			continue
		}
		if len(m[3]) == 3 && !(strings.Contains(text, ".") && strings.Contains(text, ",")) {
			continue
		}
		if m[2] == "." {
			dot++
		} else {
			comma++
		}
	}
	switch {
	case dot > 0 && comma == 0:
		return "."
	case comma > 0 && dot == 0:
		return ","
	}
	return ""
}

type importAmount struct {
	ok, ambiguous bool
	fine          int64
	currency      string
	percent       bool
}

// amountOfCell is a cell as an amount in fine units of a currency with exponent decimals; false for an empty cell.
func amountOfCell(cell sheet.Cell, exponent int, separator string) (importAmount, bool) {
	var out importAmount
	switch cell.Kind {
	case sheet.Empty:
		return out, false
	case sheet.Number:
		out.fine, out.ok = fineOfDecimal(plainDecimal(cell.Num), exponent)
	case sheet.Percent:
		out.fine, out.ok = fineOfDecimal(plainDecimal(cell.Num*100), exponent)
		out.percent = out.ok
	case sheet.Text:
		read := readAmountText(cell.Text, separator)
		if !read.ok {
			out.ambiguous = read.ambiguous
			return out, true
		}
		out.fine, out.ok = fineOfDecimal(read.decimal, exponent)
		if out.ok {
			out.currency, out.percent = read.currency, read.percent
		}
	}
	return out, true
}

// serialToDate is the date of a spreadsheet serial by integer day math, "" for none: the 1900 system counts from
// 1899-12-30 (Excel's 1900 leap day makes serials below 61 wrong), the 1904 system from 1904-01-01.
func serialToDate(serial float64, date1904 bool) string {
	day := math.Floor(serial)
	epoch, last := "1899-12-30", 2_958_465.0
	if date1904 {
		// The same last day, 9999-12-31: TypeScript throws beyond it.
		epoch, last = "1904-01-01", 2_957_003
	}
	// Written so that NaN is refused too.
	if !(day >= 0 && day <= last) || !date1904 && day < 61 {
		return ""
	}
	return dates.FromDayNumber(int(day) + dates.DayNumber(epoch))
}

var monthNames = map[string]int{
	"jan": 1, "januar": 1, "january": 1, "jän": 1, "jänner": 1, "feb": 2, "februar": 2, "february": 2, "mär": 3, "märz": 3,
	"maerz": 3, "mrz": 3, "mar": 3, "march": 3, "apr": 4, "april": 4, "mai": 5, "may": 5, "jun": 6, "juni": 6, "june": 6,
	"jul": 7, "juli": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9, "okt": 10, "oct": 10,
	"oktober": 10, "october": 10, "nov": 11, "november": 11, "dez": 12, "dec": 12, "dezember": 12, "december": 12,
}

// dateOfParts is the date of a year, month and day written as digits, "" when there is none. A two-digit year below 70
// is 20xx.
func dateOfParts(year string, month, day int) string {
	y, err := strconv.Atoi(year)
	if err != nil {
		return ""
	}
	if len(year) <= 2 {
		y += 1900
		if y < 1970 {
			y += 100
		}
	}
	if y < 1000 || y > 9999 || month < 1 || month > 12 || day < 1 || day > dates.DaysInMonth(y, month) {
		return ""
	}
	return dates.Format(y, month, day)
}

// timeOfDate is an optional time after a date: ` 14:30`, `T14:30:00Z`, `, 2:30 PM`.
const timeOfDate = `(?:[ T,]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?` + spaceClass + `*(?:[ap]\.?m\.?|z|[+-]\d{2}:?\d{2})?)?`

var (
	isoDateRE   = regexp.MustCompile(`(?i)^(\d{4})[-./](\d{1,2})[-./](\d{1,2})` + timeOfDate + `$`)
	dottedRE    = regexp.MustCompile(`(?i)^(\d{1,2})\.` + spaceClass + `?(\d{1,2})\.` + spaceClass + `?(\d{4}|\d{2})\.?` + timeOfDate + `$`)
	slashedRE   = regexp.MustCompile(`(?i)^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})` + timeOfDate + `$`)
	dayMonthRE  = regexp.MustCompile(`(?i)^(\d{1,2})\.?` + spaceClass + `*([a-zäöü]+)\.?,?` + spaceClass + `*(\d{4}|\d{2})` + timeOfDate + `$`)
	monthDayRE  = regexp.MustCompile(`(?i)^([a-zäöü]+)\.?` + spaceClass + `+(\d{1,2})(?:st|nd|rd|th)?,?` + spaceClass + `+(\d{4})` + timeOfDate + `$`)
	compactDate = regexp.MustCompile(`^(\d{4})(\d{2})(\d{2})$`)
)

type textDate struct {
	// kind is date, ambiguous (day and month both 12 or less in a format that reads either way) or invalid.
	kind, date string
	// dmy and mdy are the two readings of an ambiguous date, "" where there is none.
	dmy, mdy string
}

func datedAs(date string) textDate {
	if date == "" {
		return textDate{kind: "invalid"}
	}
	return textDate{kind: "date", date: date}
}

func atoi(digits string) int {
	n, _ := strconv.Atoi(digits)
	return n
}

// readTextDate reads a date written as text by explicit formats only. Dots mean day first; slashes and dashes read both
// ways unless one part is above 12, and order ("dmy", "mdy", "") decides the rest.
func readTextDate(input, order string) textDate {
	text := strings.ToLower(js.Trim(input))
	if js.Len(text) > importValueChars {
		return textDate{kind: "invalid"}
	}
	if m := isoDateRE.FindStringSubmatch(text); m != nil {
		return datedAs(dateOfParts(m[1], atoi(m[2]), atoi(m[3])))
	}
	if m := compactDate.FindStringSubmatch(text); m != nil {
		return datedAs(dateOfParts(m[1], atoi(m[2]), atoi(m[3])))
	}
	if m := dottedRE.FindStringSubmatch(text); m != nil {
		return datedAs(dateOfParts(m[3], atoi(m[2]), atoi(m[1])))
	}
	if m := slashedRE.FindStringSubmatch(text); m != nil {
		a, b := atoi(m[1]), atoi(m[2])
		dmy, mdy := dateOfParts(m[3], b, a), dateOfParts(m[3], a, b)
		switch {
		case a > 12, a == b:
			return datedAs(dmy)
		case b > 12:
			return datedAs(mdy)
		case order == "mdy":
			return datedAs(mdy)
		case order == "dmy":
			return datedAs(dmy)
		}
		return textDate{kind: "ambiguous", dmy: dmy, mdy: mdy}
	}
	if m := dayMonthRE.FindStringSubmatch(text); m != nil {
		if month, ok := monthNames[m[2]]; ok {
			return datedAs(dateOfParts(m[3], month, atoi(m[1])))
		}
	}
	if m := monthDayRE.FindStringSubmatch(text); m != nil {
		if month, ok := monthNames[m[1]]; ok {
			return datedAs(dateOfParts(m[3], month, atoi(m[2])))
		}
	}
	return textDate{kind: "invalid"}
}

// columnDateOrder is the order the slashed text dates of a column follow, from those that read one way only.
func columnDateOrder(texts []string) string {
	dmy, mdy := 0, 0
	for _, raw := range texts {
		if js.Len(raw) > importValueChars {
			continue
		}
		m := slashedRE.FindStringSubmatch(strings.ToLower(js.Trim(raw)))
		switch {
		case m == nil:
		case atoi(m[1]) > 12:
			dmy++
		case atoi(m[2]) > 12:
			mdy++
		}
	}
	switch {
	case dmy > 0 && mdy == 0:
		return "dmy"
	case mdy > 0 && dmy == 0:
		return "mdy"
	}
	return ""
}

// importDate is a cell read as a date: the date, or the row code that says why there is none.
type importDate struct{ date, code string }

// dateOfCell reads a serial the workbook formats as a date, text, an 8-digit number (`20240315`) or a bare serial
// number; false for an empty cell. Plausible is 1990 (the first year the cost reports take) to a year after today.
func dateOfCell(cell sheet.Cell, date1904 bool, order, today string) (importDate, bool) {
	date := ""
	switch cell.Kind {
	case sheet.Empty:
		return importDate{}, false
	case sheet.Serial:
		date = serialToDate(cell.Num, date1904)
	case sheet.Number:
		if m := compactDate.FindStringSubmatch(js.String(cell.Num)); m != nil {
			date = dateOfParts(m[1], atoi(m[2]), atoi(m[3]))
		} else {
			date = serialToDate(cell.Num, date1904)
		}
	case sheet.Text:
		read := readTextDate(cell.Text, order)
		if read.kind == "ambiguous" {
			return importDate{code: "date_ambiguous"}, true
		}
		date = read.date
	}
	switch {
	case date == "":
		return importDate{code: "invalid_date"}, true
	case date < "1990-01-01" || date > dates.AddDays(today, 366):
		return importDate{code: "date_out_of_range"}, true
	}
	return importDate{date: date}, true
}

// textOfCell is a cell as text: trimmed, numbers as plain decimals, dates as YYYY-MM-DD; "" when empty.
func textOfCell(cell sheet.Cell, date1904 bool) string {
	switch cell.Kind {
	case sheet.Text:
		return js.Trim(cell.Text)
	case sheet.Number:
		return plainDecimal(cell.Num)
	case sheet.Bool:
		return strconv.FormatBool(cell.Num != 0)
	case sheet.Serial:
		if date := serialToDate(cell.Num, date1904); date != "" {
			return date
		}
		return plainDecimal(cell.Num)
	case sheet.Percent:
		return plainDecimal(cell.Num*100) + "%"
	}
	return ""
}

var yesNo = map[string]bool{
	"true": true, "1": true, "ja": true, "yes": true, "wahr": true, "x": true, "y": true, "j": true,
	"false": false, "0": false, "nein": false, "no": false, "falsch": false, "n": false, "-": false,
}

// booleanOfCell is a cell as yes or no; value is nil for an empty cell, and ok false when it is neither.
func booleanOfCell(cell sheet.Cell) (value *bool, ok bool) {
	switch cell.Kind {
	case sheet.Empty:
		return nil, true
	case sheet.Bool:
		return new(cell.Num != 0), true
	case sheet.Number:
		if cell.Num == 0 || cell.Num == 1 {
			return new(cell.Num == 1), true
		}
	case sheet.Text:
		if v, known := yesNo[strings.ToLower(js.Trim(cell.Text))]; known {
			return &v, true
		}
	}
	return nil, false
}
