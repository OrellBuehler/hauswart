package sheet

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"hash/crc32"
	"io"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

const (
	endSignature     = 0x06054b50
	centralSignature = 0x02014b50
	localSignature   = 0x04034b50
)

type zipEntry struct {
	name           string
	flags, method  uint16
	crc            uint32
	compressedSize int
	size           int
	localOffset    int
}

func le16(b []byte, at int) int    { return int(binary.LittleEndian.Uint16(b[at:])) }
func le32(b []byte, at int) uint32 { return binary.LittleEndian.Uint32(b[at:]) }

// centralDirectory is read by hand so that every declared size, flag and method is checked before a byte is unpacked.
// ZIP64 archives are refused: an xlsx of 5 MiB never needs one.
func centralDirectory(data []byte) ([]zipEntry, error) {
	end := -1
	for at, first := len(data)-22, max(0, len(data)-22-0xffff); at >= first; at-- {
		if le32(data, at) == endSignature {
			end = at
			break
		}
	}
	if end < 0 || le16(data, end+4) != 0 || le16(data, end+6) != 0 {
		return nil, unreadable()
	}
	count, size, offset := le16(data, end+10), le32(data, end+12), le32(data, end+16)
	if count == 0xffff || size == 0xffffffff || offset == 0xffffffff {
		return nil, unreadable()
	}
	if count > zipEntries {
		return nil, tooLarge("entries")
	}
	if int64(offset)+int64(size) > int64(end) {
		return nil, unreadable()
	}
	entries := make([]zipEntry, 0, count)
	at := int(offset)
	for range count {
		if at+46 > end || le32(data, at) != centralSignature {
			return nil, unreadable()
		}
		nameLength, extraLength, commentLength := le16(data, at+28), le16(data, at+30), le16(data, at+32)
		if at+46+nameLength > end {
			return nil, unreadable()
		}
		entries = append(entries, zipEntry{
			name:  decodeUTF8(data[at+46 : at+46+nameLength]),
			flags: uint16(le16(data, at+8)), method: uint16(le16(data, at+10)), crc: le32(data, at+16),
			compressedSize: int(le32(data, at+20)), size: int(le32(data, at+24)), localOffset: int(le32(data, at+42)),
		})
		at += 46 + nameLength + extraLength + commentLength
	}
	return entries, nil
}

// unpack gives the contents of an entry in exactly the size it declares, checked against its checksum.
func unpack(data []byte, entry zipEntry) ([]byte, error) {
	at := entry.localOffset
	if at+30 > len(data) || le32(data, at) != localSignature {
		return nil, unreadable()
	}
	start := at + 30 + le16(data, at+26) + le16(data, at+28)
	if start+entry.compressedSize > len(data) {
		return nil, unreadable()
	}
	out := data[start : start+entry.compressedSize]
	if entry.method == 8 {
		inflated := make([]byte, entry.size)
		r := flate.NewReader(bytes.NewReader(out))
		if _, err := io.ReadFull(r, inflated); err != nil {
			return nil, unreadable()
		}
		// Nothing may follow: a part that inflates beyond what it declares is refused.
		if n, err := r.Read(make([]byte, 1)); n != 0 || err != io.EOF {
			return nil, unreadable()
		}
		out = inflated
	}
	if len(out) != entry.size || crc32.ChecksumIEEE(out) != entry.crc {
		return nil, unreadable()
	}
	return out, nil
}

// archive holds the parts of an xlsx by their names in small letters, and counts what was declared for those read.
type archive struct {
	data  []byte
	parts map[string]zipEntry
	total int
}

// openArchive checks the whole directory: no encrypted entries, no backslashes, no two names that differ only in case.
func openArchive(data []byte) (*archive, error) {
	entries, err := centralDirectory(data)
	if err != nil {
		return nil, err
	}
	parts := make(map[string]zipEntry, len(entries))
	for _, entry := range entries {
		if strings.Contains(entry.name, `\`) {
			return nil, unreadable()
		}
		key := strings.ToLower(entry.name)
		if _, there := parts[key]; there {
			return nil, unreadable()
		}
		if entry.flags&1 != 0 {
			return nil, refuse(contract.CostImportErrorCodeEncrypted)
		}
		parts[key] = entry
	}
	return &archive{data: data, parts: parts}, nil
}

// read unpacks a part of at most limit bytes as text; ok is false when there is none of that name.
func (a *archive) read(name string, limit int) (text string, ok bool, err error) {
	entry, ok := a.parts[name]
	if !ok {
		return "", false, nil
	}
	if entry.method != 0 && entry.method != 8 {
		return "", false, unreadable()
	}
	a.total += entry.size
	if entry.size > limit || a.total > unzippedBytes {
		return "", false, tooLarge("unzipped")
	}
	data, err := unpack(a.data, entry)
	if err != nil {
		return "", false, err
	}
	return decodeUTF8(data), true, nil
}
