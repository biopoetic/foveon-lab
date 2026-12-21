package render

// Creative grading & optical bloom (Phase 4): linear-light White Balance
// Temp/Tint, Split Toning, radial Colour Vignette, and Optical Bloom.
// Every op is an exact no-op when its parameters are 0, so existing presets
// and byte-pinned tests are completely untouched.

import (
	"math"

	"github.com/biopoetic/foveon-lab/preset"
)

const (
	bloomThreshold = 0.65 // linear luminance threshold for optical bloom
	bloomMax       = 0.45 // maximum bloom intensity at Bloom = 1
)

type gradingOp struct {
	wbOn bool
	wb   [3]float32

	splitOn  bool
	sRGB     [3]float32
	hRGB     [3]float32
	sSat     float32
	hSat     float32
	splitMid float32

	vigOn  bool
	vigAmt float32
	vigMid float32

	bloom  []float32
	bloomK float32
	bloomR int
}

// wbGains maps WBTemp (-1 cool .. +1 warm) and WBTint (-1 green .. +1 magenta)
// to luminance-preserving linear RGB multipliers. (0, 0) -> (1, 1, 1).
func wbGains(temp, tint float64) [3]float32 {
	if temp == 0 && tint == 0 {
		return [3]float32{1, 1, 1}
	}
	r := math.Exp2(0.55*temp + 0.25*tint)
	g := math.Exp2(-0.35 * tint)
	b := math.Exp2(-0.55*temp + 0.25*tint)
	y := 0.2126*r + 0.7152*g + 0.0722*b
	return [3]float32{float32(r / y), float32(g / y), float32(b / y)}
}

// hueTintRGB returns a zero-luminance chroma tint vector for a hue in [0, 360).
func hueTintRGB(deg float64) [3]float32 {
	h := math.Mod(deg, 360)
	if h < 0 {
		h += 360
	}
	hp := h / 60
	x := 1 - math.Abs(math.Mod(hp, 2)-1)
	var r, g, b float64
	switch {
	case hp < 1:
		r, g = 1, x
	case hp < 2:
		r, g = x, 1
	case hp < 3:
		g, b = 1, x
	case hp < 4:
		g, b = x, 1
	case hp < 5:
		r, b = x, 1
	default:
		r, b = 1, x
	}
	y := 0.2126*r + 0.7152*g + 0.0722*b
	return [3]float32{float32(r - y), float32(g - y), float32(b - y)}
}

func (b *Base) bloomLight(r int) []float32 {
	b.filmMu.Lock()
	defer b.filmMu.Unlock()
	if bl, ok := b.blooms[r]; ok {
		return bl
	}
	n := b.W * b.H
	v := make([]float32, n)
	for i := range v {
		y := 0.2126*b.Pix[i*3] + 0.7152*b.Pix[i*3+1] + 0.0722*b.Pix[i*3+2]
		if y > bloomThreshold {
			v[i] = y - bloomThreshold
		}
	}
	tmp := make([]float32, n)
	for k := 0; k < 3; k++ {
		boxBlur(v, tmp, b.W, b.H, r)
	}
	if b.blooms == nil {
		b.blooms = map[int][]float32{}
	}
	b.blooms[r] = v
	return v
}

func newGrading(b *Base, p preset.Params, buildBloom bool) gradingOp {
	var g gradingOp
	if p.WBTemp != 0 || p.WBTint != 0 {
		g.wbOn = true
		g.wb = wbGains(p.WBTemp, p.WBTint)
	} else {
		g.wb = [3]float32{1, 1, 1}
	}
	if p.SplitShadowSat > 0 || p.SplitHighSat > 0 {
		g.splitOn = true
		g.sRGB = hueTintRGB(p.SplitShadowHue)
		g.hRGB = hueTintRGB(p.SplitHighHue)
		g.sSat = float32(math.Max(0, math.Min(1, p.SplitShadowSat)))
		g.hSat = float32(math.Max(0, math.Min(1, p.SplitHighSat)))
		mid := 0.5 - 0.35*p.SplitBalance
		if mid < 0.15 {
			mid = 0.15
		} else if mid > 0.85 {
			mid = 0.85
		}
		g.splitMid = float32(mid)
	}
	if p.VignetteAmount != 0 {
		g.vigOn = true
		g.vigAmt = float32(math.Max(-1, math.Min(1, p.VignetteAmount)))
		m := p.VignetteMid
		if m <= 0 {
			m = 0.5
		}
		if m < 0.05 {
			m = 0.05
		} else if m > 0.95 {
			m = 0.95
		}
		g.vigMid = float32(m)
	}
	if p.Bloom > 0 {
		g.bloomR = max(1, int(math.Round(haloSigma/b.pitch(p))))
		g.bloomK = float32(math.Min(1, p.Bloom) * bloomMax)
		if buildBloom {
			g.bloom = b.bloomLight(g.bloomR)
		}
	}
	return g
}

func (g *gradingOp) addBloom(i int, r, gr, bl float32) (float32, float32, float32) {
	if g.bloom == nil {
		return r, gr, bl
	}
	v := g.bloomK * g.bloom[i]
	return r + v, gr + v, bl + v
}

func (g *gradingOp) applyWB(r, gr, bl float32) (float32, float32, float32) {
	if !g.wbOn {
		return r, gr, bl
	}
	return r * g.wb[0], gr * g.wb[1], bl * g.wb[2]
}

func (g *gradingOp) applySplit(r, gr, bl float32) (float32, float32, float32) {
	if !g.splitOn {
		return r, gr, bl
	}
	er, eg, eb := enc(r), enc(gr), enc(bl)
	y := 0.2126*er + 0.7152*eg + 0.0722*eb
	var ws, wh float32
	if g.sSat > 0 && y < g.splitMid {
		t := 1 - y/g.splitMid
		fade := y * 6
		if fade > 1 {
			fade = 1
		}
		ws = t * t * g.sSat * 0.35 * fade
	}
	if g.hSat > 0 && y > g.splitMid {
		t := (y - g.splitMid) / (1 - g.splitMid)
		fade := (1 - y) * 6
		if fade > 1 {
			fade = 1
		}
		wh = float32(math.Pow(float64(t), 1.5)) * g.hSat * 0.35 * fade
	}
	if ws == 0 && wh == 0 {
		return r, gr, bl
	}
	er = clamp01(er + ws*g.sRGB[0] + wh*g.hRGB[0])
	eg = clamp01(eg + ws*g.sRGB[1] + wh*g.hRGB[1])
	eb = clamp01(eb + ws*g.sRGB[2] + wh*g.hRGB[2])
	return dec(er), dec(eg), dec(eb)
}

func (g *gradingOp) vigGain(x, y, w, h int) float32 {
	if !g.vigOn {
		return 1
	}
	dx := (float64(x)+0.5)/float64(w) - 0.5
	dy := (float64(y)+0.5)/float64(h) - 0.5
	rn := math.Hypot(dx, dy) / 0.7071067811865476
	inner := float64(g.vigMid) * 0.7
	t := (rn - inner) / math.Max(0.05, 1-inner)
	if t <= 0 {
		return 1
	}
	if t > 1 {
		t = 1
	}
	t = t * t * (3 - 2*t)
	return float32(math.Exp2(float64(g.vigAmt) * 2.0 * t))
}
