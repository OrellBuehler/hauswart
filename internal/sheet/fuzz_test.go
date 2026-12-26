package sheet

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json/v2"
	"errors"
	"os"
	"testing"
)

// The seed corpus of the fuzz targets is what the recording holds.
func seeds(f *testing.F) [][]byte {
	file, err := os.Open("testdata/sheet.json.gz")
	if err != nil {
		f.Fatal(err)
	}
	defer file.Close()
	zr, err := gzip.NewReader(file)
	if err != nil {
		f.Fatal(err)
	}
	lines := bufio.NewScanner(zr)
	lines.Buffer(nil, 64<<20)
	var out [][]byte
	for lines.Scan() {
		var call struct {
			Args []struct {
				Bytes []byte `json:"$bytes"`
			} `json:"args"`
		}
		// The second argument is the sheet asked for, which is no object.
		if err := json.Unmarshal(lines.Bytes(), &call); err != nil {
			if _, ok := errors.AsType[*json.SemanticError](err); !ok {
				f.Fatal(err)
			}
		}
		if len(call.Args) > 0 && len(call.Args[0].Bytes) < 64<<10 {
			out = append(out, call.Args[0].Bytes)
		}
	}
	if err := lines.Err(); err != nil {
		f.Fatal(err)
	}
	return out
}

// check fails on anything but a file within the caps or a refusal.
func check(t *testing.T, book *book, err error) {
	var file *File
	if err == nil {
		file, err = book.file("xlsx", nil)
	}
	if err != nil {
		if _, ok := errors.AsType[*Error](err); !ok {
			t.Fatalf("not a refusal: %v", err)
		}
		return
	}
	if len(file.Sheets) > maxSheets || len(file.Rows) > sheetRows {
		t.Fatalf("%d sheets, %d rows", len(file.Sheets), len(file.Rows))
	}
	for _, row := range file.Rows {
		if len(row.Cells) > maxColumns {
			t.Fatalf("%d cells in a row", len(row.Cells))
		}
	}
}

func FuzzZip(f *testing.F) {
	for _, data := range seeds(f) {
		if bytes.HasPrefix(data, zipMagic) {
			f.Add(data)
		}
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		book, err := readXlsx(data)
		check(t, book, err)
	})
}

// FuzzXML hands one text to every reader of an xlsx part.
func FuzzXML(f *testing.F) {
	for _, data := range seeds(f) {
		if !bytes.HasPrefix(data, zipMagic) {
			continue
		}
		a, err := openArchive(data)
		if err != nil {
			continue
		}
		for name := range a.parts {
			if text, _, err := a.read(name, smallPartBytes); err == nil {
				f.Add(text)
			}
		}
	}
	f.Fuzz(func(t *testing.T, xml string) {
		budget := writtenBudget(writtenChars)
		kinds, _ := readStyles(xml, &budget)
		shared, _ := readStrings(xml, &budget)
		_, _, _ = readWorkbookPart(xml)
		_, _ = readRelationships(xml)
		parts := &xlsxParts{budget: budget, kinds: kinds, shared: shared}
		sheet, hidden, err := parts.readSheet(xml)
		check(t, &book{
			names: []string{"a"}, hidden: []bool{false}, grids: []*grid{sheet}, hiddenRows: []map[int]bool{hidden},
		}, err)
	})
}

// FuzzBIFF reads a workbook stream as it stands in an xls.
func FuzzBIFF(f *testing.F) {
	for _, data := range seeds(f) {
		if !bytes.HasPrefix(data, cfbMagic) {
			continue
		}
		if c, err := openCompound(data); err == nil {
			for _, path := range []string{"/Workbook", "/Book"} {
				if at := c.find(path); at >= 0 {
					f.Add(c.content(at))
				}
			}
		}
	}
	f.Fuzz(func(t *testing.T, stream []byte) {
		book, err := readBiff(stream)
		check(t, book, err)
	})
}

// FuzzCompound reads a whole compound file.
func FuzzCompound(f *testing.F) {
	for _, data := range seeds(f) {
		if bytes.HasPrefix(data, cfbMagic) {
			f.Add(data)
		}
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		book, err := readXls(data)
		check(t, book, err)
	})
}
