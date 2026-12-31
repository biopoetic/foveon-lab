//go:build research

package main

import (
	"image"
	"image/color"
	"testing"
)

func solid(c color.RGBA) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, 40, 40))
	for y := 0; y < 40; y++ {
		for x := 0; x < 40; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	return img
}

// The two faults film-check exists for: skin turned olive, and highlights
// burnt. Both must be reported, and an unchanged look must not.
func TestFilmCheckCatchesOliveAndClipping(t *testing.T) {
	skin := solid(color.RGBA{190, 110, 70, 255})
	same := measureFilmLook(skin, skin)
	if p := filmLookProblems("f", same, same, false); len(p) != 0 {
		t.Fatalf("an unchanged look is reported: %v", p)
	}
	olive := measureFilmLook(skin, solid(color.RGBA{120, 130, 70, 255}))
	if olive.Green < 99 {
		t.Fatalf("olive skin: %.0f%% turned green, want all", olive.Green)
	}
	// The absolute limit holds even when the baseline is being saved.
	if p := filmLookProblems("f", filmLook{}, olive, true); len(p) == 0 {
		t.Fatal("olive skin passes a -save")
	}
	burnt := measureFilmLook(skin, solid(color.RGBA{255, 200, 140, 255}))
	if p := filmLookProblems("f", same, burnt, false); len(p) == 0 {
		t.Fatal("burnt highlights pass")
	}
}
