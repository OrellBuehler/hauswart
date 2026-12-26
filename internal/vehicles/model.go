package vehicles

import (
	"bytes"
	"encoding/binary"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"math"
	"slices"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// The check of an uploaded 3D model: bytes in, a verdict out. The file is hostile until this says otherwise, so the check
// reads the container, parses the one JSON chunk once it is known to be small and walks nothing but the lists named
// below. Of the BIN chunk it reads only the headers of embedded images, and nothing it allocates grows with a number it
// has read before that number was compared with the real length of the file.
//
// A model the Garage can show is a binary glTF 2 (`.glb`) with a JSON chunk of at most contract.MaxModelJSONBytes and at
// most one BIN chunk; self-contained (no `uri`, `data:` included, no second buffer); needing no decoder (Draco, meshopt
// and Basis Universal need WebAssembly, which the app's policy forbids); bounded in what a loader allocates for it (no
// sparse accessor, every accessor inside its buffer view and that inside the BIN chunk, images PNG or JPEG of bounded
// size); and of at most contract.MaxModelBytes.

const (
	glbMagic         = 0x46546c67 // "glTF"
	containerVersion = 2
	headerBytes      = 12
	chunkHeaderBytes = 8
	chunkJSON        = 0x4e4f534a // "JSON"
	chunkBin         = 0x004e4942 // "BIN\0"
	// maxBounds: `min` and `max` of an accessor have one number per component, 16 at most.
	maxBounds = 16
	// maxJPEGSegments are looked at before a JPEG is called unreadable.
	maxJPEGSegments = 512
)

// ModelCheck is the verdict on a model file.
type ModelCheck struct {
	// Code is why the file is refused, "" when it is fine.
	Code string
	// Extension is named for unsupported_extension.
	Extension string
	// Nodes are the names of the nodes: in file order, each once, none empty, cut to contract.MaxModelNodeNameLength, at
	// most contract.MaxModelNodes.
	Nodes []string
}

func refused(code string) ModelCheck { return ModelCheck{Code: code} }

type chunk struct {
	kind uint32
	// the data, [start, end)
	start, end int
}

// readChunk is the chunk at offset, nil when the file ends there; false when the chunk does not fit.
func readChunk(data []byte, offset int) (*chunk, bool) {
	if offset == len(data) {
		return nil, true
	}
	if offset+chunkHeaderBytes > len(data) {
		return nil, false
	}
	start := offset + chunkHeaderBytes
	// Compared with what is left of the file before anything is made of it: a chunk that claims 4 GB is just refused.
	length := binary.LittleEndian.Uint32(data[offset:])
	if uint64(length) > uint64(len(data)-start) {
		return nil, false
	}
	return &chunk{binary.LittleEndian.Uint32(data[offset+4:]), start, start + int(length)}, true
}

// objectList reads a list the loader indexes by number: a real array of objects, or absent.
func objectList(raw jsontext.Value) ([]*schema.Obj, bool) {
	if raw == nil {
		return nil, true
	}
	v, err := schema.ParseJSON(raw)
	list, ok := v.([]any)
	if err != nil || !ok {
		return nil, false
	}
	out := make([]*schema.Obj, len(list))
	for i, item := range list {
		if out[i], ok = item.(*schema.Obj); !ok {
			return nil, false
		}
	}
	return out, true
}

func isList(raw jsontext.Value) bool { return raw == nil || raw[0] == '[' }

// names are the texts of an extension list; anything else in it names nothing.
func names(raw jsontext.Value) []string {
	if raw == nil {
		return nil
	}
	var out []string
	v, _ := schema.ParseJSON(raw)
	list, _ := v.([]any)
	for _, item := range list {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// count is a finite, non-negative, safe integer: what a count, an offset or a length must be.
func count(v any) (int64, bool) {
	f, ok := v.(float64)
	if !ok || f < 0 || f != math.Trunc(f) || f > 1<<53-1 {
		return 0, false
	}
	return int64(f), true
}

// optionalCount is fallback when the key is absent.
func optionalCount(o *schema.Obj, key string, fallback int64) (int64, bool) {
	if !o.Has(key) {
		return fallback, true
	}
	return count(o.Get(key))
}

type bufferView struct {
	offset, length int64
	// stride is -1 without one.
	stride int64
}

// bufferViews are the views, each inside the BIN chunk.
func bufferViews(list []*schema.Obj, binLength int64) ([]bufferView, bool) {
	out := make([]bufferView, len(list))
	for i, entry := range list {
		length, ok1 := count(entry.Get("byteLength"))
		offset, ok2 := optionalCount(entry, "byteOffset", 0)
		stride, ok3 := optionalCount(entry, "byteStride", -1)
		if entry.Get("buffer") != 0.0 || !ok1 || !ok2 || !ok3 || offset+length > binLength {
			return nil, false
		}
		out[i] = bufferView{offset, length, stride}
	}
	return out, true
}

func isFiniteList(v any) bool {
	list, ok := v.([]any)
	return ok && len(list) <= maxBounds && !slices.ContainsFunc(list, func(item any) bool {
		f, ok := item.(float64)
		return !ok || math.IsInf(f, 0) || math.IsNaN(f)
	})
}

var componentsOfType = map[string]int64{"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}

// accessorFits: on a buffer view, with known types and its elements inside that view. The matrix padding of glTF is not
// counted: the check is a lower bound, not an interpreter.
func accessorFits(a *schema.Obj, views []bufferView) bool {
	index, ok := count(a.Get("bufferView"))
	if !ok || index >= int64(len(views)) {
		return false
	}
	var size int64
	switch a.Get("componentType") {
	case 5120.0, 5121.0:
		size = 1
	case 5122.0, 5123.0:
		size = 2
	case 5125.0, 5126.0:
		size = 4
	default:
		return false
	}
	kind, _ := a.Get("type").(string)
	components, ok1 := componentsOfType[kind]
	n, ok2 := count(a.Get("count"))
	offset, ok3 := optionalCount(a, "byteOffset", 0)
	if !ok1 || !ok2 || !ok3 || a.Has("min") && !isFiniteList(a.Get("min")) || a.Has("max") && !isFiniteList(a.Get("max")) {
		return false
	}
	view, element := views[index], size*components
	stride := view.stride
	if stride < 0 {
		stride = element
	}
	room := view.length - offset
	if n == 0 {
		return room >= 0
	}
	// (n-1)*stride + element <= room, without a product that could overflow.
	return stride >= element && element <= room && n-1 <= (room-element)/stride
}

var pngSignature = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}

// pngSize is width and height from the IHDR chunk; false when the bytes are no PNG with one.
func pngSize(data []byte) (w, h uint32, ok bool) {
	if len(data) < 24 || !bytes.HasPrefix(data, pngSignature) || binary.BigEndian.Uint32(data[8:]) != 13 ||
		string(data[12:16]) != "IHDR" {
		return 0, 0, false
	}
	return binary.BigEndian.Uint32(data[16:]), binary.BigEndian.Uint32(data[20:]), true
}

// jpegSize is width and height from the first frame header (SOF), looked for in a bounded scan.
func jpegSize(data []byte) (w, h uint32, ok bool) {
	if len(data) < 4 || data[0] != 0xff || data[1] != 0xd8 {
		return 0, 0, false
	}
	at := 2
	for range maxJPEGSegments {
		for at+1 < len(data) && data[at] == 0xff && data[at+1] == 0xff {
			at++
		}
		if at+4 > len(data) || data[at] != 0xff {
			break
		}
		marker := data[at+1]
		if marker == 0x01 || marker >= 0xd0 && marker <= 0xd8 {
			at += 2
			continue
		}
		if marker == 0xd9 || marker == 0xda {
			break
		}
		length := int(binary.BigEndian.Uint16(data[at+2:]))
		if length < 2 {
			break
		}
		if marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc {
			if length < 8 || at+9 > len(data) {
				break
			}
			return uint32(binary.BigEndian.Uint16(data[at+7:])), uint32(binary.BigEndian.Uint16(data[at+5:])), true
		}
		at += 2 + length
	}
	return 0, 0, false
}

// imageRefusal: every embedded image is a PNG or JPEG of readable, bounded size; else the refusal code.
func imageRefusal(images []*schema.Obj, views []bufferView, bin []byte) string {
	var pixels int64
	for _, image := range images {
		index, ok := count(image.Get("bufferView"))
		if !ok || index >= int64(len(views)) {
			return contract.VehicleModelRefusalCodeInvalidImage
		}
		data := bin[views[index].offset:][:views[index].length]
		w, h, ok := pngSize(data)
		if !ok {
			w, h, ok = jpegSize(data)
		}
		if !ok || w == 0 || h == 0 {
			return contract.VehicleModelRefusalCodeInvalidImage
		}
		if w > contract.MaxModelImageSide || h > contract.MaxModelImageSide {
			return contract.VehicleModelRefusalCodeImageTooLarge
		}
		if pixels += int64(w) * int64(h); pixels > contract.MaxModelImagePixels {
			return contract.VehicleModelRefusalCodeImageTooLarge
		}
	}
	return ""
}

func nodeNames(nodes []*schema.Obj) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, node := range nodes {
		if len(out) == contract.MaxModelNodes {
			break
		}
		name, _ := node.Get("name").(string)
		if js.Trim(name) == "" {
			continue
		}
		if utf8.RuneCountInString(name) > contract.MaxModelNodeNameLength {
			name = string([]rune(name)[:contract.MaxModelNodeNameLength])
		}
		if !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

// CheckModel checks an uploaded model file.
func CheckModel(data []byte) ModelCheck {
	switch {
	case len(data) > contract.MaxModelBytes:
		return refused(contract.VehicleModelRefusalCodeTooLarge)
	case len(data) < headerBytes || binary.LittleEndian.Uint32(data) != glbMagic:
		return refused(contract.VehicleModelRefusalCodeNotGlb)
	case binary.LittleEndian.Uint32(data[4:]) != containerVersion:
		return refused(contract.VehicleModelRefusalCodeUnsupportedContainerVersion)
	case uint64(binary.LittleEndian.Uint32(data[8:])) != uint64(len(data)):
		return refused(contract.VehicleModelRefusalCodeLengthMismatch)
	}
	first, fits := readChunk(data, headerBytes)
	if !fits {
		return refused(contract.VehicleModelRefusalCodeChunkOutOfBounds)
	}
	if first == nil || first.kind != chunkJSON {
		return refused(contract.VehicleModelRefusalCodeFirstChunkNotJSON)
	}
	// After the JSON chunk: nothing, or one BIN chunk and then nothing. A loader reads the last JSON or BIN chunk of a
	// file, so a second one would show something other than what was checked.
	var bin []byte
	second, fits := readChunk(data, first.end)
	if !fits {
		return refused(contract.VehicleModelRefusalCodeChunkOutOfBounds)
	}
	if second != nil {
		if second.kind != chunkBin {
			return refused(contract.VehicleModelRefusalCodeUnexpectedChunk)
		}
		third, fits := readChunk(data, second.end)
		if !fits {
			return refused(contract.VehicleModelRefusalCodeChunkOutOfBounds)
		}
		if third != nil {
			return refused(contract.VehicleModelRefusalCodeUnexpectedChunk)
		}
		bin = data[second.start:second.end]
	}
	if first.end-first.start > contract.MaxModelJSONBytes {
		return refused(contract.VehicleModelRefusalCodeJSONTooLarge)
	}
	return checkGLTF(data[first.start:first.end], bin)
}

// asParsed reads JSON as leniently as JSON.parse does.
var asParsed = []jsontext.Options{jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true)}

// maxDepth is below the nesting jsontext reads; JSON.parse has no such limit.
const maxDepth = 5000

// flatten cuts out every value nested deeper than that, checks it on its own and leaves null in its place. Nothing the
// model check reads lies that deep.
func flatten(text []byte) ([]byte, bool) {
	var closers []byte
	parts := [][]byte{make([]byte, 0, len(text))}
	inString, escaped := false, false
	for _, b := range text {
		closing := false
		switch {
		case inString:
			inString = escaped || b != '"'
			escaped = !escaped && b == '\\'
		case b == '"':
			inString = true
		case b == '[' || b == '{':
			closers = append(closers, b+2) // ']' follows '[' by two, as '}' does '{'
			if len(closers)%maxDepth == 0 {
				parts = append(parts, nil)
			}
		case b == ']' || b == '}':
			if len(closers) == 0 || closers[len(closers)-1] != b {
				return nil, false
			}
			closing = true
		}
		last := len(parts) - 1
		parts[last] = append(parts[last], b)
		if !closing {
			continue
		}
		if len(closers)%maxDepth == 0 {
			if !jsontext.Value(parts[last]).IsValid(asParsed...) {
				return nil, false
			}
			parts = parts[:last]
			parts[last-1] = append(parts[last-1], "null"...)
		}
		closers = closers[:len(closers)-1]
	}
	return parts[0], len(parts) == 1
}

func checkGLTF(text, bin []byte) ModelCheck {
	invalid := refused(contract.VehicleModelRefusalCodeInvalidJSON)
	// The top level only: what the check does not read is not turned into values.
	text = bytes.TrimPrefix(text, []byte("\ufeff"))
	var top map[string]jsontext.Value
	flat, ok := flatten(text)
	if !ok || !utf8.Valid(text) || json.Unmarshal(flat, &top, asParsed...) != nil || top == nil {
		return invalid
	}
	var version string
	if raw := top["asset"]; raw != nil {
		v, _ := schema.ParseJSON(raw)
		if asset, ok := v.(*schema.Obj); ok {
			version, _ = asset.Get("version").(string)
		}
	}
	if len(version) < 2 || version[:2] != "2." {
		return refused(contract.VehicleModelRefusalCodeUnsupportedGltfVersion)
	}

	// The lists a loader indexes by number are read only as real arrays: an object with numeric keys would answer
	// `buffers[0]` as well and hide a uri or a second buffer from the checks below.
	lists := map[string][]*schema.Obj{}
	for _, key := range []string{"buffers", "bufferViews", "images", "accessors", "nodes"} {
		list, ok := objectList(top[key])
		if !ok {
			return invalid
		}
		lists[key] = list
	}
	for _, key := range []string{"textures", "meshes", "materials", "extensionsUsed", "extensionsRequired"} {
		if !isList(top[key]) {
			return invalid
		}
	}
	hasURI := func(o *schema.Obj) bool { return o.Has("uri") }
	if len(lists["buffers"]) > 1 || slices.ContainsFunc(lists["buffers"], hasURI) || slices.ContainsFunc(lists["images"], hasURI) {
		return refused(contract.VehicleModelRefusalCodeExternalData)
	}
	used, required := names(top["extensionsUsed"]), names(top["extensionsRequired"])
	meshopt := slices.ContainsFunc(lists["bufferViews"], func(view *schema.Obj) bool {
		extensions, ok := view.Get("extensions").(*schema.Obj)
		return ok && extensions.Has(contract.VehicleModelExtensionExtMeshoptCompression)
	})
	for _, extension := range contract.VehicleModelExtensions {
		needed := slices.Contains(used, extension) || slices.Contains(required, extension)
		if extension == contract.VehicleModelExtensionExtMeshoptCompression {
			needed = slices.Contains(required, extension) || meshopt
		}
		if needed {
			return ModelCheck{Code: contract.VehicleModelRefusalCodeUnsupportedExtension, Extension: extension}
		}
	}
	if slices.ContainsFunc(lists["accessors"], func(a *schema.Obj) bool { return a.Has("sparse") }) {
		return refused(contract.VehicleModelRefusalCodeSparseAccessor)
	}
	views, ok := bufferViews(lists["bufferViews"], int64(len(bin)))
	if !ok || slices.ContainsFunc(lists["accessors"], func(a *schema.Obj) bool { return !accessorFits(a, views) }) {
		return refused(contract.VehicleModelRefusalCodeInvalidAccessor)
	}
	if code := imageRefusal(lists["images"], views, bin); code != "" {
		return refused(code)
	}
	return ModelCheck{Nodes: nodeNames(lists["nodes"])}
}
