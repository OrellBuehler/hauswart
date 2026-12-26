// Package collate sorts names the way people expect, like `localeCompare` of a browser: "Äpfel" beside "Apfel", small
// and capital letters together.
package collate

import (
	"sync"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// A collator is not safe for several goroutines.
var collators = sync.Pool{New: func() any { return collate.New(language.German) }}

// Compare is negative when a comes before b, 0 when they are the same, positive when it comes after.
func Compare(a, b string) int {
	c := collators.Get().(*collate.Collator)
	defer collators.Put(c)
	return c.CompareString(a, b)
}
