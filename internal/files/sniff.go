package files

import (
	"bytes"
	"encoding/binary"
	"slices"
)

// AllowedMimes are the types an attachment can have.
var AllowedMimes = []string{"image/jpeg", "image/png", "image/webp", "application/pdf"}

// IsAllowedMime says whether mime is one an attachment can have.
func IsAllowedMime(mime string) bool { return slices.Contains(AllowedMimes, mime) }

var extensions = map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf"}

// ExtFor is the file extension of an allowed type.
func ExtFor(mime string) string { return extensions[mime] }

var (
	heicBrands    = []string{"heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"}
	genericBrands = []string{"mif1", "msf1", "heif"}
	avifBrands    = []string{"avif", "avis"}
)

// Sniff detects the type from the first bytes only. The PDF header has to be at the start, which keeps polyglots out.
func Sniff(data []byte) (string, error) {
	switch {
	case len(data) == 0:
		return "", errEmpty
	case bytes.HasPrefix(data, []byte{0xff, 0xd8, 0xff}):
		return "image/jpeg", nil
	case bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")):
		return "image/png", nil
	case len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		return "image/webp", nil
	case bytes.HasPrefix(data, []byte("%PDF-")):
		return "application/pdf", nil
	case len(data) >= 12 && string(data[4:8]) == "ftyp":
		brands := []string{string(data[8:12])}
		end := min(int(binary.BigEndian.Uint32(data)), len(data), 64)
		for i := 16; i+4 <= end; i += 4 {
			brands = append(brands, string(data[i:i+4]))
		}
		has := func(of []string) bool {
			return slices.ContainsFunc(brands, func(b string) bool { return slices.Contains(of, b) })
		}
		if has(heicBrands) || has(genericBrands) && !has(avifBrands) {
			return "", errUnsupportedHEIC
		}
	}
	return "", errUnsupportedType
}
