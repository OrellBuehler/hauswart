// Package files is the content-addressed file store and what is done to the files: sniffing, images, previews, PDF
// pages and serving them.
//
// Layout: `<root>/<first two hex chars>/<sha256>` for the stored bytes and `<root>/<xx>/<sha256>.thumb.webp` for the
// thumbnail of an image. The hash is that of the stored bytes: images are re-encoded first, PDFs are kept as uploaded.
package files

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/logs"
)

// The ways a file can be refused.
const (
	CodeEmpty           = "empty"
	CodeTooLarge        = "too_large"
	CodeUnsupportedType = "unsupported_type"
	CodeUnsupportedHEIC = "unsupported_heic"
	CodeCorruptImage    = "corrupt_image"
	CodeImageTooLarge   = "image_too_large"
	CodeInvalidPath     = "invalid_path"
)

// Error is a refused file.
type Error struct{ Code string }

func (e *Error) Error() string { return "file refused: " + e.Code }

// Kind names the error in a log.
func (e *Error) Kind() string { return "FileError." + e.Code }

var (
	errEmpty           = &Error{CodeEmpty}
	errTooLarge        = &Error{CodeTooLarge}
	errUnsupportedType = &Error{CodeUnsupportedType}
	errUnsupportedHEIC = &Error{CodeUnsupportedHEIC}
	errCorrupt         = &Error{CodeCorruptImage}
	errImageTooLarge   = &Error{CodeImageTooLarge}
	errInvalidPath     = &Error{CodeInvalidPath}
)

// MaxBytes is the largest file that is stored.
const MaxBytes = 25 << 20

var (
	pathRE = regexp.MustCompile(`^([0-9a-f]{2})/([0-9a-f]{64})(\.thumb\.webp)?$`)
	shaRE  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Root is the files directory (HAUSWART_FILES_DIR).
func Root() string {
	dir := os.Getenv("HAUSWART_FILES_DIR")
	if dir == "" {
		dir = "./data/files"
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return dir
	}
	return abs
}

// inside is the path on disk of a store path, which is exactly `ab/<64 hex>` with or without `.thumb.webp`.
func inside(root, path string) (string, error) {
	m := pathRE.FindStringSubmatch(path)
	if m == nil || !strings.HasPrefix(m[2], m[1]) {
		return "", errInvalidPath
	}
	return filepath.Join(root, path), nil
}

// ShardPath is the store path of a hash.
func ShardPath(sha string) (string, error) {
	if !shaRE.MatchString(sha) {
		return "", errInvalidPath
	}
	return sha[:2] + "/" + sha, nil
}

// locks serialize what touches one stored file: writing it and deleting it.
var locks [256]sync.Mutex

func lockOf(sha string) *sync.Mutex {
	n, _ := strconv.ParseUint(sha[:2], 16, 8)
	return &locks[n]
}

// writeAtomic writes via a temp file in the same directory and renames it into place.
func writeAtomic(path string, data []byte) (err error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	suffix := make([]byte, 8)
	rand.Read(suffix)
	temp := path + "." + hex.EncodeToString(suffix) + ".tmp"
	f, err := os.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			if rm := os.Remove(temp); rm != nil && !errors.Is(rm, fs.ErrNotExist) {
				logs.Error("files.temp_not_removed", rm)
			}
		}
	}()
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(temp, path)
}

// ensure writes the file unless it is there already; then only its time is refreshed.
func ensure(sha, path string, data []byte) error {
	mu := lockOf(sha)
	mu.Lock()
	defer mu.Unlock()
	info, err := os.Stat(path)
	if err == nil && info.Mode().IsRegular() && info.Size() == int64(len(data)) {
		now := time.Now()
		return os.Chtimes(path, now, now)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return writeAtomic(path, data)
}

// Stored is a file in the store.
type Stored struct {
	SHA256 string
	// Path is `ab/<sha256>`, relative to the root.
	Path string
	Size int64
	Mime string
	// Filename is the sanitized upload name with an extension that fits the type.
	Filename      string
	Width, Height *int64
	// ThumbPath is nil for PDFs.
	ThumbPath *string
}

// PutChecked stores bytes the caller has checked itself, exactly as they are: for the one feature that keeps a type
// attachments do not take (the 3D model of a vehicle). Only SHA256, Path and Size are set.
func PutChecked(root string, data []byte, maxBytes int) (Stored, error) {
	if len(data) == 0 {
		return Stored{}, errEmpty
	}
	if len(data) > maxBytes {
		return Stored{}, errTooLarge
	}
	sum := sha256.Sum256(data)
	sha := hex.EncodeToString(sum[:])
	path, err := ShardPath(sha)
	if err != nil {
		return Stored{}, err
	}
	full, err := inside(root, path)
	if err != nil {
		return Stored{}, err
	}
	return Stored{SHA256: sha, Path: path, Size: int64(len(data))}, ensure(sha, full, data)
}

// Put checks, normalizes and stores an upload. declaredMime is never trusted; a mismatch is only logged.
func Put(root string, data []byte, filename, declaredMime string) (Stored, error) {
	if len(data) == 0 {
		return Stored{}, errEmpty
	}
	if len(data) > MaxBytes {
		return Stored{}, errTooLarge
	}
	mime, err := Sniff(data)
	if err != nil {
		return Stored{}, err
	}
	if declaredMime != "" && strings.ToLower(declaredMime) != mime {
		logs.Warn("files.declared_mime_mismatch", "declared", declaredMime[:min(len(declaredMime), 100)], "detected", mime)
	}
	var image Image
	if mime != "application/pdf" {
		if image, err = ProcessImage(data, mime); err != nil {
			return Stored{}, err
		}
		data = image.Bytes
	}
	// The thumbnail of a re-encoded image can push it over the limit of what was uploaded.
	out, err := PutChecked(root, data, max(MaxBytes, len(data)))
	if err != nil {
		return Stored{}, err
	}
	out.Mime = mime
	ext := ExtFor(mime)
	var aliases []string
	if ext == "jpg" {
		aliases = []string{"jpeg"}
	}
	out.Filename = WithExtension(SanitizeFilename(filename, "file"), ext, aliases...)
	if image.Thumbnail != nil {
		out.Width, out.Height = new(int64(image.Width)), new(int64(image.Height))
		out.ThumbPath = new(out.Path + ".thumb.webp")
		full, err := inside(root, *out.ThumbPath)
		if err != nil {
			return Stored{}, err
		}
		if err := ensure(out.SHA256, full, image.Thumbnail); err != nil {
			return Stored{}, err
		}
	}
	return out, nil
}

// Open is the path on disk of a stored file, "" when there is none. Links and directories count as missing.
func Open(root, path string) (string, error) {
	full, err := inside(root, path)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return "", err
	}
	return full, nil
}

// minAge protects a file that was just uploaded and whose row is not written yet.
const minAge = 60_000

// DeleteIfUnreferenced deletes a stored file and its thumbnail when nothing refers to it and it is older than a minute.
func DeleteIfUnreferenced(root, sha string, now int64, referenced func(sha string) (bool, error)) (bool, error) {
	path, err := ShardPath(sha)
	if err != nil {
		return false, err
	}
	full, err := inside(root, path)
	if err != nil {
		return false, err
	}
	info, err := os.Stat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if now-info.ModTime().UnixMilli() < minAge {
		return false, nil
	}
	if used, err := referenced(sha); err != nil || used {
		return false, err
	}
	mu := lockOf(sha)
	mu.Lock()
	defer mu.Unlock()
	// A re-upload may have touched the file while the reference check ran.
	latest, err := os.Stat(full)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil || !latest.ModTime().Equal(info.ModTime()) {
		return false, err
	}
	for _, target := range []string{full, full + ".thumb.webp"} {
		if err := os.Remove(target); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return false, err
		}
	}
	return true, nil
}
