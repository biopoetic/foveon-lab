package render

import (
	"math"
	"testing"
)

func TestGeometryCropOnly(t *testing.T) {
	l := &Linear{W: 10, H: 8, Pix: make([]float32, 10*8*3)}
	for i := range l.Pix {
		l.Pix[i] = float32(i)
	}
	out := ApplyGeometry(l, Geometry{X: 0.2, Y: 0.25, W: 0.5, H: 0.5})
	if out.W != 5 || out.H != 4 {
		t.Fatalf("size %dx%d, want 5x4", out.W, out.H)
	}
	// Output (0,0) is source (2,2).
	if got, want := out.Pix[0], l.Pix[(2*10+2)*3]; got != want {
		t.Errorf("pixel = %v, want %v", got, want)
	}
}

func TestGeometryRotationStaysInside(t *testing.T) {
	// A uniform image rotated and cropped to its valid area has no empty
	// (clamped-edge) artefacts: every pixel keeps the value.
	l := &Linear{W: 300, H: 200, Pix: make([]float32, 300*200*3)}
	for i := range l.Pix {
		l.Pix[i] = 0.5
	}
	out := ApplyGeometry(l, Geometry{Angle: 7, W: 1, H: 1})
	s := InscribedScale(7, 300, 200)
	if math.Abs(float64(out.W)-s*300) > 1 || math.Abs(float64(out.H)-s*200) > 1 {
		t.Errorf("size %dx%d, want ~%.0fx%.0f", out.W, out.H, s*300, s*200)
	}
	for _, v := range out.Pix {
		if math.Abs(float64(v)-0.5) > 1e-5 {
			t.Fatalf("value %v", v)
		}
	}
	if !(Geometry{}).IsZero() || !(Geometry{W: 1, H: 1}).IsZero() || (Geometry{Angle: 1}).IsZero() {
		t.Error("IsZero wrong")
	}
}

func TestInscribedScale(t *testing.T) {
	if s := InscribedScale(0, 300, 200); math.Abs(s-1) > 1e-9 {
		t.Errorf("0 deg: %v", s)
	}
	// 90° of a square fits exactly; 45° of a square: 1/sqrt2.
	if s := InscribedScale(45, 100, 100); math.Abs(s-1/math.Sqrt2) > 1e-9 {
		t.Errorf("45 deg square: %v", s)
	}
}

func TestGeometryFlipAndPerspective(t *testing.T) {
	l := &Linear{W: 16, H: 12, Pix: make([]float32, 16*12*3)}
	for y := 0; y < l.H; y++ {
		for x := 0; x < l.W; x++ {
			i := (y*l.W + x) * 3
			l.Pix[i] = float32(x) / 15
			l.Pix[i+1] = float32(y) / 11
			l.Pix[i+2] = 0.5
		}
	}
	fh := ApplyGeometry(l, Geometry{FlipH: true})
	if math.Abs(float64(fh.Pix[0]-1.0)) > 1e-5 {
		t.Fatalf("FlipH (0,0) R = %v, want 1.0", fh.Pix[0])
	}
	fv := ApplyGeometry(l, Geometry{FlipV: true})
	if math.Abs(float64(fv.Pix[1]-1.0)) > 1e-5 {
		t.Fatalf("FlipV (0,0) G = %v, want 1.0", fv.Pix[1])
	}
	// Uniform image under perspective keystone must stay uniform (no clamped black corners).
	u := &Linear{W: 40, H: 30, Pix: make([]float32, 40*30*3)}
	for i := range u.Pix {
		u.Pix[i] = 0.4
	}
	pv := ApplyGeometry(u, Geometry{PerspV: 0.35, PerspH: -0.2})
	for _, v := range pv.Pix {
		if math.Abs(float64(v)-0.4) > 1e-5 {
			t.Fatalf("perspective warped uniform pixel to %v", v)
		}
	}
	if (Geometry{FlipH: true}).IsZero() || (Geometry{PerspV: 0.1}).IsZero() {
		t.Fatal("FlipH/PerspV should not be IsZero")
	}
}
