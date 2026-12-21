package render

import (
	"bytes"
	"math"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

func TestToneCurveIdentityAndMonotone(t *testing.T) {
	// Default / identity curve must report inactive (exact no-op).
	if _, on := buildCurveLUT(nil); on {
		t.Fatal("nil curve should be inactive")
	}
	if _, on := buildCurveLUT([]preset.CurvePt{{X: 0, Y: 0}, {X: 0.5, Y: 0.5}, {X: 1, Y: 1}}); on {
		t.Fatal("diagonal curve should be inactive")
	}

	// S-curve must stay monotone, pass through endpoints and midpoint, and pack 1024 floats for GPU.
	scurve := []preset.CurvePt{
		{X: 0, Y: 0},
		{X: 0.25, Y: 0.18},
		{X: 0.5, Y: 0.5},
		{X: 0.75, Y: 0.82},
		{X: 1, Y: 1},
	}
	lut, on := buildCurveLUT(scurve)
	if !on {
		t.Fatal("S-curve should be active")
	}
	for i := 1; i < len(lut); i++ {
		if lut[i] < lut[i-1]-1e-6 {
			t.Fatalf("S-curve not monotone at %d: %v < %v", i, lut[i], lut[i-1])
		}
	}
	if math.Abs(float64(lut[128])-0.5) > 0.01 {
		t.Fatalf("midpoint = %v, want ~0.5", lut[128])
	}

	b := synthGradingBase(16, 16)
	baseImg := Render(b, preset.Params{}, Compensation{})
	p := preset.Params{
		CurveL: preset.CurvePointsFrom(scurve...),
		CurveR: preset.CurvePointsFrom(preset.CurvePt{X: 0, Y: 0}, preset.CurvePt{X: 0.5, Y: 0.62}, preset.CurvePt{X: 1, Y: 1}),
	}
	curvedImg := Render(b, p, Compensation{})
	if bytes.Equal(baseImg.Pix, curvedImg.Pix) {
		t.Fatal("tone curve had no effect on rendered output")
	}
	rec := NewGPURecipe(b, p, Compensation{})
	if len(rec.CurveLUT) != 1024 {
		t.Fatalf("GPU recipe CurveLUT len = %d, want 1024", len(rec.CurveLUT))
	}
}
