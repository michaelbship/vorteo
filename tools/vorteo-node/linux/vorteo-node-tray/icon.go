package main

import (
	"bytes"
	_ "embed"
	"fmt"
	"image/png"
)

//go:embed assets/vorteo-icon-32.png
var embeddedVorteoIconPNG []byte

// SNIPixmap matches the org.kde.StatusNotifierItem IconPixmap wire tuple `(iiay)`:
// width, height, and ARGB32 network-byte-order pixels.
type SNIPixmap struct {
	Width  int32
	Height int32
	Data   []byte
}

func LoadVorteoIconPixmap() ([]SNIPixmap, error) {
	img, err := png.Decode(bytes.NewReader(embeddedVorteoIconPNG))
	if err != nil {
		return nil, fmt.Errorf("decode embedded icon: %w", err)
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	data := make([]byte, 0, w*h*4)
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			r, g, bl, a := img.At(x, y).RGBA()
			// Convert 16-bit premultiplied RGBA to 8-bit ARGB big-endian per SNI spec.
			data = append(data, byte(a>>8), byte(r>>8), byte(g>>8), byte(bl>>8))
		}
	}
	return []SNIPixmap{{Width: int32(w), Height: int32(h), Data: data}}, nil
}
