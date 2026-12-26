package files

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

type recordedBytes struct {
	Bytes []byte `json:"$bytes"`
}

type size struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// processImage and previewImage are left out of the recording: the encoders differ, so their bytes do.
func TestAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/files.json.gz", map[string]any{
		"sanitizeFilename": func(name string, fallback *string) string {
			if fallback == nil {
				return SanitizeFilename(name, "file")
			}
			return SanitizeFilename(name, *fallback)
		},
		"withExtension":      func(name, ext string, aliases []string) string { return WithExtension(name, ext, aliases...) },
		"contentDisposition": ContentDisposition,
		"extFor":             ExtFor,
		"isAllowedMime":      IsAllowedMime,
		"sniffMime": func(data recordedBytes) (map[string]string, error) {
			mime, err := Sniff(data.Bytes)
			return map[string]string{"mime": mime, "ext": ExtFor(mime)}, err
		},
		"readImageSize": func(data recordedBytes, mime string) (size, error) {
			width, height, err := ImageSize(data.Bytes, mime)
			return size{width, height}, err
		},
		"previewSize": func(width, height, maxSide int) size {
			w, h := previewSize(width, height, maxSide)
			return size{w, h}
		},
	})
}
