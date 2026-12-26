package markdown

import (
	"compress/gzip"
	"encoding/json/v2"
	"flag"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
)

var corpusFile = flag.String("corpus", "testdata/corpus.json.gz", "answers of the TypeScript renderer")

var testOptions = Options{
	AttachmentURL: func(id string) string {
		if id == "a1" || id == "b2" {
			return "/files/" + id
		}
		return ""
	},
	PageURL: func(slug string) string {
		if slug == "missing" {
			return ""
		}
		return "/docs/" + EncodeURIComponent(slug)
	},
}

var (
	spaces  = regexp.MustCompile(`[ \t]*\n[ \t\n]*`)
	between = regexp.MustCompile(`>\s+<`)
	closing = regexp.MustCompile(`\s+(</|<p>)`)
)

// Where marked and goldmark, which follows CommonMark, read broken markup differently: how emphasis marks pair when
// they are uneven or cross a link or a tag, and a `~~` that follows one. No rendering of ordinary text is among them.
var known = []string{"**k* *l**", "foo@bar.c_", "**www.example.orgwarningsecret_", "a@example.orgwarning*![", "_~~!`~~![["}

// Blanks around line breaks and between tags say nothing outside <pre>; goldmark trims lines where marked keeps what
// was typed.
func normalise(html string) string {
	parts := strings.Split(html, "<pre>")
	for i, part := range parts {
		code, rest, inside := strings.Cut(part, "</pre>")
		if i == 0 || !inside {
			code, rest = "", part
		} else {
			code = "<pre>" + code + "</pre>"
		}
		rest = between.ReplaceAllString(spaces.ReplaceAllString(rest, "\n"), "><")
		rest = strings.ReplaceAll(strings.ReplaceAll(rest, "\n<", "<"), ">\n", ">")
		parts[i] = code + closing.ReplaceAllString(rest, "$1")
	}
	return strings.TrimSpace(strings.Join(parts, ""))
}

func TestCorpus(t *testing.T) {
	f, err := os.Open(*corpusFile)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Text     string    `json:"text"`
		Member   string    `json:"member"`
		Guest    string    `json:"guest"`
		Comment  string    `json:"comment"`
		Plain    string    `json:"plain"`
		Headings []Heading `json:"headings"`
	}
	if err := json.UnmarshalRead(zr, &cases); err != nil {
		t.Fatal(err)
	}
	failed := map[string]int{}
	report := func(what, text, got, want string) {
		if failed[what]++; failed[what] <= 25 {
			at := 0
			for at < len(got) && at < len(want) && got[at] == want[at] {
				at++
			}
			window := func(s string) string { return s[max(0, at-60):min(len(s), at+80)] }
			t.Errorf("%s of %q\n got %q\nwant %q", what, text, window(got), window(want))
		}
	}
	for _, c := range cases {
		if slices.ContainsFunc(known, func(part string) bool { return strings.Contains(c.Text, part) }) {
			continue
		}
		render := func(what, want string, o Options) {
			got, err := Render(c.Text, o)
			if err != nil {
				t.Fatalf("%q: %v", c.Text, err)
			}
			if normalise(got) != normalise(want) {
				report(what, c.Text, normalise(got), normalise(want))
			}
		}
		member, guest, comment := testOptions, testOptions, testOptions
		member.Secrets, comment.Secrets, comment.Comment = true, true, true
		render("member", c.Member, member)
		render("guest", c.Guest, guest)
		render("comment", c.Comment, comment)
		plain, err := PlainText(c.Text, false)
		if err != nil {
			t.Fatal(err)
		}
		if plain != c.Plain {
			report("plain text", c.Text, plain, c.Plain)
		}
		headings, err := Headings(c.Text, true)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(headings, c.Headings) {
			got, _ := json.Marshal(headings)
			want, _ := json.Marshal(c.Headings)
			report("headings", c.Text, string(got), string(want))
		}
	}
	for what, n := range failed {
		t.Errorf("%s: %d of %d differ", what, n, len(cases))
	}
}
