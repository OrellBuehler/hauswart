package core

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/files"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/logs"
)

const (
	defaultBackupDir  = "./data/backups"
	defaultBackupKeep = 14
	backupNameLayout  = "20060102-150405"
)

var (
	backupName = regexp.MustCompile(`^hauswart-backup-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.db$`)
	fileShard  = regexp.MustCompile(`^[0-9a-f]{2}$`)
	mirrorName = regexp.MustCompile(`^[0-9a-f]{64}(\.thumb\.webp)?$`)
)

type BackupSettings struct {
	Dir  string
	Keep int
}

// ReadBackupSettings answers nil when backups are off (HAUSWART_BACKUP_DIR set to nothing). Invalid values are an error,
// so that a typo is not mistaken for "off"; the server calls this once at the start.
func ReadBackupSettings() (*BackupSettings, error) {
	dir, set := os.LookupEnv("HAUSWART_BACKUP_DIR")
	dir = js.Trim(dir)
	if set && dir == "" {
		return nil, nil
	}
	out := &BackupSettings{Dir: cmp.Or(dir, defaultBackupDir), Keep: defaultBackupKeep}
	if keep := os.Getenv("HAUSWART_BACKUP_KEEP"); keep != "" {
		n, err := strconv.ParseFloat(js.Trim(keep), 64)
		if err != nil || n != math.Trunc(n) || n < 1 || n > 3650 {
			return nil, errors.New("Invalid backup configuration (HAUSWART_BACKUP_KEEP: expected a whole number from 1 to 3650)")
		}
		out.Keep = int(n)
	}
	return out, nil
}

// backupFileName is in UTC, so that names sort by time.
func backupFileName(ms int64) string {
	return "hauswart-backup-" + time.UnixMilli(ms).UTC().Format(backupNameLayout) + ".db"
}

type backupFile struct {
	Name      string
	Size      int64
	CreatedAt int64
}

// listBackups is the backups in dir, newest first; other files are left alone.
func listBackups(dir string) ([]backupFile, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []backupFile
	for _, e := range entries {
		m := backupName.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		var at [6]int
		for i := range at {
			at[i], _ = strconv.Atoi(m[i+1])
		}
		info, err := os.Stat(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		created := time.Date(at[0], time.Month(at[1]), at[2], at[3], at[4], at[5], 0, time.UTC)
		out = append(out, backupFile{e.Name(), info.Size(), created.UnixMilli()})
	}
	slices.SortStableFunc(out, func(a, b backupFile) int { return cmp.Compare(b.CreatedAt, a.CreatedAt) })
	return out, nil
}

// pruneBackups deletes all but the newest keep backups (at least one stays) and answers the names it deleted.
func pruneBackups(dir string, keep int) ([]string, error) {
	backups, err := listBackups(dir)
	if err != nil {
		return nil, err
	}
	var gone []string
	for _, f := range backups[min(len(backups), max(keep, 1)):] {
		if err := os.Remove(filepath.Join(dir, f.Name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return gone, err
		}
		gone = append(gone, f.Name)
	}
	return gone, nil
}

// backupDue: the newest backup is a day old, or there is none.
func backupDue(dir string, now int64) (bool, error) {
	backups, err := listBackups(dir)
	return err == nil && (len(backups) == 0 || now-backups[0].CreatedAt >= (24*time.Hour).Milliseconds()), err
}

// writeFile makes a file through a partial one, so that an interrupted run leaves nothing half written.
func writeFile(path string, write func(partial string) error) error {
	partial := path + ".partial"
	if err := os.RemoveAll(partial); err != nil {
		return err
	}
	err := write(partial)
	if err == nil {
		err = os.Rename(partial, path)
	}
	if err != nil {
		return errors.Join(err, os.RemoveAll(partial))
	}
	return nil
}

// backupDatabase writes a consistent copy of the live database into the backup directory and drops the oldest ones.
func backupDatabase(c *app.Ctx, settings BackupSettings) (string, error) {
	if err := os.MkdirAll(settings.Dir, 0o777); err != nil {
		return "", err
	}
	name := backupFileName(c.Now)
	err := writeFile(filepath.Join(settings.Dir, name), func(partial string) error {
		_, err := c.DB.Exec("VACUUM INTO ?", partial)
		return err
	})
	if err != nil {
		return "", err
	}
	_, err = pruneBackups(settings.Dir, settings.Keep)
	return name, err
}

func copyFile(from, to string) (err error) {
	source, err := os.Open(from)
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := os.Create(to)
	if err != nil {
		return err
	}
	_, err = io.Copy(target, source)
	return errors.Join(err, target.Close())
}

// mirrorFiles copies the stored files and thumbnails that <backupDir>/files does not have yet. A name always means the
// same bytes, so a file that is there with the same size is not touched. Nothing is ever deleted from the mirror.
func mirrorFiles(root, backupDir string) (copied, skipped int, err error) {
	shards, err := os.ReadDir(root)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, 0, nil
	}
	if err != nil {
		return 0, 0, err
	}
	for _, shard := range shards {
		if !fileShard.MatchString(shard.Name()) {
			continue
		}
		dir := filepath.Join(root, shard.Name())
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			if err != nil {
				return copied, skipped, err
			}
			continue
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return copied, skipped, err
		}
		for _, e := range entries {
			if !mirrorName.MatchString(e.Name()) || !strings.HasPrefix(e.Name(), shard.Name()) {
				continue
			}
			source := filepath.Join(dir, e.Name())
			info, err := os.Stat(source)
			if err != nil {
				return copied, skipped, err
			}
			if !info.Mode().IsRegular() {
				continue
			}
			target := filepath.Join(backupDir, "files", shard.Name(), e.Name())
			if there, err := os.Stat(target); err == nil && there.Size() == info.Size() {
				skipped++
				continue
			}
			if err := os.MkdirAll(filepath.Dir(target), 0o777); err != nil {
				return copied, skipped, err
			}
			if err := writeFile(target, func(partial string) error { return copyFile(source, partial) }); err != nil {
				return copied, skipped, fmt.Errorf("copying a stored file: %w", err)
			}
			copied++
		}
	}
	return copied, skipped, nil
}

// RunBackup writes a database backup when the newest one is a day old, then copies the stored files the backup does not
// have (the database first, so that every file its rows name is copied right after). Each part fails on its own and is
// logged. To run a minute after the start and hourly from then on.
func RunBackup(c *app.Ctx) error {
	settings, err := ReadBackupSettings()
	if err != nil || settings == nil {
		return err
	}
	due, err := backupDue(settings.Dir, c.Now)
	name := ""
	if due {
		name, err = backupDatabase(c, *settings)
	}
	if err != nil {
		logs.Error("backup.database_failed", err)
	} else if due {
		logs.Info("backup.database", "name", name)
	}
	copied, skipped, err := mirrorFiles(files.Root(), settings.Dir)
	if err != nil {
		logs.Error("backup.files_failed", err)
	} else if copied > 0 {
		logs.Info("backup.files", "copied", copied, "skipped", skipped)
	}
	return nil
}
