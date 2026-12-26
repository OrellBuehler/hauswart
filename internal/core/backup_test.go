package core

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestBackupAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/backup.json.gz", map[string]any{
		"backupFileName": func(at struct {
			Date int64 `json:"$date"`
		}) string {
			return backupFileName(at.Date)
		},
		"readBackupConfig": func(env map[string]string) (any, error) {
			for _, name := range []string{"HAUSWART_BACKUP_DIR", "HAUSWART_BACKUP_KEEP"} {
				t.Setenv(name, env[name])
				if _, set := env[name]; !set {
					os.Unsetenv(name)
				}
			}
			settings, err := ReadBackupSettings()
			if settings == nil {
				return nil, err
			}
			return map[string]any{"dir": settings.Dir, "keep": settings.Keep}, err
		},
		// These work on directories of the test that recorded them; TestBackup covers them.
	}, "isBackupDue", "listBackups", "mirrorFiles", "pruneBackups", "runScheduledBackup", "writeBackup")
}

func TestBackup(t *testing.T) {
	d := golden.NewDB(t)
	dir, root := t.TempDir(), t.TempDir()
	t.Setenv("HAUSWART_BACKUP_DIR", dir)
	t.Setenv("HAUSWART_BACKUP_KEEP", "2")
	t.Setenv("HAUSWART_FILES_DIR", root)
	sha := strings.Repeat("a", 64)
	for _, name := range []string{"aa/" + sha, "aa/" + sha + ".thumb.webp", "aa/.tmp-1", "aa/" + strings.Repeat("b", 64), "zz-other/x"} {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("synthetic"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	day := int64(24 * time.Hour / time.Millisecond)
	start := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC).UnixMilli()
	// Due at once, not again within the day, then daily; only two stay.
	for _, at := range []int64{start, start + day/2, start + day, start + 2*day} {
		if err := RunBackup(app.New(d.Session(), at)); err != nil {
			t.Fatal(err)
		}
	}
	backups, err := listBackups(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, b := range backups {
		names = append(names, b.Name)
	}
	if want := []string{"hauswart-backup-20260303-120000.db", "hauswart-backup-20260302-120000.db"}; !slices.Equal(names, want) {
		t.Errorf("backups %v, want %v", names, want)
	}
	var mirrored []string
	err = filepath.WalkDir(filepath.Join(dir, "files"), func(path string, e os.DirEntry, err error) error {
		if err == nil && !e.IsDir() {
			mirrored = append(mirrored, e.Name())
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{sha, sha + ".thumb.webp"}; !slices.Equal(mirrored, want) {
		t.Errorf("mirrored %v, want %v", mirrored, want)
	}
	// A truncated copy is made again, one of the right size is left alone.
	copied, skipped, err := mirrorFiles(root, dir)
	if err != nil || copied != 0 || skipped != 2 {
		t.Errorf("second run: %d copied, %d skipped, %v", copied, skipped, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "files", "aa", sha), []byte("syn"), 0o600); err != nil {
		t.Fatal(err)
	}
	if copied, _, err := mirrorFiles(root, dir); err != nil || copied != 1 {
		t.Errorf("repair: %d copied, %v", copied, err)
	}

	t.Setenv("HAUSWART_BACKUP_DIR", "")
	if err := RunBackup(app.New(d.Session(), start+9*day)); err != nil {
		t.Fatal(err)
	}
	if left, err := listBackups(dir); err != nil || len(left) != 2 {
		t.Errorf("turned off: %v, %v", left, err)
	}
}
