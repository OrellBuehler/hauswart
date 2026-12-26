// Package hauswart holds the files of the repository that are part of the program.
package hauswart

import "embed"

// Migrations is the drizzle folder: the SQL files and their journal.
//
//go:embed drizzle/*.sql drizzle/meta/_journal.json
var Migrations embed.FS

// OpenAPI is the description of the API, generated from src/lib/api.
//
//go:embed docs/openapi.json
var OpenAPI []byte

//go:embed messages/de.json messages/en.json
var Messages embed.FS
