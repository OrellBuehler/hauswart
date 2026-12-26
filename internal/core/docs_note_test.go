package core

import (
	"strings"
	"testing"
)

func TestNoteHTML(t *testing.T) {
	for _, empty := range []*string{nil, new(""), new(" \n\t ")} {
		if noteHTML(empty) != nil {
			t.Errorf("%v: want nil", empty)
		}
	}
	for range 2 {
		if got := *noteHTML(new("**bold** [[My Page]]")); got != `<p><strong>bold</strong> <a href="/docs/my-page">My Page</a></p>`+"\n" {
			t.Errorf("rendered %q", got)
		}
	}
	long := "a <b>\r\nb\n\n\n\n" + strings.Repeat("x", noteMaxChars)
	if got := *noteHTML(&long); !strings.HasPrefix(got, "<p>a &lt;b&gt;<br />b</p>\n<p>xxx") {
		t.Errorf("fallback %q", got[:60])
	}
}

func TestReferencedAttachmentIDs(t *testing.T) {
	got := referencedAttachmentIDs("![a](attachment:a1) [b](Attachment:b_2) attachment:a1")
	if strings.Join(got, ",") != "a1,b_2" {
		t.Errorf("ids %v", got)
	}
	if html := fillGuestToken(guestPageURL("x"), "a b"); html != "/g/a%20b/docs/x" {
		t.Errorf("filled %q", html)
	}
}
