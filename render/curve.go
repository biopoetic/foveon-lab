package render

// Interactive Tone Curve (Master Luma + R / G / B channels).
// Control points in [0, 1] are interpolated with a Fritsch-Carlson monotone
// cubic Hermite spline (zero overshoot, exact interpolation) into a 256-entry
// LUT evaluated in the encoded sRGB domain on both CPU and WebGL2 GPU.

import (
	"math"
	"sort"

	"github.com/biopoetic/foveon-lab/preset"
)

const curveLUTN = 256

type toneCurves struct {
	on   bool
	hasL bool
	hasR bool
	hasG bool
	hasB bool
	l    [curveLUTN]float32
	r    [curveLUTN]float32
	g    [curveLUTN]float32
	b    [curveLUTN]float32
}

func identityCurveLUT() [curveLUTN]float32 {
	var lut [curveLUTN]float32
	for i := range lut {
		lut[i] = float32(i) / float32(curveLUTN-1)
	}
	return lut
}

// buildCurveLUT builds a 256-entry monotone cubic LUT from control points.
// Returns (identity, false) when the curve has <2 points or matches identity.
func buildCurveLUT(raw []preset.CurvePt) ([curveLUTN]float32, bool) {
	id := identityCurveLUT()
	if len(raw) < 2 {
		return id, false
	}
	pts := make([]preset.CurvePt, 0, len(raw))
	for _, pt := range raw {
		if math.IsNaN(pt.X) || math.IsNaN(pt.Y) || math.IsInf(pt.X, 0) || math.IsInf(pt.Y, 0) {
			continue
		}
		pts = append(pts, preset.CurvePt{
			X: math.Max(0, math.Min(1, pt.X)),
			Y: math.Max(0, math.Min(1, pt.Y)),
		})
	}
	if len(pts) < 2 {
		return id, false
	}
	sort.Slice(pts, func(i, j int) bool { return pts[i].X < pts[j].X })
	// Deduplicate points with nearly identical X (keep last).
	dedup := pts[:0]
	for _, pt := range pts {
		if len(dedup) > 0 && math.Abs(pt.X-dedup[len(dedup)-1].X) < 1e-4 {
			dedup[len(dedup)-1] = pt
		} else {
			dedup = append(dedup, pt)
		}
	}
	pts = dedup
	n := len(pts)
	if n < 2 {
		return id, false
	}

	// Fritsch-Carlson monotone cubic Hermite tangents.
	h := make([]float64, n-1)
	d := make([]float64, n-1)
	for i := 0; i < n-1; i++ {
		h[i] = pts[i+1].X - pts[i].X
		d[i] = (pts[i+1].Y - pts[i].Y) / h[i]
	}
	m := make([]float64, n)
	m[0] = d[0]
	m[n-1] = d[n-2]
	for i := 1; i < n-1; i++ {
		if d[i-1]*d[i] <= 0 {
			m[i] = 0
		} else {
			w1 := 2*h[i] + h[i-1]
			w2 := h[i] + 2*h[i-1]
			m[i] = (w1 + w2) / (w1/d[i-1] + w2/d[i])
		}
	}
	for i := 0; i < n-1; i++ {
		if math.Abs(d[i]) < 1e-9 {
			m[i], m[i+1] = 0, 0
			continue
		}
		a := m[i] / d[i]
		b := m[i+1] / d[i]
		s := math.Hypot(a, b)
		if s > 3 {
			t := 3 / s
			m[i] = t * a * d[i]
			m[i+1] = t * b * d[i]
		}
	}

	var lut [curveLUTN]float32
	changed := false
	seg := 0
	for i := 0; i < curveLUTN; i++ {
		x := float64(i) / float64(curveLUTN-1)
		var y float64
		switch {
		case x <= pts[0].X:
			y = pts[0].Y
		case x >= pts[n-1].X:
			y = pts[n-1].Y
		default:
			for seg < n-2 && x > pts[seg+1].X {
				seg++
			}
			t := (x - pts[seg].X) / h[seg]
			t2 := t * t
			t3 := t2 * t
			y = (2*t3-3*t2+1)*pts[seg].Y + (t3-2*t2+t)*h[seg]*m[seg] +
				(-2*t3+3*t2)*pts[seg+1].Y + (t3-t2)*h[seg]*m[seg+1]
		}
		if y < 0 {
			y = 0
		} else if y > 1 {
			y = 1
		}
		lut[i] = float32(y)
		if math.Abs(y-x) > 5e-4 {
			changed = true
		}
	}
	if !changed {
		return id, false
	}
	return lut, true
}

func newToneCurves(p preset.Params) toneCurves {
	var tc toneCurves
	tc.l, tc.hasL = buildCurveLUT(p.CurveL.Slice())
	tc.r, tc.hasR = buildCurveLUT(p.CurveR.Slice())
	tc.g, tc.hasG = buildCurveLUT(p.CurveG.Slice())
	tc.b, tc.hasB = buildCurveLUT(p.CurveB.Slice())
	tc.on = tc.hasL || tc.hasR || tc.hasG || tc.hasB
	return tc
}

func sampleCurveLUT(lut *[curveLUTN]float32, v float32) float32 {
	f := clamp01(v) * float32(curveLUTN-1)
	i := int(f)
	if i >= curveLUTN-1 {
		return lut[curveLUTN-1]
	}
	t := f - float32(i)
	return lut[i] + (lut[i+1]-lut[i])*t
}

func (tc *toneCurves) apply(r, g, b float32) (float32, float32, float32) {
	if !tc.on {
		return r, g, b
	}
	er, eg, eb := enc(r), enc(g), enc(b)
	if tc.hasL {
		er = sampleCurveLUT(&tc.l, er)
		eg = sampleCurveLUT(&tc.l, eg)
		eb = sampleCurveLUT(&tc.l, eb)
	}
	if tc.hasR {
		er = sampleCurveLUT(&tc.r, er)
	}
	if tc.hasG {
		eg = sampleCurveLUT(&tc.g, eg)
	}
	if tc.hasB {
		eb = sampleCurveLUT(&tc.b, eb)
	}
	return dec(er), dec(eg), dec(eb)
}

// gpuPack packs the 4 curve LUTs into a flat 4*256 float32 slice for WebGL2.
func (tc *toneCurves) gpuPack() []float32 {
	if !tc.on {
		return nil
	}
	out := make([]float32, 4*curveLUTN)
	copy(out[0:curveLUTN], tc.l[:])
	copy(out[curveLUTN:2*curveLUTN], tc.r[:])
	copy(out[2*curveLUTN:3*curveLUTN], tc.g[:])
	copy(out[3*curveLUTN:4*curveLUTN], tc.b[:])
	return out
}
