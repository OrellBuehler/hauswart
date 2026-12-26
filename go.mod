module github.com/orellbuehler/hauswart

go 1.27

ignore (
	./.svelte-kit
	./build
	./mobile
	./node_modules
)

require (
	codeberg.org/go-pdf/fpdf v0.12.0
	github.com/deepteams/webp v1.2.9
	github.com/yuin/goldmark v1.8.8
	golang.org/x/crypto v0.62.0
	golang.org/x/net v0.65.0
	golang.org/x/sys v0.51.0
	golang.org/x/text v0.45.0
	modernc.org/sqlite v1.64.0
)

require (
	github.com/coder/websocket v1.8.17 // indirect
	github.com/dustin/go-humanize v1.1.0 // indirect
	github.com/google/uuid v1.6.0 // indirect
	github.com/mattn/go-isatty v0.0.24 // indirect
	github.com/ncruces/go-strftime v1.1.0 // indirect
	github.com/remyoudompheng/bigfft v0.0.0-20230129092748-24d4a6f8daec // indirect
	modernc.org/libc v1.80.1 // indirect
	modernc.org/mathutil v1.7.1 // indirect
	modernc.org/memory v1.12.1 // indirect
)
