package sheet

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/process"
)

// parserName is also the event prefix in the log.
const parserName = "costs.import_parser"

// parserLimits: the largest workbook the caps allow is read in well under a second.
var parserLimits = process.Limits{
	Timeout: 5 * time.Second,
	CPU:     10 * time.Second,
	RSS:     512 << 20,
	Data:    3 << 30,
	Output:  24 << 20,
}

var runner = process.NewRunner(parserName, parserLimits, 1, 4)

// owners are those a file is being read for: one at a time each.
var owners sync.Map

func init() { process.Register(parserName, parserJob) }

type parserRequest struct {
	Sheet *string `json:"sheet"`
}

// parserAnswer is what the job writes: the file, or the refusal.
type parserAnswer struct {
	File    *wireFile      `json:"file,omitzero"`
	Code    string         `json:"code,omitzero"`
	Details jsontext.Value `json:"details,omitzero"`
}

// wireFile is a File on its way to the server. Text goes once into a table: a workbook can repeat one long string in
// every cell.
type wireFile struct {
	Format    string    `json:"format"`
	Sheets    []Info    `json:"sheets"`
	Sheet     string    `json:"sheet"`
	Date1904  bool      `json:"date1904"`
	Delimiter string    `json:"delimiter"`
	Strings   []string  `json:"strings"`
	Rows      []wireRow `json:"rows"`
}

type wireRow struct {
	Index  int  `json:"i"`
	Hidden bool `json:"h,omitzero"`
	// Kinds has a digit for each cell, Values its number or the place of its text in the table.
	Kinds  string    `json:"k"`
	Values []float64 `json:"v"`
}

func encodeFile(f *File) *wireFile {
	out := &wireFile{
		Format: f.Format, Sheets: f.Sheets, Sheet: f.Sheet, Date1904: f.Date1904, Delimiter: f.Delimiter,
		Rows: make([]wireRow, len(f.Rows)),
	}
	at := map[string]int{}
	for i, row := range f.Rows {
		kinds, values := make([]byte, len(row.Cells)), make([]float64, len(row.Cells))
		for c, cell := range row.Cells {
			kinds[c], values[c] = '0'+byte(cell.Kind), cell.Num
			if cell.Kind == Text {
				n, ok := at[cell.Text]
				if !ok {
					n = len(out.Strings)
					out.Strings = append(out.Strings, cell.Text)
					at[cell.Text] = n
				}
				values[c] = float64(n)
			}
		}
		out.Rows[i] = wireRow{row.Index, row.Hidden, string(kinds), values}
	}
	return out
}

func (w *wireFile) decode() (*File, error) {
	out := &File{
		Format: w.Format, Sheets: w.Sheets, Sheet: w.Sheet, Date1904: w.Date1904, Delimiter: w.Delimiter,
		Rows: make([]Row, len(w.Rows)),
	}
	for i, row := range w.Rows {
		if len(row.Kinds) != len(row.Values) {
			return nil, unreadable()
		}
		cells := make([]Cell, len(row.Values))
		for c, v := range row.Values {
			cell := Cell{Kind: Kind(row.Kinds[c] - '0'), Num: v}
			if cell.Kind == Text {
				n := int(v)
				if n < 0 || n >= len(w.Strings) {
					return nil, unreadable()
				}
				cell = Cell{Kind: Text, Text: w.Strings[n]}
			}
			cells[c] = cell
		}
		out.Rows[i] = Row{Index: row.Index, Hidden: row.Hidden, Cells: cells}
	}
	return out, nil
}

// parserJob reads a line with the request and then the file from stdin.
func parserJob(stdin io.Reader, stdout io.Writer, _ []string) error {
	input, err := io.ReadAll(stdin)
	if err != nil {
		return err
	}
	header, data, _ := bytes.Cut(input, []byte{'\n'})
	var request parserRequest
	if err := json.Unmarshal(header, &request); err != nil {
		return err
	}
	var answer parserAnswer
	file, err := Read(data, request.Sheet)
	if refused, ok := errors.AsType[*Error](err); ok {
		details, err := json.Marshal(refused.Details, jsontext.AllowInvalidUTF8(true))
		if err != nil {
			return err
		}
		answer = parserAnswer{Code: refused.Code, Details: details}
	} else if err != nil {
		return err
	} else {
		answer.File = encodeFile(file)
	}
	return json.MarshalWrite(stdout, answer, jsontext.AllowInvalidUTF8(true))
}

func decodeAnswer(output []byte) (*File, error) {
	var answer parserAnswer
	if err := json.Unmarshal(output, &answer); err != nil {
		logs.Error(parserName+".garbled", err)
		return nil, unreadable()
	}
	if answer.File != nil {
		return answer.File.decode()
	}
	var details map[string]jsontext.Value
	if err := json.Unmarshal(answer.Details, &details); err != nil {
		logs.Error(parserName+".garbled", err)
		return nil, unreadable()
	}
	refused := &Error{Code: answer.Code}
	if len(details) > 0 {
		refused.Details = map[string]any{}
		for key, value := range details {
			refused.Details[key] = value
		}
	}
	return nil, refused
}

// Parse is Read in a process of its own, which a file cannot make take more than its share of time and memory. owner is
// who asks: one file at a time for each, one at a time altogether, a few waiting. The error is an *Error, or the
// context's while the file waits for its turn.
func Parse(ctx context.Context, data []byte, wanted *string, owner string) (*File, error) {
	if _, taken := owners.LoadOrStore(owner, nil); taken {
		return nil, refuse(contract.CostImportErrorCodeBusy)
	}
	defer owners.Delete(owner)
	header, err := json.Marshal(parserRequest{wanted}, jsontext.AllowInvalidUTF8(true))
	if err != nil {
		return nil, err
	}
	output, err := runner.Run(ctx, append(append(header, '\n'), data...))
	if failed, ok := errors.AsType[*process.Error](err); ok {
		switch failed.Failure {
		case process.Timeout:
			return nil, refuse(contract.CostImportErrorCodeTimeout)
		case process.Memory:
			return nil, tooLarge("memory")
		case process.Busy:
			return nil, refuse(contract.CostImportErrorCodeBusy)
		}
		return nil, unreadable()
	}
	if err != nil {
		return nil, err
	}
	return decodeAnswer(output)
}
