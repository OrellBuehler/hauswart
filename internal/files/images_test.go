package files

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math/rand/v2"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/deepteams/webp"
)

// gradient changes slowly, which JPEG keeps nearly exact, with a grain so that it does not shrink to nothing.
func gradient(width, height int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	grain := rand.New(rand.NewPCG(1, 2))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, color.NRGBA{uint8(60 + x*150/width), uint8(60 + y*150/height), uint8(100 + grain.IntN(5)), 255})
		}
	}
	return img
}

func plain(c color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, 32, 32))
	for i := range 32 * 32 {
		img.SetNRGBA(i%32, i/32, c)
	}
	return img
}

func encoding(t *testing.T, img image.Image, format string) []byte {
	t.Helper()
	var out bytes.Buffer
	var err error
	switch format {
	case "jpeg":
		err = jpeg.Encode(&out, img, &jpeg.Options{Quality: 95})
	case "png":
		err = png.Encode(&out, img)
	default:
		options := webp.DefaultOptions()
		options.Lossless = format == "webp lossless"
		err = webp.Encode(&out, img, options)
	}
	if err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func mimeOf(format string) string {
	kind, _, _ := strings.Cut(format, " ")
	return "image/" + kind
}

// processed is what is stored for an image, decoded.
func processed(t *testing.T, data []byte, mime string) image.Image {
	t.Helper()
	out, err := ProcessImage(data, mime)
	if err != nil {
		t.Fatalf("%s of %d bytes: %v", mime, len(data), err)
	}
	stored, err := decode(out.Bytes, mime)
	if err != nil {
		t.Fatal(err)
	}
	if b := stored.img.Bounds(); b.Dx() != out.Width || b.Dy() != out.Height {
		t.Errorf("stored as %v, said to be %dx%d", b, out.Width, out.Height)
	}
	return stored.img
}

func alike(a, b color.Color, tolerance int) bool {
	x, y := color.NRGBAModel.Convert(a).(color.NRGBA), color.NRGBAModel.Convert(b).(color.NRGBA)
	if x.A == 0 && y.A == 0 {
		return true
	}
	for _, d := range []int{int(x.R) - int(y.R), int(x.G) - int(y.G), int(x.B) - int(y.B), int(x.A) - int(y.A)} {
		if d < -tolerance || d > tolerance {
			return false
		}
	}
	return true
}

func riff(id string, body []byte) []byte {
	out := binary.LittleEndian.AppendUint32([]byte(id), uint32(len(body)))
	return append(append(out, body...), make([]byte, len(body)%2)...)
}

func le24(v int) []byte { return []byte{byte(v), byte(v >> 8), byte(v >> 16)} }

// extended is a WebP with a header for more than one picture and nothing else.
func extended(flags byte, width, height int, chunks ...[]byte) []byte {
	header := slices.Concat([]byte{flags, 0, 0, 0}, le24(width-1), le24(height-1))
	return riff("RIFF", slices.Concat([]byte("WEBP"), riff("VP8X", header), slices.Concat(chunks...)))
}

// matrixProfile is an ICC profile with the primaries (XYZ at D50) in hundred-thousandths and the tone curve of sRGB.
func matrixProfile(primaries [3][3]int) []byte {
	s15 := func(v float64) []byte { return binary.BigEndian.AppendUint32(nil, uint32(int32(v*65536))) }
	curve := slices.Concat([]byte("para\x00\x00\x00\x00\x00\x03\x00\x00"), s15(2.4), s15(1/1.055), s15(0.055/1.055), s15(1/12.92), s15(0.04045))
	directory, body := binary.BigEndian.AppendUint32(nil, 6), []byte{}
	add := func(name string, tag []byte) {
		directory = binary.BigEndian.AppendUint32(append(directory, name...), uint32(128+4+6*12+len(body)))
		directory = binary.BigEndian.AppendUint32(directory, uint32(len(tag)))
		body = append(body, tag...)
	}
	for i, name := range []string{"r", "g", "b"} {
		xyz := []byte("XYZ \x00\x00\x00\x00")
		for _, v := range primaries[i] {
			xyz = append(xyz, s15(float64(v)/100_000)...)
		}
		add(name+"XYZ", xyz)
		add(name+"TRC", curve)
	}
	header := make([]byte, 128)
	copy(header[12:], "mntrRGB XYZ ")
	copy(header[36:], "acsp")
	return slices.Concat(header, directory, body)
}

func withProfile(t *testing.T, img image.Image, format string, profile []byte) []byte {
	data := encoding(t, img, format)
	switch format {
	case "jpeg":
		body := slices.Concat([]byte("ICC_PROFILE\x00\x01\x01"), profile)
		return slices.Concat(data[:2], []byte{0xff, 0xe2}, binary.BigEndian.AppendUint16(nil, uint16(len(body)+2)), body, data[2:])
	case "png":
		var chunk, packed bytes.Buffer
		w := zlib.NewWriter(&packed)
		if _, err := w.Write(profile); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		writePNGChunk(&chunk, "iCCP", slices.Concat([]byte("Display P3\x00\x00"), packed.Bytes()))
		return slices.Concat(data[:33], chunk.Bytes(), data[33:])
	}
	return extended(0x20, img.Bounds().Dx(), img.Bounds().Dy(), riff("ICCP", profile), data[12:])
}

func TestColourProfiles(t *testing.T) {
	displayP3 := matrixProfile([3][3]int{{51512, 24120, -105}, {29198, 69225, 4189}, {15710, 6657, 78407}})
	sRGB := matrixProfile([3][3]int{{43607, 22249, 1392}, {38515, 71687, 9708}, {14307, 6061, 71410}})
	// The expected colours are those of the TypeScript server (Skia).
	for from, want := range map[color.NRGBA]color.NRGBA{
		{101, 220, 25, 255}:  {0, 223, 0, 255},
		{212, 60, 22, 255}:   {231, 38, 0, 255},
		{120, 18, 158, 255}:  {131, 0, 164, 255},
		{128, 128, 128, 255}: {128, 128, 128, 255},
		{255, 255, 255, 255}: {255, 255, 255, 255},
	} {
		for format, tolerance := range map[string]int{"png": 1, "jpeg": 4, "webp": 6, "webp lossless": 6} {
			img := plain(from)
			if got := processed(t, withProfile(t, img, format, displayP3), mimeOf(format)).At(16, 16); !alike(got, want, tolerance) {
				t.Errorf("%s: %v in Display P3 became %v, want %v", format, from, got, want)
			}
			if got := processed(t, withProfile(t, img, format, sRGB), mimeOf(format)).At(16, 16); !alike(got, from, tolerance) {
				t.Errorf("%s: %v in sRGB became %v", format, from, got)
			}
		}
	}
	// What cannot be read counts as no profile.
	for i := range displayP3 {
		newColours(displayP3[:i])
		damaged := slices.Clone(displayP3)
		damaged[i] ^= 0xff
		if c := newColours(damaged); c != nil {
			c.convert(plain(color.NRGBA{200, 100, 50, 255}))
		}
	}
	if got := processed(t, withProfile(t, plain(color.NRGBA{101, 220, 25, 255}), "png", displayP3[:200]), "image/png").At(1, 1); !alike(got, color.NRGBA{101, 220, 25, 255}, 0) {
		t.Errorf("with half a profile: %v", got)
	}
}

func TestAnimatedWebP(t *testing.T) {
	red, blue := color.NRGBA{200, 30, 30, 255}, color.NRGBA{30, 30, 200, 255}
	frame := func(x, y int, c color.NRGBA) []byte {
		still := encoding(t, plain(c), "webp lossless")
		return riff("ANMF", slices.Concat(le24(x/2), le24(y/2), le24(31), le24(31), le24(100), []byte{0}, still[12:]))
	}
	anim := riff("ANIM", make([]byte, 6))
	img := processed(t, extended(0x02, 32, 32, anim, frame(0, 0, red), frame(0, 0, blue)), "image/webp")
	if got := img.At(16, 16); !alike(got, red, 6) {
		t.Errorf("the first frame is red, stored is %v", got)
	}
	img = processed(t, extended(0x12, 100, 80, anim, frame(40, 20, red), frame(0, 0, blue)), "image/webp")
	if b := img.Bounds(); b.Dx() != 100 || b.Dy() != 80 {
		t.Errorf("a smaller frame made a picture of %v", b)
	}
	for at, want := range map[image.Point]color.NRGBA{{56, 36}: red, {10, 10}: {}, {90, 70}: {}} {
		if got := img.At(at.X, at.Y); !alike(got, want, 6) {
			t.Errorf("at %v: %v, want %v", at, got, want)
		}
	}
	if _, err := ProcessImage(extended(0x02, 32, 32, anim), "image/webp"); !errors.Is(err, errCorrupt) {
		t.Errorf("without a frame: %v", err)
	}
}

func TestCutOffImages(t *testing.T) {
	img := gradient(200, 160)
	black := color.NRGBA{0, 0, 0, 255}
	for format, tolerance := range map[string]int{"jpeg": 6, "png": 0, "webp": 12, "webp lossless": 12} {
		data := encoding(t, img, format)
		for name, end := range map[string]int{"two bytes": len(data) - 2, "a few bytes": len(data) - 14} {
			got := processed(t, data[:end], mimeOf(format))
			for _, at := range []image.Point{{5, 5}, {190, 80}, {100, 140}} {
				if !alike(got.At(at.X, at.Y), img.At(at.X, at.Y), tolerance) {
					t.Errorf("%s without %s at %v: %v, want %v", format, name, at, got.At(at.X, at.Y), img.At(at.X, at.Y))
				}
			}
		}
		half := processed(t, data[:len(data)*6/10], mimeOf(format))
		if b := half.Bounds(); b.Dx() != 200 || b.Dy() != 160 {
			t.Errorf("%s: a part has the size %v", format, b)
		}
		if got := half.At(5, 5); !alike(got, img.At(5, 5), tolerance) {
			t.Errorf("%s: the top of a part is %v", format, got)
		}
		if got := half.At(100, 155); mimeOf(format) != "image/webp" && !alike(got, black, 2) {
			t.Errorf("%s: the missing part is %v", format, got)
		}
	}

	progressive, err := os.ReadFile("testdata/progressive.jpg")
	if err != nil {
		t.Fatal(err)
	}
	// Every scan is of the whole picture: the bottom is there too.
	for _, share := range []int{70, 90, 99} {
		got := processed(t, progressive[:len(progressive)*share/100], "image/jpeg")
		if want := (color.NRGBA{128, 240, 128, 255}); !alike(got.At(32, 60), want, 25) {
			t.Errorf("%d%% of a progressive JPEG: %v, want about %v", share, got.At(32, 60), want)
		}
	}

	// Transparent instead of black where the format has it, and rows in seven passes.
	translucent := plain(color.NRGBA{200, 100, 50, 128})
	for i := range 32 {
		translucent.SetNRGBA(i, i, color.NRGBA{uint8(i * 8), 9, uint8(i * 5), 200})
	}
	data := encoding(t, translucent, "png")
	if got := processed(t, data[:len(data)*7/10], "image/png").At(3, 31); !alike(got, color.NRGBA{}, 0) {
		t.Errorf("the missing part of a transparent PNG: %v", got)
	}
}

// The size is checked before anything is decoded, so a file must not get through with another one than the decoder goes by.
func TestTwoSizes(t *testing.T) {
	photo := encoding(t, gradient(64, 64), "jpeg")
	at := bytes.Index(photo, []byte{0xff, 0xc0})
	small := slices.Clone(photo[at : at+19])
	binary.BigEndian.PutUint16(photo[at+5:], 60_000)
	binary.BigEndian.PutUint16(photo[at+7:], 60_000)
	rest := slices.Concat(photo[2:], small, []byte{0xff, 0xda, 0, 2})
	// The decoder passes over ff 00; as a segment it would hide what follows up to the small size.
	data := slices.Concat([]byte{0xff, 0xd8, 0xff, 0}, binary.BigEndian.AppendUint16(nil, uint16(len(photo))), rest)
	if w, h, err := ImageSize(data, "image/jpeg"); w != 64 || h != 64 || err != nil {
		t.Fatalf("the small size is not found: %dx%d, %v", w, h, err)
	}
	if _, err := ProcessImage(data, "image/jpeg"); !errors.Is(err, errImageTooLarge) {
		t.Errorf("a JPEG with two sizes: %v", err)
	}
}

func TestPNGPixelBytes(t *testing.T) {
	header := func(width, height uint32, depth, kind, interlaced byte) []byte {
		out := binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(nil, width), height)
		return append(out, depth, kind, 0, 0, interlaced)
	}
	for _, c := range []struct {
		header []byte
		want   int64
	}{
		{header(10, 4, 8, 2, 0), 4 * 31},
		{header(9, 3, 1, 0, 0), 3 * 3},
		{header(10, 4, 16, 6, 0), 4 * 81},
		// 8×8: passes of 1, 1, 2, 4 (2 rows), 8 (2 rows), 16 (4 rows) and 32 (4 rows) pixels.
		{header(8, 8, 8, 0, 1), 64 + 1 + 1 + 1 + 2 + 2 + 4 + 4},
		{header(1, 1, 8, 0, 1), 2},
	} {
		if got := pngPixelBytes(c.header); got != c.want {
			t.Errorf("%v: %d bytes, want %d", c.header, got, c.want)
		}
	}
}

func TestDamagedJPEG(t *testing.T) {
	img := gradient(200, 160)
	data := encoding(t, img, "jpeg")
	copy(data[len(data)/2:], bytes.Repeat([]byte{0xff, 0}, 20))
	got := processed(t, data, "image/jpeg")
	if at := got.At(100, 20); !alike(at, img.At(100, 20), 8) {
		t.Errorf("before the damage: %v", at)
	}
}

func TestRefusedImages(t *testing.T) {
	img := gradient(64, 64)
	photo, picture, lossy := encoding(t, img, "jpeg"), encoding(t, img, "png"), encoding(t, img, "webp")
	damaged := slices.Clone(picture)
	damaged[len(damaged)/2] ^= 0xff
	header := func(id string, width, height uint32, depth byte) []byte {
		var out bytes.Buffer
		size := binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(nil, width), height)
		writePNGChunk(&out, id, append(size, depth, 6, 0, 0, 0))
		return out.Bytes()
	}
	var pixel bytes.Buffer
	writePNGChunk(&pixel, "IDAT", []byte("\x78\x01\x01\x01\x00\xfe\xff\x00\x00\x01\x00\x01"))
	frame := slices.Concat(make([]byte, 6), le24(63), le24(63), make([]byte, 4), lossy[12:])
	anim := riff("ANIM", make([]byte, 6))
	for name, c := range map[string]struct {
		data []byte
		mime string
	}{
		"a JPEG without a scan":             {photo[:bytes.Index(photo, []byte{0xff, 0xda})], "image/jpeg"},
		"a JPEG with its first bytes":       {photo[:bytes.Index(photo, []byte{0xff, 0xda})+20], "image/jpeg"},
		"a PNG without pixels":              {picture[:41], "image/png"},
		"a PNG that is only a header":       {picture[:30], "image/png"},
		"a damaged PNG":                     {damaged, "image/png"},
		"a WebP with its first bytes":       {lossy[:40], "image/webp"},
		"a WebP that is only a header":      {lossy[:30], "image/webp"},
		"an animation with its first bytes": {extended(0x02, 64, 64, anim, riff("ANMF", frame))[:90], "image/webp"},
		"a PNG with a filter and no pixel":  {slices.Concat(picture[:8], header("IHDR", 300, 200, 8), pixel.Bytes()), "image/png"},
		"a PNG of a depth there is not":     {slices.Concat(picture[:8], header("IHDR", 7000, 7000, 255), pixel.Bytes()), "image/png"},
		"a PNG with a header before its own": {
			slices.Concat(picture[:8], header("teSt", 1, 1, 8), header("IHDR", 60_000, 60_000, 16), pixel.Bytes(), pngEnd), "image/png"},
	} {
		if _, err := ProcessImage(c.data, c.mime); !errors.Is(err, errCorrupt) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
