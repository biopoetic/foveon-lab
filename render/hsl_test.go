package render

import (
	"bytes"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

func TestHSLColourEditorAndRecipe(t *testing.T) {
	// Pure red patch + neutral grey patch.
	w, h := 8, 8
	pix := make([]float32, w*h*3)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := (y*w + x) * 3
			if x < 4 {
				pix[i], pix[i+1], pix[i+2] = 0.6, 0.05, 0.05 // red
			} else {
				pix[i], pix[i+1], pix[i+2] = 0.2, 0.2, 0.2 // neutral grey
			}
		}
	}
	b := NewBase(&Linear{W: w, H: h, Pix: pix, Scale: 1})
	base := Render(b, preset.Params{}, Compensation{})

	var p preset.Params
	p.HSL.S[0] = -0.8 // desaturate Red band
	p.HSL.L[0] = 0.5  // brighten Red band
	out := Render(b, p, Compensation{})
	if bytes.Equal(base.Pix, out.Pix) {
		t.Fatal("HSL adjustment had no effect")
	}
	// Neutral grey pixel (x=6, y=4) must be untouched by HSL.
	gi := (4*w + 6) * 4
	if out.Pix[gi] != base.Pix[gi] || out.Pix[gi+1] != base.Pix[gi+1] || out.Pix[gi+2] != base.Pix[gi+2] {
		t.Fatalf("neutral grey shifted by HSL: base=%d,%d,%d out=%d,%d,%d",
			base.Pix[gi], base.Pix[gi+1], base.Pix[gi+2], out.Pix[gi], out.Pix[gi+1], out.Pix[gi+2])
	}
	// Red pixel (x=1, y=4) should be noticeably desaturated (R-G smaller).
	ri := (4*w + 1) * 4
	if int(out.Pix[ri])-int(out.Pix[ri+1]) >= int(base.Pix[ri])-int(base.Pix[ri+1]) {
		t.Fatalf("red band not desaturated: base=%d,%d,%d out=%d,%d,%d",
			base.Pix[ri], base.Pix[ri+1], base.Pix[ri+2], out.Pix[ri], out.Pix[ri+1], out.Pix[ri+2])
	}
	rec := NewGPURecipe(b, p, Compensation{})
	if rec.HSL == nil || rec.HSL.S[0] != -0.8 || rec.HSL.L[0] != 0.5 {
		t.Fatalf("GPU recipe missing HSL: %+v", rec.HSL)
	}
}
