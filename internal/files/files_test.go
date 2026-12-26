package files

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/process"
)

// The PDF reader runs in a child of the test binary.
func TestMain(m *testing.M) {
	process.Main()
	os.Exit(m.Run())
}

func samplePDF(pages int, trailer string) []byte {
	var out, kids strings.Builder
	for i := range pages {
		fmt.Fprintf(&out, "%d 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n", i+3)
		fmt.Fprintf(&kids, "%d 0 R ", i+3)
	}
	return []byte("%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
		fmt.Sprintf("2 0 obj\n<< /Type /Pages /Kids [%s] /Count %d /MediaBox [0 0 200 200] >>\nendobj\n", kids.String(), pages) +
		out.String() + "trailer\n<< /Root 1 0 R " + trailer + ">>\n%%EOF\n")
}

func TestReadPDF(t *testing.T) {
	read, err := ReadPDF(t.Context(), samplePDF(5, ""), 2, 3)
	if err != nil {
		t.Fatal(err)
	}
	if read.PageCount != 5 || read.Pages == nil {
		t.Fatalf("%d pages, extract of %d bytes", read.PageCount, len(read.Pages))
	}
	again, err := ReadPDF(t.Context(), read.Pages, 0, 0)
	if err != nil || again.PageCount != 2 || again.Pages != nil {
		t.Fatalf("the extract: %+v, %v", again, err)
	}
	if past, err := ReadPDF(t.Context(), samplePDF(2, ""), 3, 4); err != nil || past.PageCount != 2 || past.Pages != nil {
		t.Errorf("past the end: %+v, %v", past, err)
	}
	for name, data := range map[string][]byte{
		"not a pdf": []byte("%PDF-1.7\nnothing here"),
		"encrypted": samplePDF(1, "/Encrypt 9 0 R "),
		"no pages":  samplePDF(0, ""),
	} {
		var failed *PDFError
		if _, err := ReadPDF(t.Context(), data, 0, 0); !errors.As(err, &failed) || failed.Reason != "invalid" {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// turned is a JPEG with an EXIF orientation.
func turned(t *testing.T, width, height int, orientation uint16) []byte {
	var plain bytes.Buffer
	if err := jpeg.Encode(&plain, image.NewRGBA(image.Rect(0, 0, width, height)), nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte("Exif\x00\x00II*\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00")
	binary.LittleEndian.PutUint16(exif[6+18:], orientation)
	out := append([]byte{0xff, 0xd8, 0xff, 0xe1}, binary.BigEndian.AppendUint16(nil, uint16(len(exif)+2))...)
	return append(append(out, exif...), plain.Bytes()[2:]...)
}

func TestProcessImage(t *testing.T) {
	for _, c := range []struct {
		width, height         int
		orientation           uint16
		wantWidth, wantHeight int
	}{
		{40, 20, 1, 40, 20},
		{40, 20, 6, 20, 40},
		{8000, 2000, 1, 4000, 1000},
		{2000, 8000, 8, 4000, 1000},
	} {
		got, err := ProcessImage(turned(t, c.width, c.height, c.orientation), "image/jpeg")
		if err != nil {
			t.Fatal(err)
		}
		w, h, err := ImageSize(got.Bytes, "image/jpeg")
		if err != nil || got.Width != c.wantWidth || got.Height != c.wantHeight || w != got.Width || h != got.Height {
			t.Errorf("%dx%d turned %d: %dx%d (%dx%d in the file), %v", c.width, c.height, c.orientation, got.Width, got.Height, w, h, err)
		}
		if w, h, err := ImageSize(got.Thumbnail, "image/webp"); err != nil || max(w, h) != min(480, max(c.wantWidth, c.wantHeight)) {
			t.Errorf("thumbnail %dx%d, %v", w, h, err)
		}
	}
}

func TestByteRange(t *testing.T) {
	for header, want := range map[string]string{
		"bytes=0-9":     "0+10",
		"bytes=90-":     "90+10",
		"bytes=90-500":  "90+10",
		"bytes=-10":     "90+10",
		"bytes=-500":    "0+100",
		"bytes=100-":    "100+0",
		"bytes=5-2":     "",
		"bytes=0-1,4-5": "",
		"bytes=abc":     "",
		"items=0-1":     "",
	} {
		start, length, ok := byteRange(header, 100)
		got := ""
		if ok {
			got = fmt.Sprintf("%d+%d", start, length)
		}
		if got != want {
			t.Errorf("%s: %q, want %q", header, got, want)
		}
	}
}

func TestSendRange(t *testing.T) {
	path := filepath.Join(t.TempDir(), "f")
	if err := os.WriteFile(path, []byte("0123456789"), 0o600); err != nil {
		t.Fatal(err)
	}
	for header, want := range map[string][2]string{
		"":            {"200", "0123456789"},
		"bytes=2-4":   {"206", "234"},
		"bytes=20-30": {"416", ""},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("Range", header)
		w := httptest.NewRecorder()
		if err := Send(w, r, 200, path); err != nil {
			t.Fatal(err)
		}
		if got := [2]string{fmt.Sprint(w.Code), w.Body.String()}; got != want {
			t.Errorf("%q: %v, want %v", header, got, want)
		}
	}
}

func TestStore(t *testing.T) {
	root := t.TempDir()
	data := []byte("%PDF-1.4\nsynthetic")
	first, err := Put(root, data, "a.pdf", "application/pdf")
	if err != nil {
		t.Fatal(err)
	}
	second, err := Put(root, data, "b.pdf", "")
	if err != nil || second.Path != first.Path || second.Filename != "b.pdf" {
		t.Fatalf("the same bytes again: %+v, %v", second, err)
	}
	path, err := Open(root, first.Path)
	if err != nil || path == "" {
		t.Fatalf("open: %q, %v", path, err)
	}
	used := func(string) (bool, error) { return true, nil }
	free := func(string) (bool, error) { return false, nil }
	later := int64(1) << 60
	for _, c := range []struct {
		referenced func(string) (bool, error)
		gone       bool
	}{{used, false}, {free, true}} {
		gone, err := DeleteIfUnreferenced(root, first.SHA256, later, c.referenced)
		if err != nil || gone != c.gone {
			t.Errorf("delete: %v, %v, want %v", gone, err, c.gone)
		}
	}
	if path, err := Open(root, first.Path); err != nil || path != "" {
		t.Errorf("after deleting: %q, %v", path, err)
	}
	if path, err := Open(root, "../../etc/passwd"); err == nil && path != "" {
		t.Errorf("left the store: %q", path)
	}
}
