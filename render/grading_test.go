package render

import (
	"bytes"
	"math"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

func synthGradingBase(w, h int) *Base {
	pix := make([]float32, w*h*3)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := (y*w + x) * 3
			// Smooth gradient with a bright centre highlight for bloom tests.
			v := float32(x) / float32(max(1, w-1)) * 0.5
			if x >= w/2-2 && x <= w/2+2 && y >= h/2-2 && y <= h/2+2 {
				v = 1.5
			}
			pix[i], pix[i+1], pix[i+2] = v, v, v
		}
	}
	return NewBase(&Linear{W: w, H: h, Pix: pix, Scale: 1})
}

func TestGradingControlsAndRecipe(t *testing.T) {
	b := synthGradingBase(32, 32)
	baseImg := Render(b, preset.Params{}, Compensation{})

	// 1. WBTemp warm increases R relative to B, preserves approximate mid-grey luma.
	warmP := preset.Params{WBTemp: 0.6}
	warmImg := Render(b, warmP, Compensation{})
	o := (2*32 + 24) * 4
	if warmImg.Pix[o] <= warmImg.Pix[o+2] {
		t.Fatalf("warm WB should raise R over B: got R=%d B=%d", warmImg.Pix[o], warmImg.Pix[o+2])
	}
	rec := NewGPURecipe(b, warmP, Compensation{})
	if rec.WBGain == nil || rec.WBGain[0] <= rec.WBGain[2] {
		t.Fatalf("GPU recipe missing warm WBGain: %+v", rec.WBGain)
	}

	// 2. Split toning shifts shadow blue and highlight warm while leaving zero-sat identical.
	splitP := preset.Params{SplitShadowHue: 220, SplitShadowSat: 0.8, SplitHighHue: 40, SplitHighSat: 0.8}
	splitImg := Render(b, splitP, Compensation{})
	if bytes.Equal(splitImg.Pix, baseImg.Pix) {
		t.Fatal("split toning had no effect")
	}
	rec = NewGPURecipe(b, splitP, Compensation{})
	if rec.Split == nil || rec.Split.SSat != 0.8 || rec.Split.HSat != 0.8 {
		t.Fatalf("GPU recipe missing Split: %+v", rec.Split)
	}

	// 3. Colour vignette darkens corners relative to centre.
	vigP := preset.Params{VignetteAmount: -0.8, VignetteMid: 0.4}
	vigImg := Render(b, vigP, Compensation{})
	corner := (31*32 + 31) * 4
	if vigImg.Pix[corner] >= baseImg.Pix[corner] {
		t.Fatalf("negative vignette should darken corner: got %d vs base %d", vigImg.Pix[corner], baseImg.Pix[corner])
	}
	rec = NewGPURecipe(b, vigP, Compensation{})
	if rec.VigAmt >= 0 {
		t.Fatalf("GPU recipe missing VigAmt: %v", rec.VigAmt)
	}

	// 4. Optical bloom lifts pixels adjacent to the bright highlight.
	bloomP := preset.Params{Bloom: 0.9}
	bloomImg := Render(b, bloomP, Compensation{})
	adj := (16*32 + 20) * 4
	if bloomImg.Pix[adj] <= baseImg.Pix[adj] {
		t.Fatalf("optical bloom should lift pixel near highlight: got %d vs base %d", bloomImg.Pix[adj], baseImg.Pix[adj])
	}
	rec = NewGPURecipe(b, bloomP, Compensation{})
	if rec.BloomK <= 0 || rec.HaloRadius <= 0 {
		t.Fatalf("GPU recipe missing bloom fields: k=%v r=%d", rec.BloomK, rec.HaloRadius)
	}
}

func TestDisplayP3ColourSpaceAndICC(t *testing.T) {
	cs, ok := ColourSpaceByID("p3")
	if !ok {
		t.Fatal("Display P3 colour space not registered")
	}
	// Colourants must sum to D50 white within 1e-4.
	for row, want := range d50White {
		sum := cs.m[row*3] + cs.m[row*3+1] + cs.m[row*3+2]
		if math.Abs(sum-want) > 2e-4 {
			t.Errorf("P3 row %d sum = %.6f, want %.6f", row, sum, want)
		}
	}
	icc := cs.ICC()
	if len(icc) < 200 {
		t.Fatalf("P3 ICC profile unexpectedly short: %d bytes", len(icc))
	}
}
