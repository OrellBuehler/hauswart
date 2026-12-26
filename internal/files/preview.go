package files

import "image"

// A preview is a smaller copy of a stored image for something that reads it rather than looks at it (an assistant):
// as stored when it fits, else drawn on white and encoded as JPEG, at a lower quality and then a smaller size until it
// fits.
var previewQualities = []int{82, 72, 62, 52}

const (
	previewShrink     = 0.8
	previewMaxShrinks = 6
	// A long, narrow receipt keeps twice maxSide on its long side, so that its short side stays legible.
	longSideFactor = 2
	shortSideShare = 0.375
)

// Preview is an image to hand out.
type Preview struct {
	Bytes         []byte
	Mime          string
	Width, Height int
	// Scaled is false when the stored bytes are returned unchanged.
	Scaled bool
}

// previewSize: the longest side at maxSide, never enlarged, except for a long, narrow image.
func previewSize(width, height, maxSide int) (int, int) {
	long, short := float64(max(width, height)), float64(min(width, height))
	side := float64(maxSide)
	scale := min(1, side/long)
	if minShort := side * shortSideShare; short*scale < minShort {
		scale = min(1, minShort/short, longSideFactor*side/long)
	}
	return scaledSize(width, height, scale)
}

// PreviewImage makes the preview of a stored image of width×height: at most maxSide on its longest side and maxBytes.
func PreviewImage(data []byte, mime string, width, height, maxSide, maxBytes int) (Preview, error) {
	tw, th := previewSize(width, height, maxSide)
	if tw == width && th == height && len(data) <= maxBytes {
		return Preview{Bytes: data, Mime: mime, Width: width, Height: height}, nil
	}
	decoding <- struct{}{}
	defer func() { <-decoding }()
	p, err := decode(data, mime)
	if err != nil {
		return Preview{}, errCorrupt
	}
	out := Preview{Mime: "image/jpeg", Scaled: true}
	for range previewMaxShrinks + 1 {
		// The stored size is the decoded one; a smaller file than its row says is not enlarged.
		pw, ph := p.size()
		img := onWhite(p.scaled(min(tw, pw), min(th, ph)))
		for _, quality := range previewQualities {
			if out.Bytes, err = encode(img, out.Mime, quality); err != nil {
				return Preview{}, err
			}
			out.Width, out.Height = img.Rect.Dx(), img.Rect.Dy()
			if len(out.Bytes) <= maxBytes {
				return out, nil
			}
		}
		tw, th = scaledSize(tw, th, previewShrink)
	}
	return out, nil
}

// onWhite puts the image on white, in place: transparency must not turn black.
func onWhite(img *image.NRGBA) *image.NRGBA {
	for i := 0; i < len(img.Pix); i += 4 {
		if a := int(img.Pix[i+3]); a < 255 {
			for c := range 3 {
				img.Pix[i+c] = uint8((int(img.Pix[i+c])*a + 255*(255-a) + 127) / 255)
			}
			img.Pix[i+3] = 255
		}
	}
	return img
}
