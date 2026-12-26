package markdown

import "bytes"

// Reading some texts takes time that grows with the square of their length: emphasis marks that look back for their
// partner, brackets around brackets, and `](` that reads on for a destination. Such a text is refused by an estimate of
// that work instead of the two seconds the TypeScript server gave it.
const budget = 200_000_000

func tooComplex(source []byte) bool {
	cost, marks, at, from := 0, 0, 0, 0
	definitions := 0   // lines that may define a link, each read to the end of its block
	var brackets []int // where the open ones are
	for line := range bytes.Lines(source) {
		if startsBlock(line) {
			cost += marks*marks + definitions*(at-from)
			marks, definitions, from, brackets = 0, 0, at, brackets[:0]
		}
		if bytes.HasPrefix(bytes.TrimLeft(line, " "), []byte("[")) && bytes.Contains(line, []byte("]:")) {
			definitions++
		}
		for i, c := range line {
			switch {
			case (c == '*' || c == '_' || c == '~') && (i == 0 || line[i-1] != c):
				marks++
			case c == '[':
				brackets = append(brackets, at+i)
			case c == ']' && len(brackets) > 0:
				cost += at + i - brackets[len(brackets)-1]
				brackets = brackets[:len(brackets)-1]
			}
		}
		at += len(line)
	}
	cost += marks*marks + definitions*(at-from)
	for rest := source; cost <= budget; {
		at := bytes.Index(rest, []byte("]("))
		if at < 0 {
			return false
		}
		rest = rest[at+2:]
		cost += destination(rest)
	}
	return true
}

// A blank line, a bullet or a heading: what follows is not read together with what came before.
func startsBlock(line []byte) bool {
	line = bytes.TrimLeft(line, " \t>")
	if len(bytes.TrimSpace(line)) == 0 {
		return true
	}
	heading := bytes.TrimLeft(line, "#")
	if len(heading) < len(line) {
		line = heading
	} else if c := line[0]; c == '-' || c == '+' || c == '*' {
		line = line[1:]
	} else {
		return false
	}
	return len(line) > 0 && (line[0] == ' ' || line[0] == '\t') && len(bytes.TrimSpace(line)) > 0
}

// How far the destination of a link is read.
func destination(s []byte) int {
	i := 0
	for i < len(s) && (s[i] == ' ' || s[i] == '\n') {
		i++
	}
	for depth := 0; i < len(s); i++ {
		switch s[i] {
		case ' ', '\t', '\n':
			return i
		case '\\':
			i++
		case '(':
			depth++
		case ')':
			if depth--; depth < 0 {
				return i
			}
		}
	}
	return len(s)
}
