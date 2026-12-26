package sheet

import (
	"cmp"
	"errors"
	"os"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/process"
)

func TestMain(m *testing.M) {
	process.Main()
	os.Exit(m.Run())
}

// wireShape is a File or a refusal as the TypeScript parser answers it.
func wireShape(file *File, err error) any {
	if err != nil {
		refused := err.(*Error)
		out := map[string]any{"error": refused.Code}
		if len(refused.Details) > 0 {
			out["details"] = refused.Details
		}
		return out
	}
	rows := []map[string]any{}
	for _, row := range file.Rows {
		cells := []any{}
		for _, c := range row.Cells {
			switch c.Kind {
			case Empty:
				cells = append(cells, nil)
			case Text:
				cells = append(cells, c.Text)
			case Number:
				cells = append(cells, c.Num)
			case Bool:
				cells = append(cells, c.Num != 0)
			case Serial:
				cells = append(cells, map[string]any{"serial": c.Num})
			case Percent:
				cells = append(cells, map[string]any{"percent": c.Num})
			case Failed:
				cells = append(cells, map[string]any{"error": true})
			}
		}
		out := map[string]any{"r": row.Index, "cells": cells}
		if row.Hidden {
			out["hidden"] = true
		}
		rows = append(rows, out)
	}
	out := map[string]any{
		"format": file.Format, "sheets": file.Sheets, "sheet": file.Sheet, "rows": rows, "date1904": file.Date1904,
	}
	if file.Delimiter != "" {
		out["delimiter"] = file.Delimiter
	}
	return out
}

type input struct {
	Bytes []byte `json:"$bytes"`
}

// recording is testdata/sheet.json.gz, or what SHEET_GOLDEN names, such as all the files the tests build.
func recording() string {
	return cmp.Or(os.Getenv("SHEET_GOLDEN"), "testdata/sheet.json.gz")
}

// TestRecorded reads every file the unit tests of the TypeScript parser build and compares the answers.
func TestRecorded(t *testing.T) {
	golden.Replay(t, recording(), map[string]any{
		"parse": func(in input, wanted *string) any { return wireShape(Read(in.Bytes, wanted)) },
	})
}

// The same answers have to come back from the parser process.
func TestParse(t *testing.T) {
	golden.Replay(t, "testdata/sheet.json.gz", map[string]any{
		"parse": func(in input, wanted *string) any { return wireShape(Parse(t.Context(), in.Bytes, wanted, "anna")) },
	})
}

func TestOneFileForEachOwner(t *testing.T) {
	owners.Store("anna", nil)
	defer owners.Delete("anna")
	_, err := Parse(t.Context(), []byte("a;b"), nil, "anna")
	if refused, ok := errors.AsType[*Error](err); !ok || refused.Code != contract.CostImportErrorCodeBusy {
		t.Fatal(err)
	}
	if _, err := Parse(t.Context(), []byte("a;b"), nil, "ben"); err != nil {
		t.Fatal(err)
	}
}
