package sheet

import (
	"cmp"
	"maps"
	"regexp"
	"slices"
	"strings"
)

/*
 * Whether a number is a date or a percentage follows from its number format. The lookup is SheetJS's, with its quirks,
 * so that a workbook reads as it did.
 */

// builtinFormats are the number formats a workbook does not have to define.
var builtinFormats = map[int]string{
	0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?",
	13: "# ??/??", 14: "m/d/yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM",
	20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm", 37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)",
	39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0",
	48: "##0.0E+0", 49: "@", 56: `"上午/下午 "hh"時"mm"分"ss"秒 "`,
}

// badFormats are formats some writers get wrong, with what they mean.
var badFormats = map[string]string{"d.m": `d\.m`}

// The last id a format of the workbook is moved to when its own is larger, and the ids above which one can be taken.
const (
	lastFormatID  = 392
	firstFreeSlot = 60
)

type numberFormat struct {
	id   int
	code string
}

// kindsOf says how a number in each cell format is read; cellFormats holds the number format id of each.
func kindsOf(formats []numberFormat, cellFormats []int) []Kind {
	// named is what the styles call each id, table what a cell is shown with: they differ for badFormats.
	named, table := maps.Clone(builtinFormats), maps.Clone(builtinFormats)
	for _, f := range formats {
		code := joinPairs(decodeCodes(joinPairs(f.code), appendUnit))
		named[f.id] = code
		if f.id <= 0 {
			continue
		}
		id := f.id
		if id > lastFormatID {
			for id = lastFormatID; id > firstFreeSlot; id-- {
				if _, taken := named[id]; !taken {
					break
				}
			}
			named[id] = code
		}
		table[id] = cmp.Or(badFormats[code], code)
	}
	known := map[int]Kind{}
	kinds := make([]Kind, len(cellFormats))
	for i, id := range cellFormats {
		kind, ok := known[id]
		if !ok {
			shown := id
			if id > lastFormatID {
				code, has := named[id]
				for other := lastFormatID; other > firstFreeSlot; other-- {
					if same, there := named[other]; there == has && same == code {
						shown = other
						break
					}
				}
			}
			kind = kindOfFormat(table[shown])
			known[id] = kind
		}
		kinds[i] = kind
	}
	return kinds
}

func kindOfFormat(format string) Kind {
	switch {
	case format != "General" && isDate(format):
		return Serial
	case strings.Contains(format, "%"):
		return Percent
	}
	return Number
}

var elapsedTime = regexp.MustCompile(`\[[HhMmSs\x{E0A}\x{E19}\x{E17}]*\]`)

// isDate is SheetJS's fmt_is_date: whether a number format shows a day or a time.
func isDate(format string) bool {
	f := []rune(format)
	at := func(i int) rune {
		if i < len(f) {
			return f[i]
		}
		return 0
	}
	starts := func(i int, word string) bool {
		return strings.ToUpper(string(f[i:min(len(f), i+len([]rune(word)))])) == word
	}
	// run moves past the characters after i that belong to it.
	run := func(i int, more func(int) bool) int {
		for i++; i < len(f) && more(i); i++ {
		}
		return i
	}
	for i := 0; i < len(f); {
		switch c := f[i]; c {
		case 'G':
			if i+7 <= len(f) && strings.EqualFold(string(f[i:i+7]), "general") {
				i += 6
			}
			i++
		case '"':
			i = run(i, func(i int) bool { return f[i] != '"' }) + 1
		case '\\', '_':
			i += 2
		case 'B', 'b', 'M', 'D', 'Y', 'H', 'S', 'E', 'm', 'd', 'y', 'h', 's', 'e', 'g':
			return true
		case 'A', 'a', '上':
			if starts(i, "A/P") || starts(i, "AM/PM") || starts(i, "上午/下午") {
				return true
			}
			i++
		case '[':
			end := len(f)
			if n := slices.Index(f[i+1:], ']'); n >= 0 {
				end = i + n + 2
			}
			if elapsedTime.MatchString(string(f[i:end])) {
				return true
			}
			i = end
		case '.', '0', '#':
			i = run(i, func(i int) bool {
				return strings.ContainsRune("0#?.,E+-%", f[i]) ||
					f[i] == '\\' && at(i+1) == '-' && (i+2 >= len(f) || f[i+2] == '0' || f[i+2] == '#')
			})
		case '?':
			i = run(i, func(i int) bool { return f[i] == '?' })
		case '*':
			i++
			if next := at(i); next == ' ' || next == '*' {
				i++
			}
		case '1', '2', '3', '4', '5', '6', '7', '8', '9':
			i = run(i, func(i int) bool { return f[i] >= '0' && f[i] <= '9' })
		default:
			i++
		}
	}
	return false
}
