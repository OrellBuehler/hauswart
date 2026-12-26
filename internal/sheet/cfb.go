package sheet

import (
	"slices"
	"strings"
	"unicode/utf16"

	"github.com/orellbuehler/hauswart/internal/contract"
)

/*
 * The compound file around an .xls. SheetJS trusted its sector tables and directory, so the TypeScript parser walked them
 * first with a budget and refused what needed more: the same walks and budgets are here, and the one stream SheetJS would
 * have read is found by the same lookup.
 */

const (
	endOfChain = -2
	freeSector = -1
	// miniCutoff: streams at least this large live in the FAT, smaller ones in the mini stream.
	miniCutoff = 4096
)

type dirEntry struct {
	name  []uint16
	kind  byte
	start int
	size  int
	// left, right and child are the entry's links in the directory tree.
	left, right, child int
}

type compound struct {
	data        []byte
	size, count int
	// fat are the sectors that hold the allocation table.
	fat []int
	// chains are the sector chains by the sector they start at, as SheetJS lists them before it reads the directory.
	chains    map[int][]int
	miniStart int
	entries   []dirEntry
	paths     []string
}

// int32At is a little-endian int32; bytes past the end count as 0.
func int32At(b []byte, at int) int {
	var v uint32
	for i := range 4 {
		if at+i < len(b) {
			v |= uint32(b[at+i]) << (8 * i)
		}
	}
	return int(int32(v))
}

func (c *compound) sector(i int) ([]byte, bool) {
	if i < 0 || i >= c.count {
		return nil, false
	}
	return c.data[(i+1)*c.size : min((i+2)*c.size, len(c.data))], true
}

// next is the sector that follows j in its chain.
func (c *compound) next(j int) (int, bool) {
	at := j * 4 / c.size
	if at >= len(c.fat) {
		return 0, false
	}
	sector, ok := c.sector(c.fat[at])
	if !ok {
		return 0, false
	}
	return int32At(sector, j*4&(c.size-1)), true
}

func (c *compound) chain(start int) []int {
	if nodes, ok := c.chains[start]; ok {
		return nodes
	}
	var nodes []int
	for j, ok := start, true; ok && j >= 0; j, ok = c.next(j) {
		nodes = append(nodes, j)
	}
	return nodes
}

func (c *compound) join(nodes []int) []byte {
	var out []byte
	for _, i := range nodes {
		if sector, ok := c.sector(i); ok {
			out = append(out, sector...)
		}
	}
	return out
}

func openCompound(data []byte) (*compound, error) {
	if len(data) < 512 {
		return nil, unreadable()
	}
	major, shift := le16(data, 0x1a), le16(data, 0x1e)
	c := &compound{data: data, chains: map[int][]int{}}
	switch {
	case major == 3 && shift == 9:
		c.size = 512
	case major == 4 && shift == 12:
		c.size = 4096
	default:
		return nil, unreadable()
	}
	c.count = (len(data)+c.size-1)/c.size - 1

	for i := range 109 {
		q := int32At(data, 0x4c+4*i)
		if q < 0 {
			break
		}
		c.fat = append(c.fat, q)
	}
	difat, difatLeft := int32At(data, 0x44), int32At(data, 0x48)
	seenDifat := map[int]bool{}
	for difat != endOfChain && difat != freeSector {
		sector, ok := c.sector(difat)
		if !ok {
			break
		}
		if seenDifat[difat] {
			return nil, unreadable()
		}
		seenDifat[difat] = true
		for i := range c.size/4 - 1 {
			q := int32At(sector, 4*i)
			if q == endOfChain {
				break
			}
			c.fat = append(c.fat, q)
		}
		if difatLeft < 1 {
			break
		}
		difatLeft--
		difat = int32At(sector, c.size-4)
	}

	budget := 4*c.count + 64
	// A chain from every sector not yet part of one, each stopping at a sector it saw itself.
	dirStart := int32At(data, 0x30)
	walk := map[int]int{}
	for i := range c.count {
		k := i + dirStart
		if k >= c.count {
			k -= c.count
		}
		if walk[k] != 0 {
			continue
		}
		var nodes []int
		for j, ok := k, true; ok && j >= 0; {
			if budget--; budget < 0 {
				return nil, unreadable()
			}
			walk[j] = i + 1
			nodes = append(nodes, j)
			if j, ok = c.next(j); ok && walk[j] == i+1 {
				break
			}
		}
		c.chains[k] = nodes
	}

	// The chain of a large stream that does not start one of those is followed without a list, so loops are looked for.
	streams := map[int]int{}
	streamChain := func(start int) (int, error) {
		if nodes, ok := c.chains[start]; ok {
			return len(nodes), nil
		}
		if n, ok := streams[start]; ok {
			return n, nil
		}
		seen := map[int]bool{}
		for j, ok := start, true; ok && j >= 0; j, ok = c.next(j) {
			if budget--; budget < 0 || seen[j] {
				return 0, unreadable()
			}
			seen[j] = true
		}
		streams[start] = len(seen)
		return len(seen), nil
	}

	// contentLeft: SheetJS copied every entry's content while it read the directory, and the streams of a legitimate
	// file do not overlap, so together they read at most the file's size.
	contentLeft := len(data)
	for _, s := range c.chains[dirStart] {
		sector, ok := c.sector(s)
		if !ok {
			continue
		}
		for at := 0; at+128 <= len(sector); at += 128 {
			raw := sector[at : at+128]
			length := le16(raw, 64)
			if length > 64 {
				return nil, unreadable()
			}
			var name []uint16
			for i := range (length + 1) / 2 {
				if u := le16(raw, 2*i); u != 0 {
					name = append(name, uint16(u))
				}
			}
			start, size := int32At(raw, 116), int32At(raw, 120)
			empty := size < 0 && start < 0
			entry := dirEntry{
				name: name, kind: raw[66], start: start, size: size,
				left: int32At(raw, 68), right: int32At(raw, 72), child: int32At(raw, 76),
			}
			switch {
			case empty:
				entry.kind, entry.size = 0, 0
			case entry.kind == 5:
			case size >= miniCutoff:
				n, err := streamChain(start)
				if err != nil {
					return nil, err
				}
				contentLeft -= min(size, n*c.size)
			case size > 0:
				contentLeft -= (size + 63) / 64 * 64
			}
			if contentLeft < 0 {
				return nil, unreadable()
			}
			c.entries = append(c.entries, entry)
		}
	}

	paths, err := checkLinks(c.entries)
	if err != nil {
		return nil, err
	}
	c.paths = paths
	return c, c.checkHeader(difat, difatLeft)
}

// checkHeader is what SheetJS's reader of the container refused beyond the walks above.
func (c *compound) checkHeader(difat, difatLeft int) error {
	data := c.data
	listed := func(start int) bool {
		_, ok := c.chains[start]
		return ok
	}
	c.miniStart = int32At(data, 60)
	miniSectors, root := int32At(data, 64), c.entries[0].start
	if string(data[32:40]) != "\x06\x00\x00\x00\x00\x00\x00\x00" || c.size == 512 && int32At(data, 40) != 0 ||
		int32At(data, 56) != miniCutoff || difat == endOfChain && difatLeft != 0 ||
		len(c.fat) == 0 || !listed(c.fat[0]) ||
		miniSectors > 0 && c.miniStart != endOfChain && !listed(c.miniStart) ||
		miniSectors > 0 && root != endOfChain && !listed(root) {
		return unreadable()
	}
	return nil
}

// checkLinks wants a directory SheetJS could follow: one root entry, the first, without siblings, and a tree. It
// answers the full paths of the entries.
func checkLinks(entries []dirEntry) ([]string, error) {
	if len(entries) == 0 || entries[0].kind != 5 || entries[0].left != -1 || entries[0].right != -1 ||
		slices.ContainsFunc(entries[1:], func(e dirEntry) bool { return e.kind == 5 }) {
		return nil, unreadable()
	}
	paths, err := fullPaths(entries)
	if err != nil {
		return nil, err
	}
	return paths, checkTree(entries)
}

// fullPaths is SheetJS's build_full_paths, step for step and with its quirks, within a budget of steps and of characters:
// parent links that loop or a deep chain of entries would cost without end.
func fullPaths(entries []dirEntry) ([]string, error) {
	n := len(entries)
	for _, e := range entries {
		for _, link := range []int{e.left, e.right, e.child} {
			if link < -1 || link >= n {
				return nil, unreadable()
			}
		}
	}
	budget, chars := 8*n+64, 256*n+4096
	dad, queue, last := make([]int, n), make([]int, n), make([]int, n)
	paths := make([][]uint16, n)
	for i := range n {
		dad[i], queue[i], last[i] = i, i, i
		paths[i] = entries[i].name
	}
	left, right := 0, 0
	for j := 0; j < len(queue); j++ {
		if budget--; budget < 0 {
			return nil, unreadable()
		}
		i := queue[j]
		child := entries[i].child
		left, right = entries[i].left, entries[i].right
		if dad[i] == i {
			if left != -1 && dad[left] != left {
				dad[i] = dad[left]
			}
			if right != -1 && dad[right] != right {
				dad[i] = dad[right]
			}
		}
		if child != -1 {
			dad[child] = i
		}
		for _, link := range []int{left, right} {
			if link != -1 && i != dad[i] {
				dad[link] = dad[i]
				if last[link] < j {
					queue = append(queue, link)
					last[link] = len(queue) - 1
				}
			}
		}
	}
	// SheetJS reads the links of the last entry the loop above saw here, not those of i.
	for i := 1; i < n; i++ {
		if dad[i] != i {
			continue
		}
		if right != -1 && dad[right] != right {
			dad[i] = dad[right]
		} else if left != -1 && dad[left] != left {
			dad[i] = dad[left]
		}
	}
	for i := 1; i < n; i++ {
		if entries[i].kind == 0 {
			continue
		}
		var above [][]uint16
		if j := i; j != dad[j] {
			for {
				if budget--; budget < 0 {
					return nil, unreadable()
				}
				j = dad[j]
				above = append(above, paths[j])
				if chars -= len(paths[j]) + 1; chars < 0 {
					return nil, unreadable()
				}
				if j == 0 || dad[j] == -1 || j == dad[j] {
					break
				}
			}
		}
		if len(above) > 0 {
			var path []uint16
			for _, part := range slices.Backward(above) {
				path = append(append(path, part...), '/')
			}
			paths[i] = append(path, paths[i]...)
		}
		dad[i] = -1
	}
	out := make([]string, n)
	for i, path := range paths {
		out[i] = string(utf16.Decode(path))
		if i == 0 || entries[i].kind != 2 {
			out[i] += "/"
		}
	}
	return out, nil
}

// checkTree wants every link to name another entry (-1 and 0 stand for none), no entry named twice, and every entry
// that links somewhere reached from the root.
func checkTree(entries []dirEntry) error {
	n := len(entries)
	links := func(i int) []int { return []int{entries[i].left, entries[i].right, entries[i].child} }
	none := func(link int) bool { return link == -1 || link == 0 }
	incoming := make([]bool, n)
	for i := range n {
		for _, link := range links(i) {
			if none(link) {
				continue
			}
			if link < 0 || link >= n || link == i || incoming[link] {
				return unreadable()
			}
			incoming[link] = true
		}
	}
	reached := make([]bool, n)
	reached[0] = true
	for queue := []int{0}; len(queue) > 0; {
		i := queue[len(queue)-1]
		queue = queue[:len(queue)-1]
		for _, link := range links(i) {
			if none(link) {
				continue
			}
			if reached[link] {
				return unreadable()
			}
			reached[link] = true
			queue = append(queue, link)
		}
	}
	for i := range n {
		if !reached[i] && slices.ContainsFunc(links(i), func(link int) bool { return !none(link) }) {
			return unreadable()
		}
	}
	return nil
}

// find is SheetJS's CFB.find: by full path when the path has a slash, else by name, without regard to case; then again
// with the control characters some names start with written as "!". -1 when there is none.
func (c *compound) find(path string) int {
	full := make([]string, len(c.paths))
	names := make([]string, len(c.paths))
	for i, p := range c.paths {
		full[i] = strings.ToUpper(p)
		parts := strings.Split(full[i], "/")
		at := len(parts) - 1
		if strings.HasSuffix(p, "/") {
			at--
		}
		names[i] = parts[max(at, 0)]
	}
	qualified := strings.Contains(path, "/")
	if strings.HasPrefix(path, "/") {
		path = strings.TrimSuffix(full[0], "/") + path
	}
	key := strings.ToUpper(path)
	in := names
	if qualified {
		in = full
	}
	if at := slices.Index(in, key); at >= 0 {
		return at
	}
	control := func(r rune) bool { return r >= 1 && r <= 6 }
	plain := strings.IndexFunc(key, control) < 0
	norm := func(s string) string {
		return strings.Map(func(r rune) rune {
			switch {
			case r == 0:
				return -1
			case plain && control(r):
				return '!'
			}
			return r
		}, s)
	}
	key = norm(key)
	for i := range full {
		if norm(full[i]) == key || norm(names[i]) == key {
			return i
		}
	}
	return -1
}

// content is what SheetJS holds as the contents of an entry.
func (c *compound) content(at int) []byte {
	e := c.entries[at]
	if e.kind == 5 || e.size <= 0 {
		return nil
	}
	if e.size >= miniCutoff {
		out := c.join(c.chain(e.start))
		return out[:min(e.size, len(out))]
	}
	// A small stream lives in the mini stream, the root entry's. SheetJS only has a chain it has listed by then.
	listed := func(start int) bool {
		_, ok := c.chains[start]
		return ok || slices.ContainsFunc(c.entries[:at], func(e dirEntry) bool {
			return e.kind != 5 && e.size >= miniCutoff && e.start == start
		})
	}
	root := c.entries[0].start
	if root == endOfChain || e.start == endOfChain || !listed(root) || !listed(c.miniStart) {
		return nil
	}
	payload, table := c.join(c.chain(root)), c.join(c.chain(c.miniStart))
	var out []byte
	for i, left := e.start, e.size; left > 0 && i >= 0; i, left = int32At(table, i*4), left-64 {
		from := min(i*64, len(payload))
		out = append(out, payload[from:min(from+64, len(payload))]...)
	}
	return out[:min(e.size, len(out))]
}

func readXls(data []byte) (*book, error) {
	c, err := openCompound(data)
	if err != nil {
		return nil, err
	}
	// A password protected xlsx, and what SheetJS's xls reader takes for one.
	if c.find("EncryptedPackage") >= 0 || c.find("EncryptionInfo") >= 0 || c.find("/encryption") >= 0 {
		return nil, refuse(contract.CostImportErrorCodeEncrypted)
	}
	at := c.find("/Workbook")
	if at < 0 {
		at = c.find("/Book")
	}
	if at < 0 {
		return nil, refuse(contract.CostImportErrorCodeUnsupportedType)
	}
	stream := c.content(at)
	if c.entries[at].kind != 2 || len(stream) == 0 {
		return nil, unreadable()
	}
	return readBiff(stream)
}
