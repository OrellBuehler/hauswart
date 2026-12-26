// Package sheet reads an uploaded spreadsheet (xlsx, xls or CSV) into a grid of cells. A file is hostile input, so
// Parse reads it in a process of its own.
package sheet

import (
	"bytes"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// Limits on a file before and while it is read.
const (
	// zipEntries counts the entries of an archive, read or not.
	zipEntries = 500
	// partBytes is the declared unpacked size of a worksheet or the shared strings, unzippedBytes of all parts read.
	partBytes     = 16 << 20
	unzippedBytes = 20 << 20
	// smallPartBytes is that of the workbook, its relationships and the styles.
	smallPartBytes = 4 << 20

	maxSheets     = 50
	maxCells      = 450_000
	maxStrings    = 100_000
	numberFormats = 1000
	cellFormats   = 65_536
	// sheetRows are the rows with values a sheet may have at all: the data rows and what may stand above the header.
	sheetRows  = contract.CostImportMaxRows + contract.CostImportMaxHeaderRow
	maxColumns = contract.CostImportMaxColumns
	// cellChars is what a text cell keeps: the longest field takes 4000.
	cellChars = 4000
	// writtenChars caps the parts of an xlsx as they would be written out again from what was read of them: text
	// that escaping inflates counts as it would be, and the largest legitimate workbook comes to 21 million.
	writtenChars = 24 << 20
)

// Kind says what a cell holds.
type Kind uint8

const (
	Empty Kind = iota
	Text
	Number
	Bool
	// Serial is a number the workbook formats as a date, as it is stored.
	Serial
	// Percent is a number formatted as a percentage, as it is stored: 0.5 for 50 %.
	Percent
	// Failed is #N/A and the like.
	Failed
)

// Cell is one value. A formula cell holds its cached value.
type Cell struct {
	Kind Kind
	Text string
	// Num is the number of Number, Serial and Percent, and 1 for a true Bool.
	Num float64
}

// Row is a row that holds at least one value.
type Row struct {
	// Index is its place in the sheet, from 0.
	Index int
	Cells []Cell
	// Hidden: by hand or by a filter. An xls does not say.
	Hidden bool
}

// Info describes one sheet.
type Info struct {
	Name   string `json:"name"`
	Hidden bool   `json:"hidden"`
	// Rows counts those that hold a value.
	Rows int `json:"rows"`
}

// File is what was read of an upload: the sheets, and the rows of the one that was chosen.
type File struct {
	Format   string
	Sheets   []Info
	Sheet    string
	Rows     []Row
	Date1904 bool
	// Delimiter is that of a CSV file, empty for a workbook.
	Delimiter string
}

// Error is a refusal; Code is one of contract.CostImportErrorCodes.
type Error struct {
	Code    string
	Details map[string]any
}

func (e *Error) Error() string { return "the spreadsheet was refused: " + e.Code }

// Kind names the error in a log.
func (e *Error) Kind() string { return "sheet." + e.Code }

func refuse(code string) error { return &Error{Code: code} }

func tooLarge(limit string) error {
	return &Error{Code: contract.CostImportErrorCodeTooLarge, Details: map[string]any{"limit": limit}}
}

func unreadable() error { return refuse(contract.CostImportErrorCodeUnreadable) }

var (
	zipMagic = []byte{0x50, 0x4b, 0x03, 0x04}
	cfbMagic = []byte{0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1}
)

// Read reads a file in this process; wanted names the sheet, nil for the first one that has something. What a file is
// follows from its first bytes, never from its name. The error is an *Error.
func Read(data []byte, wanted *string) (*File, error) {
	switch {
	case len(data) == 0:
		return nil, refuse(contract.CostImportErrorCodeEmpty)
	case len(data) > contract.CostImportMaxFileBytes:
		return nil, tooLarge("file")
	case bytes.HasPrefix(data, zipMagic):
		book, err := readXlsx(data)
		if err != nil {
			return nil, err
		}
		return book.file(contract.CostImportFormatXlsx, wanted)
	case bytes.HasPrefix(data, cfbMagic):
		book, err := readXls(data)
		if err != nil {
			return nil, err
		}
		return book.file(contract.CostImportFormatXls, wanted)
	}
	return readCSV(data, wanted)
}
