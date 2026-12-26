package db

// Table is a table of the schema, as src/lib/server/schema.ts declares it.
type Table struct {
	Name    string
	Columns []Column
}

type Column struct {
	Name    string
	JSON    bool
	NotNull bool
	ID      bool
}
