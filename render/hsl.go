package render

// 8-band HSL Colour Editor (Red 0°, Orange 30°, Yellow 60°, Green 120°,
// Aqua 180°, Blue 240°, Purple 280°, Magenta 320°). Applied in encoded sRGB
// HSL space with smooth overlapping cosine-like band weights so transitions
// between adjacent hues never band or posterise. Exact no-op when all 0.

import (
	"math"

	"github.com/biopoetic/foveon-lab/preset"
)

var hslBandCenters = [8]float32{0, 30, 60, 120, 180, 240, 280, 320}

type hslOp struct {
	on bool
	h  [8]float32
	s  [8]float32
	l  [8]float32
}

func newHSLOp(p preset.Params) hslOp {
	if p.HSL.IsZero() {
		return hslOp{}
	}
	var op hslOp
	op.on = true
	for i := 0; i < 8; i++ {
		op.h[i] = float32(math.Max(-1, math.Min(1, p.HSL.H[i])))
		op.s[i] = float32(math.Max(-1, math.Min(1, p.HSL.S[i])))
		op.l[i] = float32(math.Max(-1, math.Min(1, p.HSL.L[i])))
	}
	return op
}

func rgbToHSL(r, g, b float32) (h, s, l float32) {
	mx := max(r, max(g, b))
	mn := min(r, min(g, b))
	l = 0.5 * (mx + mn)
	d := mx - mn
	if d < 1e-6 {
		return 0, 0, l
	}
	if l > 0.5 {
		s = d / (2 - mx - mn)
	} else {
		s = d / (mx + mn)
	}
	switch mx {
	case r:
		h = (g - b) / d
		if g < b {
			h += 6
		}
	case g:
		h = (b-r)/d + 2
	default:
		h = (r-g)/d + 4
	}
	h *= 60
	return h, s, l
}

func hue2rgb(p, q, t float32) float32 {
	if t < 0 {
		t += 1
	} else if t > 1 {
		t -= 1
	}
	switch {
	case t < 1.0/6.0:
		return p + (q-p)*6*t
	case t < 0.5:
		return q
	case t < 2.0/3.0:
		return p + (q-p)*(2.0/3.0-t)*6
	default:
		return p
	}
}

func hslToRGB(h, s, l float32) (r, g, b float32) {
	if s <= 1e-6 {
		return l, l, l
	}
	h = float32(math.Mod(float64(h), 360))
	if h < 0 {
		h += 360
	}
	hn := h / 360
	var q float32
	if l < 0.5 {
		q = l * (1 + s)
	} else {
		q = l + s - l*s
	}
	p := 2*l - q
	return hue2rgb(p, q, hn+1.0/3.0), hue2rgb(p, q, hn), hue2rgb(p, q, hn-1.0/3.0)
}

func (op *hslOp) apply(r, g, b float32) (float32, float32, float32) {
	if !op.on {
		return r, g, b
	}
	er, eg, eb := enc(r), enc(g), enc(b)
	h, s, l := rgbToHSL(er, eg, eb)
	if s < 0.01 {
		return r, g, b
	}
	// Piecewise linear weights between adjacent band centres (sum = 1).
	var dh, ds, dl float32
	for i := 0; i < 8; i++ {
		c0 := hslBandCenters[i]
		c1 := hslBandCenters[(i+1)%8]
		span := c1 - c0
		if span <= 0 {
			span += 360
		}
		dist := h - c0
		if dist < 0 {
			dist += 360
		}
		if dist >= 0 && dist <= span {
			t := dist / span
			w0, w1 := 1-t, t
			j := (i + 1) % 8
			dh = w0*op.h[i] + w1*op.h[j]
			ds = w0*op.s[i] + w1*op.s[j]
			dl = w0*op.l[i] + w1*op.l[j]
			break
		}
	}
	// Smoothly fade near-neutral greys so neutrals never shift.
	satMask := min(float32(1), s*8)
	h2 := h + dh*30*satMask
	s2 := clamp01(s * (1 + ds*satMask))
	l2 := clamp01(l + dl*0.25*satMask*min(l, 1-l)*4)
	nr, ng, nb := hslToRGB(h2, s2, l2)
	return dec(nr), dec(ng), dec(nb)
}
