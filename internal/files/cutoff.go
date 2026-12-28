package files

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"slices"

	"github.com/deepteams/webp"
)

// Pictures whose file ends early (some cameras leave out the end marker, some transfers break off) are taken with what is
// there. The decoders give up on them, so they get a file that is whole.

// decodeCutJPEG decodes as many rows of blocks as are readable, up to the end or to a damage, and leaves the rest black.
func decodeCutJPEG(data []byte, width, height int) (image.Image, error) {
	end := []byte{0xff, 0xd9}
	whole := slices.Concat(data, end)
	if img, err := jpeg.Decode(bytes.NewReader(whole)); err == nil {
		return img, nil
	}
	var frame []byte
	progressive := false
	jpegSegments(whole, func(marker byte, body []byte) {
		if marker >= 0xc0 && marker <= 0xc2 && len(body) >= 6 && len(body) >= 6+3*int(body[5]) {
			frame, progressive = body, marker == 0xc2
		}
	})
	if frame == nil || int(binary.BigEndian.Uint16(frame[1:])) != height || int(binary.BigEndian.Uint16(frame[3:])) != width {
		return nil, errCorrupt
	}
	if progressive {
		// Every scan covers the whole picture, more finely each time: do without the one that is cut off.
		last := max(0, bytes.LastIndex(data, []byte{0xff, 0xda}))
		return jpeg.Decode(bytes.NewReader(slices.Concat(data[:last], end)))
	}
	block := 8
	for i := range int(frame[5]) {
		block = max(block, 8*int(frame[7+3*i]&15))
	}
	// The decoder skips what follows the rows that the header states: look for the most that it can read.
	var top image.Image
	rows := (height + block - 1) / block
	readable := func(n int) bool {
		if n <= 0 {
			return true
		}
		binary.BigEndian.PutUint16(frame[1:], uint16(min(height, n*block)))
		img, err := jpeg.Decode(bytes.NewReader(whole))
		if err == nil {
			top = img
		}
		return err == nil
	}
	// From the end, because most of these files lack little.
	few, enough := 0, 1
	for !readable(rows - enough) {
		few, enough = enough, 2*enough
	}
	for enough-few > 1 {
		if middle := (few + enough) / 2; readable(rows - middle) {
			enough = middle
		} else {
			few = middle
		}
	}
	if top == nil {
		return nil, errCorrupt
	}
	return place(top, image.Point{}, width, height, color.Black), nil
}

var pngEnd = []byte("\x00\x00\x00\x00IEND\xaeB`\x82")

// decodeCutPNG decodes the pixels that are there and takes zeros for the others: black, transparent or the first colour of
// the palette.
func decodeCutPNG(data []byte) (image.Image, error) {
	if _, err := png.DecodeConfig(bytes.NewReader(data)); err != nil {
		return nil, errCorrupt
	}
	whole := bytes.NewBuffer(slices.Clone(data[:8]))
	var pixels []io.Reader
	pngChunks(data, func(id string, body []byte) {
		switch id {
		case "IHDR", "PLTE", "tRNS":
			writePNGChunk(whole, id, body)
		case "IDAT":
			pixels = append(pixels, bytes.NewReader(body))
		}
	})
	inflate, err := zlib.NewReader(io.MultiReader(pixels...))
	if err != nil {
		return nil, errCorrupt
	}
	var packed bytes.Buffer
	deflate, err := zlib.NewWriterLevel(&packed, zlib.BestSpeed)
	if err != nil {
		return nil, err
	}
	size := pngPixelBytes(data[16:29])
	n, err := io.Copy(deflate, io.LimitReader(inflate, size))
	if n < 2 || err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, errCorrupt
	}
	if _, err := io.CopyN(deflate, zeros{}, size-n); err != nil {
		return nil, err
	}
	if err := deflate.Close(); err != nil {
		return nil, err
	}
	writePNGChunk(whole, "IDAT", packed.Bytes())
	whole.Write(pngEnd)
	return png.Decode(whole)
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

// pngChunks calls f with every chunk of a PNG, the last one as far as it is there.
func pngChunks(data []byte, f func(id string, body []byte)) {
	for data = data[min(8, len(data)):]; len(data) >= 8; {
		n := int(min(uint64(binary.BigEndian.Uint32(data)), uint64(len(data)-8)))
		f(string(data[4:8]), data[8:8+n])
		data = data[min(8+n+4, len(data)):]
	}
}

func writePNGChunk(out *bytes.Buffer, id string, body []byte) {
	named := slices.Concat([]byte(id), body)
	out.Write(binary.BigEndian.AppendUint32(nil, uint32(len(body))))
	out.Write(named)
	out.Write(binary.BigEndian.AppendUint32(nil, crc32.ChecksumIEEE(named)))
}

// pngPixelBytes is how long the pixels are before their compression: per row a filter byte and the row, in each pass.
func pngPixelBytes(header []byte) int64 {
	width, height := int64(binary.BigEndian.Uint32(header)), int64(binary.BigEndian.Uint32(header[4:]))
	depth, kind, interlaced := int64(header[8]), header[9], header[12] == 1
	channels := map[byte]int64{0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[kind]
	passes := [][4]int64{{0, 0, 1, 1}} // first column and row, steps
	if interlaced {
		passes = [][4]int64{{0, 0, 8, 8}, {4, 0, 8, 8}, {0, 4, 4, 8}, {2, 0, 4, 4}, {0, 2, 2, 4}, {1, 0, 2, 2}, {0, 1, 1, 2}}
	}
	total := int64(0)
	for _, p := range passes {
		w, h := (width-p[0]+p[2]-1)/p[2], (height-p[1]+p[3]-1)/p[3]
		if w > 0 && h > 0 {
			total += h * (1 + (w*channels*depth+7)/8)
		}
	}
	return total
}

// decodeCutWebP lengthens the chunk that is cut off, for which the decoder makes up more of the same.
func decodeCutWebP(data []byte) (image.Image, error) {
	const spare = 16 << 20
	at := 12
	for at+8 <= len(data) {
		n := int64(binary.LittleEndian.Uint32(data[at+4:]))
		if int64(at)+8+n > int64(len(data)) {
			break
		}
		at += int(8 + n + n%2)
	}
	if at+8 > len(data) {
		return nil, errCorrupt
	}
	// The first part of a lossy picture says how its blocks are made. Without all of it there is nothing to see.
	if body := data[at+8:]; string(data[at:at+4]) == "VP8 " && (len(body) < 10 || len(body) < 10+uint24(body)>>5) {
		return nil, errCorrupt
	}
	whole := append(slices.Clip(data), make([]byte, spare+len(data)%2)...)
	binary.LittleEndian.PutUint32(whole[4:], uint32(len(whole)-8))
	binary.LittleEndian.PutUint32(whole[at+4:], uint32(len(whole)-at-8))
	// In a lossless picture some bits mean copies past its end, which are other ones in each file.
	for _, filler := range []byte{0, 0xff, 0x55, 0xaa} {
		for i := len(data); i < len(whole); i++ {
			whole[i] = filler
		}
		if img, err := webp.Decode(bytes.NewReader(whole)); err == nil {
			return img, nil
		}
	}
	return nil, errCorrupt
}
