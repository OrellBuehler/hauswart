package files

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"image"
	"io"
	"math"
	"sync"
)

// colours converts pixels to sRGB, which is what a picture without a colour profile means. Phones write Display P3; its
// pixels taken for sRGB are pale.
type colours struct {
	linear [3][256]float32
	matrix [3][3]float32
}

// maxProfile bounds a compressed profile (that of a printer has up to a few megabytes).
const maxProfile = 4 << 20

// profile is the ICC profile of an image, nil when it has none.
func profile(data []byte, mime string) []byte {
	var out []byte
	switch mime {
	case "image/jpeg":
		// In parts of 64 KB, each with its number and their count.
		jpegSegments(data, func(marker byte, body []byte) {
			if part, is := bytes.CutPrefix(body, []byte("ICC_PROFILE\x00")); is && marker == 0xe2 && len(part) > 2 {
				out = append(out, part[2:]...)
			}
		})
	case "image/png":
		pngChunks(data, func(id string, body []byte) {
			_, packed, named := bytes.Cut(body, []byte{0})
			if id != "iCCP" || !named || len(packed) < 1 || out != nil {
				return
			}
			// A damaged profile counts as none, like one of a kind that is not known.
			if inflate, err := zlib.NewReader(bytes.NewReader(packed[1:])); err == nil {
				if read, err := io.ReadAll(io.LimitReader(inflate, maxProfile)); err == nil {
					out = read
				}
			}
		})
	case "image/webp":
		webpChunks(data[12:], func(id string, body []byte) {
			if id == "ICCP" {
				out = body
			}
		})
	}
	return out
}

// xyzToLinear is from the connection space of ICC profiles (XYZ at D50) to linear sRGB.
var xyzToLinear = [3][3]float64{
	{3.1341122, -1.6173925, -0.4906334},
	{-0.9787873, 1.9162796, 0.0334547},
	{0.0719830, -0.2289859, 1.4053851},
}

// newColours reads a profile that is a tone curve per channel and a matrix, or a curve for grey: what cameras, phones and
// screens have. It is nil for sRGB itself and for every other kind (of printers and scanners), whose pixels stay as they are.
func newColours(profile []byte) *colours {
	if len(profile) < 132 {
		return nil
	}
	tag := func(name string) []byte {
		for i, n := 132, binary.BigEndian.Uint32(profile[128:]); n > 0 && i+12 <= len(profile); i, n = i+12, n-1 {
			at, size := uint64(binary.BigEndian.Uint32(profile[i+4:])), uint64(binary.BigEndian.Uint32(profile[i+8:]))
			if string(profile[i:i+4]) == name && at+size <= uint64(len(profile)) {
				return profile[at : at+size]
			}
		}
		return nil
	}
	c := &colours{}
	switch space := string(profile[16:20]); {
	case space == "GRAY":
		curve := toneCurve(tag("kTRC"))
		if curve == nil {
			return nil
		}
		for i := range 3 {
			c.linear[i] = tabulated(curve)
			c.matrix[i][i] = 1
		}
	case space == "RGB " && string(profile[20:24]) == "XYZ ":
		for i, name := range []string{"r", "g", "b"} {
			curve, xyz := toneCurve(tag(name+"TRC")), tag(name+"XYZ")
			if curve == nil || len(xyz) < 20 {
				return nil
			}
			c.linear[i] = tabulated(curve)
			for row := range 3 {
				for k := range 3 {
					c.matrix[row][i] += float32(xyzToLinear[row][k] * fixed(xyz[8+4*k:]))
				}
			}
		}
	default:
		return nil
	}
	if c.isSRGB() {
		return nil
	}
	return c
}

// fixed reads an s15Fixed16Number.
func fixed(b []byte) float64 { return float64(int32(binary.BigEndian.Uint32(b))) / 65536 }

func tabulated(curve func(float64) float64) (out [256]float32) {
	for i := range out {
		if v := curve(float64(i) / 255); v > 0 {
			out[i] = float32(min(v, 1))
		}
	}
	return out
}

// toneCurve reads a curve tag, from 0…1 as stored to 0…1 linear; nil for one that is missing or damaged.
func toneCurve(tag []byte) func(float64) float64 {
	if len(tag) < 12 {
		return nil
	}
	switch string(tag[:4]) {
	case "curv":
		n := int64(binary.BigEndian.Uint32(tag[8:]))
		values := tag[12:]
		if int64(len(values)) < 2*n {
			return nil
		}
		at := func(i int) float64 { return float64(binary.BigEndian.Uint16(values[2*i:])) }
		switch n {
		case 0:
			return func(x float64) float64 { return x }
		case 1:
			return func(x float64) float64 { return math.Pow(x, at(0)/256) }
		}
		return func(x float64) float64 {
			pos := x * float64(n-1)
			i := min(int(pos), int(n-2))
			return (at(i) + (at(i+1)-at(i))*(pos-float64(i))) / 65535
		}
	case "para":
		kind := int(binary.BigEndian.Uint16(tag[8:]))
		counts := []int{1, 3, 4, 5, 7}
		if kind >= len(counts) || len(tag) < 12+4*counts[kind] {
			return nil
		}
		var p [7]float64
		for i := range counts[kind] {
			p[i] = fixed(tag[12+4*i:])
		}
		g, a, b, c, d, e, f := p[0], p[1], p[2], p[3], p[4], p[5], p[6]
		switch kind {
		case 0:
			a = 1
		case 1, 2: // below the zero of the power it is c, which kind 1 does not have
			e, f, c = c, c, 0
			if a != 0 {
				d = -b / a
			}
		}
		return func(x float64) float64 {
			if x < d {
				return c*x + f
			}
			return math.Pow(a*x+b, g) + e
		}
	}
	return nil
}

const encodeSteps = 8192

// encoded is the sRGB value of a linear one, in encodeSteps steps.
var encoded = sync.OnceValue(func() *[encodeSteps + 1]uint8 {
	var out [encodeSteps + 1]uint8
	for i := range out {
		v := float64(i) / encodeSteps
		if v <= 0.0031308 {
			v *= 12.92
		} else {
			v = 1.055*math.Pow(v, 1/2.4) - 0.055
		}
		out[i] = uint8(v*255 + 0.5)
	}
	return &out
})

func (c *colours) convert(img *image.NRGBA) {
	table := encoded()
	for i := 0; i+4 <= len(img.Pix); i += 4 {
		p := img.Pix[i : i+3 : i+3]
		r, g, b := c.linear[0][p[0]], c.linear[1][p[1]], c.linear[2][p[2]]
		for k := range 3 {
			m := &c.matrix[k]
			p[k] = table[int(min(max(m[0]*r+m[1]*g+m[2]*b, 0), 1)*encodeSteps+0.5)]
		}
	}
}

// isSRGB: converting would change nothing but roundings.
func (c *colours) isSRGB() bool {
	img := image.NewNRGBA(image.Rect(0, 0, 256, 4))
	for i := range 256 {
		for y, scale := range [][3]int{{1, 1, 1}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}} {
			for k := range 3 {
				img.Pix[img.PixOffset(i, y)+k] = uint8(i * scale[k])
			}
		}
	}
	before := bytes.Clone(img.Pix)
	c.convert(img)
	for i, v := range img.Pix {
		if d := int(v) - int(before[i]); d < -1 || d > 1 {
			return false
		}
	}
	return true
}
