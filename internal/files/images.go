package files

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"

	"github.com/deepteams/webp"
	"github.com/deepteams/webp/animation"
)

// Images are decoded, turned upright, capped in size and encoded again, which drops all metadata (EXIF with GPS, XMP,
// text chunks, colour profiles). The pixel count is checked from the header before anything is decoded.
const (
	maxPixels     = 50_000_000
	maxDimension  = 4000
	thumbnailSize = 480
	jpegQuality   = 85
	thumbQuality  = 80
)

// decoding bounds how many images are held decoded at once.
var decoding = make(chan struct{}, 2)

// ImageSize reads the pixel size from the header of a PNG, JPEG or WebP.
func ImageSize(data []byte, mime string) (width, height int, err error) {
	u8 := func(i int) int {
		if i < len(data) {
			return int(data[i])
		}
		return -1
	}
	switch mime {
	case "image/png":
		if len(data) < 24 {
			return 0, 0, errCorrupt
		}
		width, height = int(binary.BigEndian.Uint32(data[16:])), int(binary.BigEndian.Uint32(data[20:]))
	case "image/jpeg":
		for i := 2; ; {
			for u8(i) == 0xff && u8(i+1) == 0xff {
				i++
			}
			marker := u8(i + 1)
			if u8(i) != 0xff || marker < 0 {
				return 0, 0, errCorrupt
			}
			if marker == 0xd8 || marker == 0x01 || marker >= 0xd0 && marker <= 0xd7 {
				i += 2
				continue
			}
			if marker == 0xd9 || marker == 0xda || i+4 > len(data) {
				return 0, 0, errCorrupt
			}
			length := int(binary.BigEndian.Uint16(data[i+2:]))
			if marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc {
				if i+9 > len(data) {
					return 0, 0, errCorrupt
				}
				height, width = int(binary.BigEndian.Uint16(data[i+5:])), int(binary.BigEndian.Uint16(data[i+7:]))
				break
			}
			if length < 2 {
				return 0, 0, errCorrupt
			}
			i += 2 + length
		}
	case "image/webp":
		if len(data) < 30 {
			return 0, 0, errCorrupt
		}
		switch string(data[12:16]) {
		case "VP8X":
			width = 1 + (u8(24) | u8(25)<<8 | u8(26)<<16)
			height = 1 + (u8(27) | u8(28)<<8 | u8(29)<<16)
		case "VP8 ", "VP8L":
			var ok bool
			if width, height, ok = webpFrameSize(string(data[12:16]), data[20:]); !ok {
				return 0, 0, errCorrupt
			}
		default:
			return 0, 0, errCorrupt
		}
	default:
		return 0, 0, errCorrupt
	}
	if width <= 0 || height <= 0 {
		return 0, 0, errCorrupt
	}
	return width, height, nil
}

// webpFrameSize reads the size a VP8 or VP8L bitstream states.
func webpFrameSize(chunk string, data []byte) (int, int, bool) {
	switch {
	case chunk == "VP8 " && len(data) >= 10 && data[3] == 0x9d && data[4] == 0x01 && data[5] == 0x2a:
		return int(binary.LittleEndian.Uint16(data[6:]) & 0x3fff), int(binary.LittleEndian.Uint16(data[8:]) & 0x3fff), true
	case chunk == "VP8L" && len(data) >= 5 && data[0] == 0x2f:
		bits := binary.LittleEndian.Uint32(data[1:])
		return int(bits&0x3fff) + 1, int(bits>>14&0x3fff) + 1, true
	}
	return 0, 0, false
}

// webpChunks calls f with every chunk of a RIFF body.
func webpChunks(body []byte, f func(id string, data []byte)) {
	for len(body) >= 8 {
		n := int(min(uint64(binary.LittleEndian.Uint32(body[4:])), uint64(len(body)-8)))
		f(string(body[:4]), body[8:8+n])
		body = body[min(8+n+n%2, len(body)):]
	}
}

func tooLarge(width, height int) bool { return height > 0 && width > maxPixels/height }

// framesFit: a small canvas must not hide a huge frame, which the decoder would allocate.
func framesFit(body []byte) bool {
	ok := true
	webpChunks(body, func(id string, data []byte) {
		if id == "ANMF" && len(data) > 16 {
			ok = ok && framesFit(data[16:])
		} else if w, h, is := webpFrameSize(id, data); is && tooLarge(w, h) {
			ok = false
		}
	})
	return ok
}

// orientation is the EXIF orientation of a JPEG or WebP, 1 when there is none.
func orientation(data []byte, mime string) int {
	var tiff []byte
	switch mime {
	case "image/jpeg":
		for i := 2; i+4 <= len(data) && data[i] == 0xff && data[i+1] != 0xda; {
			if data[i+1] == 0xff {
				i++
				continue
			}
			if data[i+1] == 0x01 || data[i+1] >= 0xd0 && data[i+1] <= 0xd8 {
				i += 2
				continue
			}
			end := min(i+2+int(binary.BigEndian.Uint16(data[i+2:])), len(data))
			if data[i+1] == 0xe1 && end >= i+10 && string(data[i+4:i+10]) == "Exif\x00\x00" {
				tiff = data[i+10 : end]
				break
			}
			i = max(end, i+4)
		}
	case "image/webp":
		webpChunks(data[12:], func(id string, chunk []byte) {
			if id == "EXIF" {
				tiff = chunk
			}
		})
	}
	var order binary.ByteOrder = binary.LittleEndian
	if len(tiff) < 8 {
		return 1
	}
	if string(tiff[:2]) == "MM" {
		order = binary.BigEndian
	} else if string(tiff[:2]) != "II" {
		return 1
	}
	if order.Uint16(tiff[2:]) != 42 {
		return 1
	}
	at := uint64(order.Uint32(tiff[4:]))
	if at+2 > uint64(len(tiff)) {
		return 1
	}
	for i, n := at+2, int(order.Uint16(tiff[at:])); n > 0 && i+12 <= uint64(len(tiff)); i, n = i+12, n-1 {
		if order.Uint16(tiff[i:]) == 0x0112 && order.Uint16(tiff[i+2:]) == 3 {
			if o := int(order.Uint16(tiff[i+8:])); o >= 1 && o <= 8 {
				return o
			}
		}
	}
	return 1
}

// picture is a decoded image with the orientation it is to be shown in.
type picture struct {
	img         image.Image
	orientation int
}

// size is the size as shown.
func (p picture) size() (int, int) {
	b := p.img.Bounds()
	if p.orientation >= 5 {
		return b.Dy(), b.Dx()
	}
	return b.Dx(), b.Dy()
}

// scaled is the picture turned upright at width×height, which are at most its own.
func (p picture) scaled(width, height int) *image.NRGBA {
	if p.orientation >= 5 {
		width, height = height, width
	}
	return turn(shrink(p.img, width, height), p.orientation)
}

func decode(data []byte, mime string) (picture, error) {
	var img image.Image
	var err error
	switch mime {
	case "image/jpeg":
		img, err = jpeg.Decode(bytes.NewReader(data))
	case "image/png":
		img, err = png.Decode(bytes.NewReader(data))
	case "image/webp":
		img, err = decodeWebP(data)
	default:
		return picture{}, errCorrupt
	}
	if err != nil || img.Bounds().Dx() <= 0 || img.Bounds().Dy() <= 0 {
		return picture{}, errCorrupt
	}
	if tooLarge(img.Bounds().Dx(), img.Bounds().Dy()) {
		return picture{}, errImageTooLarge
	}
	return picture{img, orientation(data, mime)}, nil
}

// decodeWebP decodes a still image, or the first frame of an animation.
func decodeWebP(data []byte) (image.Image, error) {
	if len(data) > 20 && string(data[12:16]) == "VP8X" && data[20]&2 != 0 {
		a, err := animation.DecodeBytes(data)
		if err != nil {
			return nil, err
		}
		frames, err := animation.NewAnimDecoder(a)
		if err != nil {
			return nil, err
		}
		img, _, err := frames.NextFrame()
		return img, err
	}
	return webp.Decode(bytes.NewReader(data))
}

// shrink averages the pixels of src into width×height, which are at most its size, reading a row of src at a time.
func shrink(src image.Image, width, height int) *image.NRGBA {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	out := image.NewNRGBA(image.Rect(0, 0, width, height))
	row := image.NewRGBA(image.Rect(0, 0, sw, 1))
	line := make([]uint64, width*4+4)
	current, next := make([]uint64, width*4), make([]uint64, width*4)
	total := uint64(sw) * uint64(sh)
	for sy, dy := 0, 0; sy < sh; sy++ {
		draw.Draw(row, row.Rect, src, image.Pt(b.Min.X, b.Min.Y+sy), draw.Src)
		clear(line)
		// In units of 1/width of a source column, pixel sx covers [sx*width, (sx+1)*width) and dx [dx*sw, (dx+1)*sw).
		for sx := range sw {
			dx := sx * width / sw
			first := uint64(min((dx+1)*sw, (sx+1)*width) - sx*width)
			second := uint64(width) - first
			for c := range 4 {
				v := uint64(row.Pix[sx*4+c])
				line[dx*4+c] += v * first
				line[dx*4+4+c] += v * second
			}
		}
		first := uint64(min((dy+1)*sh, (sy+1)*height) - sy*height)
		second := uint64(height) - first
		for i := range current {
			current[i] += line[i] * first
			next[i] += line[i] * second
		}
		if (sy+1)*height < (dy+1)*sh {
			continue
		}
		pix := out.Pix[dy*out.Stride:]
		for i := 0; i < width*4; i += 4 {
			a := (current[i+3] + total/2) / total
			for c := range 3 {
				v := (current[i+c] + total/2) / total
				if a > 0 && a < 255 {
					v = min((v*255+a/2)/a, 255)
				}
				pix[i+c] = uint8(v)
			}
			pix[i+3] = uint8(a)
		}
		current, next = next, current
		clear(next)
		dy++
	}
	return out
}

// turn applies an EXIF orientation.
func turn(src *image.NRGBA, orientation int) *image.NRGBA {
	if orientation == 1 {
		return src
	}
	w, h := src.Rect.Dx(), src.Rect.Dy()
	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	if orientation >= 5 {
		out = image.NewNRGBA(image.Rect(0, 0, h, w))
	}
	for y := range h {
		for x := range w {
			dx, dy := x, y
			switch orientation {
			case 2:
				dx = w - 1 - x
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dy = h - 1 - y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			copy(out.Pix[out.PixOffset(dx, dy):][:4], src.Pix[src.PixOffset(x, y):][:4])
		}
	}
	return out
}

// opaque is the same pixels as an image without transparency, which the JPEG encoder is fast with.
func opaque(img *image.NRGBA) *image.RGBA {
	return &image.RGBA{Pix: img.Pix, Stride: img.Stride, Rect: img.Rect}
}

func encode(img *image.NRGBA, mime string, quality int) ([]byte, error) {
	var out bytes.Buffer
	var err error
	switch mime {
	case "image/png":
		err = png.Encode(&out, img)
	case "image/webp":
		options := webp.DefaultOptions()
		options.Quality = float32(quality)
		err = webp.Encode(&out, img, options)
	default:
		err = jpeg.Encode(&out, opaque(img), &jpeg.Options{Quality: quality})
	}
	return out.Bytes(), err
}

// scaledSize multiplies both sides, each at least one pixel.
func scaledSize(width, height int, scale float64) (int, int) {
	return max(1, int(math.Round(float64(width)*scale))), max(1, int(math.Round(float64(height)*scale)))
}

// fit keeps the longest side at most at most.
func fit(width, height, most int) (int, int) {
	return scaledSize(width, height, min(1, float64(most)/float64(max(width, height))))
}

// Image is an upload as it is stored: upright, at most 4000 px, without metadata, in its own format, with a thumbnail.
type Image struct {
	Bytes         []byte
	Width, Height int
	// Thumbnail is a WebP of at most 480 px.
	Thumbnail []byte
}

// ProcessImage re-encodes an image of an allowed type.
func ProcessImage(data []byte, mime string) (Image, error) {
	width, height, err := ImageSize(data, mime)
	if err != nil {
		return Image{}, err
	}
	if tooLarge(width, height) || mime == "image/webp" && !framesFit(data[12:]) {
		return Image{}, errImageTooLarge
	}
	decoding <- struct{}{}
	defer func() { <-decoding }()
	p, err := decode(data, mime)
	if err != nil {
		return Image{}, err
	}
	ow, oh := p.size()
	width, height = fit(ow, oh, maxDimension)
	full := p.scaled(width, height)
	var out Image
	out.Width, out.Height = width, height
	if out.Bytes, err = encode(full, mime, jpegQuality); err != nil {
		return Image{}, err
	}
	tw, th := fit(ow, oh, thumbnailSize)
	out.Thumbnail, err = encode(shrink(full, min(tw, width), min(th, height)), "image/webp", thumbQuality)
	return out, err
}
