//go:build research

package main

// TASK-93 measures: the t86 ladder (own matrix, own curves, refined own fit),
// the REPORT-90 low-pass/detail split, the per-photo gain predictor tests and
// the lilac-sky measure.

import (
	"encoding/csv"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/biopoetic/foveon-lab/calib"
	"github.com/biopoetic/foveon-lab/preset"
	"github.com/biopoetic/foveon-lab/render"
)

// R93 is one photo's error at every rung (8-bit sRGB mean absolute error).
type R93 struct {
	E0, EExp, EGains, EMatrix, ECurves, EOwn, EOwnCalib float64
	Gains                                               [3]float64
	LG                                                  [3]float64
	ExpGain, ExpLG                                      float64

	// REPORT-90's 4 px split, applied to the held-out base, +gains and own
	// fit images.
	Low0, Detail0         float64
	LowGains, DetailGains float64
	LowOwn, DetailOwn     float64
}

// ---------- small helpers ----------

func applyCorrection93(c *render.RawCorrection, l *render.Linear) *render.Linear {
	o := *l
	o.Pix = append([]float32(nil), l.Pix...)
	c.Apply(&o)
	return &o
}

func mean93(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	var s float64
	for _, x := range v {
		s += x
	}
	return s / float64(len(v))
}

func median93(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	c := append([]float64(nil), v...)
	sort.Float64s(c)
	n := len(c)
	if n%2 == 1 {
		return c[n/2]
	}
	return (c[n/2-1] + c[n/2]) / 2
}

func lgains93(g [3]float64) [3]float64 {
	l := func(v float64) float64 {
		if v <= 0 || math.IsNaN(v) || math.IsInf(v, 0) {
			return 0
		}
		return math.Log2(v)
	}
	return [3]float64{l(g[1]), l(g[0]) - l(g[1]), l(g[2]) - l(g[1])}
}

func scaleImage93(l *render.Linear, g [3]float64) *render.Linear {
	o := &render.Linear{W: l.W, H: l.H, Pix: make([]float32, len(l.Pix)), Scale: l.Scale, Frame: l.Frame, ISO: l.ISO, Sensor: l.Sensor}
	for i := 0; i < len(l.Pix); i += 3 {
		for k := 0; k < 3; k++ {
			o.Pix[i+k] = float32(math.Min(1, float64(l.Pix[i+k])*g[k]))
		}
	}
	return o
}

func clampLG93(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Max(-2, math.Min(2, v))
}

func applyLGains93(l *render.Linear, lg [3]float64) *render.Linear {
	g := [3]float64{
		math.Exp2(clampLG93(lg[0] + clampLG93(lg[1]))),
		math.Exp2(clampLG93(lg[0])),
		math.Exp2(clampLG93(lg[0] + clampLG93(lg[2]))),
	}
	return scaleImage93(l, g)
}

func errWithGains93(pred, spp *render.Linear, g [3]float64) float64 {
	n := min(len(pred.Pix), len(spp.Pix))
	var e float64
	for i := 0; i < n; i++ {
		a := float64(pred.Pix[i]) * g[i%3]
		if a > 1 {
			a = 1
		}
		e += math.Abs(float64(render.ToSRGB(float32(a)) - render.ToSRGB(spp.Pix[i])))
	}
	if n == 0 {
		return 0
	}
	return e / float64(n) * 255
}

func errWithLGains93(pred, spp *render.Linear, lg [3]float64) float64 {
	g := [3]float64{
		math.Exp2(clampLG93(lg[0] + clampLG93(lg[1]))),
		math.Exp2(clampLG93(lg[0])),
		math.Exp2(clampLG93(lg[0] + clampLG93(lg[2]))),
	}
	return errWithGains93(pred, spp, g)
}

func channelGains93(pred, spp *render.Linear) [3]float64 {
	var a, b [3]float64
	for i := 0; i < len(pred.Pix); i += 3 {
		if max(spp.Pix[i], spp.Pix[i+1], spp.Pix[i+2]) > 0.95 {
			continue
		}
		for k := 0; k < 3; k++ {
			a[k] += float64(pred.Pix[i+k])
			b[k] += float64(spp.Pix[i+k])
		}
	}
	var g [3]float64
	for k := 0; k < 3; k++ {
		if a[k] > 0 {
			g[k] = b[k] / a[k]
		} else {
			g[k] = 1
		}
		if math.IsNaN(g[k]) || math.IsInf(g[k], 0) || g[k] <= 0 {
			g[k] = 1
		}
	}
	return g
}

func exposureGain93(pred, spp *render.Linear) float64 {
	var a, b float64
	for i := 0; i < len(pred.Pix); i += 3 {
		if max(spp.Pix[i], spp.Pix[i+1], spp.Pix[i+2]) > 0.95 {
			continue
		}
		a += float64(0.2126*pred.Pix[i] + 0.7152*pred.Pix[i+1] + 0.0722*pred.Pix[i+2])
		b += float64(0.2126*spp.Pix[i] + 0.7152*spp.Pix[i+1] + 0.0722*spp.Pix[i+2])
	}
	if a <= 0 {
		return 1
	}
	return b / a
}

func errorMap93(a, b *render.Linear) []float64 {
	n := min(len(a.Pix), len(b.Pix)) / 3
	out := make([]float64, n)
	for i := 0; i < n; i++ {
		var e float64
		for k := 0; k < 3; k++ {
			e += math.Abs(float64(render.ToSRGB(a.Pix[i*3+k]) - render.ToSRGB(b.Pix[i*3+k])))
		}
		out[i] = e / 3 * 255
	}
	return out
}

// ---------- gaussian low-pass ----------

func gaussianBlur93(l *render.Linear, sigma float64) *render.Linear {
	r := int(math.Ceil(3 * sigma))
	if r < 1 {
		r = 1
	}
	k := make([]float64, 2*r+1)
	var sum float64
	for i := -r; i <= r; i++ {
		v := math.Exp(-float64(i*i) / (2 * sigma * sigma))
		k[i+r] = v
		sum += v
	}
	for i := range k {
		k[i] /= sum
	}
	w, h := l.W, l.H
	tmp := make([]float32, w*h*3)
	out := &render.Linear{W: w, H: h, Pix: make([]float32, w*h*3), Scale: l.Scale, Frame: l.Frame, ISO: l.ISO, Sensor: l.Sensor}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var s [3]float64
			for d := -r; d <= r; d++ {
				xx := min(w-1, max(0, x+d))
				i := (y*w + xx) * 3
				for c := 0; c < 3; c++ {
					s[c] += k[d+r] * float64(l.Pix[i+c])
				}
			}
			o := (y*w + x) * 3
			for c := 0; c < 3; c++ {
				tmp[o+c] = float32(s[c])
			}
		}
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var s [3]float64
			for d := -r; d <= r; d++ {
				yy := min(h-1, max(0, y+d))
				i := (yy*w + x) * 3
				for c := 0; c < 3; c++ {
					s[c] += k[d+r] * float64(tmp[i+c])
				}
			}
			o := (y*w + x) * 3
			for c := 0; c < 3; c++ {
				out.Pix[o+c] = float32(s[c])
			}
		}
	}
	return out
}

func lowDetail93(a, b *render.Linear, sigma float64) (low, detail float64) {
	full := calib.MeanError(a, b)
	la, lb := gaussianBlur93(a, sigma), gaussianBlur93(b, sigma)
	low = calib.MeanError(la, lb)
	return low, full - low
}

// ---------- own fit (t86's alternating least squares) ----------

func inverse393(m [3][3]float64) ([3][3]float64, bool) {
	det := m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1]) -
		m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0]) +
		m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0])
	if det == 0 {
		return m, false
	}
	var r [3][3]float64
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			i1, i2, j1, j2 := (j+1)%3, (j+2)%3, (i+1)%3, (i+2)%3
			r[i][j] = (m[i1][j1]*m[i2][j2] - m[i1][j2]*m[i2][j1]) / det
		}
	}
	return r, true
}

func invCurve93(curve [64]float64, v float64) float64 {
	type pt struct{ x, y float64 }
	var ps []pt
	for b := 0; b < 64; b++ {
		if curve[b] < 0 {
			continue
		}
		ps = append(ps, pt{(float64(b) + 0.5) / 64, curve[b]})
	}
	if len(ps) == 0 {
		return v
	}
	if v <= ps[0].y {
		return ps[0].x
	}
	if v >= ps[len(ps)-1].y {
		return ps[len(ps)-1].x
	}
	for i := 0; i+1 < len(ps); i++ {
		a, b := ps[i], ps[i+1]
		if v >= a.y && v <= b.y {
			if b.y == a.y {
				return a.x
			}
			return a.x + (v-a.y)/(b.y-a.y)*(b.x-a.x)
		}
	}
	return v
}

func matrixForCurves93(raw, spp *render.Linear, curves [3][64]float64) [9]float64 {
	var inv [3][256]float64
	for k := 0; k < 3; k++ {
		for i := 0; i < 256; i++ {
			inv[k][i] = invCurve93(curves[k], float64(i)/255)
		}
	}
	var ata, atb [3][3]float64
	for i := 0; i < len(spp.Pix); i += 3 {
		if max(spp.Pix[i], spp.Pix[i+1], spp.Pix[i+2]) > 0.95 {
			continue
		}
		var x, y [3]float64
		for k := 0; k < 3; k++ {
			x[k] = float64(raw.Pix[i+k])
			lv := min(255, max(0, int(math.Round(float64(render.ToSRGB(spp.Pix[i+k]))*255))))
			y[k] = float64(render.ToLinear(float32(inv[k][lv])))
		}
		for r := 0; r < 3; r++ {
			for q := 0; q < 3; q++ {
				ata[r][q] += x[r] * x[q]
				atb[r][q] += y[r] * x[q]
			}
		}
	}
	invA, ok := inverse393(ata)
	if !ok {
		return [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	}
	var m [9]float64
	for r := 0; r < 3; r++ {
		for q := 0; q < 3; q++ {
			for k := 0; k < 3; k++ {
				m[r*3+q] += atb[r][k] * invA[k][q]
			}
		}
	}
	return m
}

func fitCurves93(raw, spp *render.Linear, m [9]float64) [3][64]float64 {
	var sum, cnt [3][64]float64
	for i := 0; i < len(spp.Pix); i += 3 {
		r, g, b := float64(raw.Pix[i]), float64(raw.Pix[i+1]), float64(raw.Pix[i+2])
		v := [3]float64{m[0]*r + m[1]*g + m[2]*b, m[3]*r + m[4]*g + m[5]*b, m[6]*r + m[7]*g + m[8]*b}
		for k := 0; k < 3; k++ {
			if v[k] <= 0 {
				continue
			}
			e := float64(render.ToSRGB(float32(math.Max(0, math.Min(1, v[k])))))
			bin := min(63, int(e*64))
			sum[k][bin] += float64(render.ToSRGB(spp.Pix[i+k]))
			cnt[k][bin]++
		}
	}
	var c render.RawCorrection
	c.Matrix = m
	for k := 0; k < 3; k++ {
		for b := 0; b < 64; b++ {
			c.Curves[k][b] = -1
			if cnt[k][b] > 50 {
				c.Curves[k][b] = sum[k][b] / cnt[k][b]
			}
		}
	}
	c.MakeMonotone()
	return c.Curves
}

func ownFit93(s *s93) (render.RawCorrection, float64) {
	first := calib.FitMapping([]calib.RawPair{rawPair93(s)})
	calibErr := calib.MeanError(applyCorrection93(&first, s.Raw), s.SPP)
	c := first
	best := calibErr
	for it := 0; it < 4; it++ {
		m := matrixForCurves93(s.Raw, s.SPP, c.Curves)
		nc := render.RawCorrection{Matrix: m, Curves: fitCurves93(s.Raw, s.SPP, m)}
		e := calib.MeanError(applyCorrection93(&nc, s.Raw), s.SPP)
		if e >= best-1e-4 {
			break
		}
		c, best = nc, e
	}
	return c, calibErr
}

// ---------- the ladder ----------

func ladder93(s *s93, base render.RawCorrection) (R93, error) {
	var r R93
	pred := applyCorrection93(&base, s.Raw)
	r.E0 = calib.MeanError(pred, s.SPP)
	eg := exposureGain93(pred, s.SPP)
	r.ExpGain, r.ExpLG = eg, math.Log2(eg)
	r.EExp = calib.MeanError(scaleImage93(pred, [3]float64{eg, eg, eg}), s.SPP)
	g := channelGains93(pred, s.SPP)
	r.Gains, r.LG = g, lgains93(g)
	r.EGains = errWithGains93(pred, s.SPP, g)

	mat := render.RawCorrection{Matrix: matrixForCurves93(s.Raw, s.SPP, base.Curves), Curves: base.Curves}
	r.EMatrix = calib.MeanError(applyCorrection93(&mat, s.Raw), s.SPP)
	cur := render.RawCorrection{Matrix: base.Matrix, Curves: fitCurves93(s.Raw, s.SPP, base.Matrix)}
	r.ECurves = calib.MeanError(applyCorrection93(&cur, s.Raw), s.SPP)
	own, calibErr := ownFit93(s)
	r.EOwn = calib.MeanError(applyCorrection93(&own, s.Raw), s.SPP)
	r.EOwnCalib = calibErr

	r.Low0, r.Detail0 = lowDetail93(pred, s.SPP, 4)
	r.LowGains, r.DetailGains = lowDetail93(scaleImage93(pred, g), s.SPP, 4)
	r.LowOwn, r.DetailOwn = lowDetail93(applyCorrection93(&own, s.Raw), s.SPP, 4)
	return r, nil
}

// ---------- features ----------

func features93(s *s93, pred *render.Linear) map[string]float64 {
	f := map[string]float64{}
	f["iso"] = math.Log2(math.Max(1, s.ISO))
	// Only for the deliberate leak control in the gate table.
	f["ownG"], f["ownRG"], f["ownBG"] = s.R.LG[0], s.R.LG[1], s.R.LG[2]
	f["expcomp"] = s.ExpComp
	f["capExpComp"] = s.CapExpComp
	f["expnet"] = s.ExpNet
	f["aperture"] = math.Log2(math.Max(1, s.Aperture))
	f["shutter"] = math.Log2(math.Max(1, s.Shutter))
	f["temp"] = s.TempC
	f["sensorT"] = s.SensorT
	f["boardT"] = s.BoardT
	f["calT"] = s.CalT
	lg := func(v [3]float64) (float64, float64) {
		if v[0] <= 0 || v[1] <= 0 || v[2] <= 0 {
			return 0, 0
		}
		return math.Log2(v[0] / v[1]), math.Log2(v[2] / v[1])
	}
	f["autoRG"], f["autoBG"] = lg(s.AutoGain)
	f["sunRG"], f["sunBG"] = lg(s.SunGain)
	f["custRG"], f["custBG"] = lg(s.CustGain)
	if s.AutoGain[1] > 0 {
		f["autoG"] = math.Log2(s.AutoGain[1])
	}
	if s.SunGain[1] > 0 {
		f["sunG"] = math.Log2(s.SunGain[1])
	}
	if s.CustGain[1] > 0 {
		f["custG"] = math.Log2(s.CustGain[1])
	}
	for i := 0; i < 3; i++ {
		f[fmt.Sprintf("tg%d", i)] = s.TempGain[i]
	}
	if s.AutoNeutral[1] > 0 {
		f["anR"] = math.Log2(math.Max(1e-6, s.AutoNeutral[0]/s.AutoNeutral[1]))
		f["anB"] = math.Log2(math.Max(1e-6, s.AutoNeutral[2]/s.AutoNeutral[1]))
	}

	var sum [3]float64
	var n, clip int
	var logY, chroma float64
	var histY [256]int
	var histC [3][256]int
	var sky, lilac int
	for i := 0; i < len(pred.Pix); i += 3 {
		r, g, b := float64(pred.Pix[i]), float64(pred.Pix[i+1]), float64(pred.Pix[i+2])
		y := 0.2126*r + 0.7152*g + 0.0722*b
		sum[0] += r
		sum[1] += g
		sum[2] += b
		logY += math.Log2(y + 1e-4)
		sr, sg, sb := float64(render.ToSRGB(pred.Pix[i])), float64(render.ToSRGB(pred.Pix[i+1])), float64(render.ToSRGB(pred.Pix[i+2]))
		ss := 0.2126*sr + 0.7152*sg + 0.0722*sb
		histY[min(255, max(0, int(ss*255)))]++
		histC[0][min(255, max(0, int(sr*255)))]++
		histC[1][min(255, max(0, int(sg*255)))]++
		histC[2][min(255, max(0, int(sb*255)))]++
		mx := math.Max(sr, math.Max(sg, sb))
		mn := math.Min(sr, math.Min(sg, sb))
		if mx > 1e-6 {
			chroma += (mx - mn) / mx
		}
		if max(pred.Pix[i], pred.Pix[i+1], pred.Pix[i+2]) > 0.95 {
			clip++
		}
		L, a, bb := lab93(sr, sg, sb)
		if bb < -10 && L > 12 {
			sky++
			h := math.Mod(math.Atan2(bb, a)*180/math.Pi+360, 360)
			if h >= 300 && h < 350 {
				lilac++
			}
		}
		n++
	}
	if n == 0 {
		return f
	}
	f["logY"] = logY / float64(n)
	f["meanY"] = (0.2126*sum[0] + 0.7152*sum[1] + 0.0722*sum[2]) / float64(n)
	f["chroma"] = chroma / float64(n)
	f["sky"] = float64(sky) / float64(n)
	f["lilac"] = float64(lilac) / float64(n)
	f["clip"] = float64(clip) / float64(n)
	if sum[1] > 0 && sum[0] > 0 && sum[2] > 0 {
		f["greyRG"] = math.Log2(sum[0] / sum[1])
		f["greyBG"] = math.Log2(sum[2] / sum[1])
	}
	quant := func(h [256]int, q float64) float64 {
		want := int(float64(n) * q)
		acc := 0
		for b := 0; b < 256; b++ {
			acc += h[b]
			if acc >= want {
				return float64(b) / 255
			}
		}
		return 1
	}
	mr, mg, mb := quant(histC[0], 0.999), quant(histC[1], 0.999), quant(histC[2], 0.999)
	if mg > 0 && mr > 0 && mb > 0 {
		f["maxRG"] = math.Log2(mr / mg)
		f["maxBG"] = math.Log2(mb / mg)
	}
	f["black"] = quant(histY, 0.005)
	f["white"] = quant(histY, 0.995)
	f["median"] = quant(histY, 0.5)

	if s.JPEG != nil && s.JPEG.W == pred.W && s.JPEG.H == pred.H {
		mo, meanY, clipO := balanceMeans(pred)
		mj, _, clipJ := balanceMeans(s.JPEG)
		if mo[1] > 0 && mj[1] > 0 {
			f["jpeg_dr"] = math.Log2(mj[0]/mj[1]) - math.Log2(mo[0]/mo[1])
			f["jpeg_db"] = math.Log2(mj[2]/mj[1]) - math.Log2(mo[2]/mo[1])
		}
		if g, ok := jpegBalanceGains(mo, mj, meanY, clipO, clipJ); ok {
			f["jpeg_ok"] = 1
			f["jpeg_gR"], f["jpeg_gG"], f["jpeg_gB"] = float64(g[0]), float64(g[1]), float64(g[2])
		}
	}
	return f
}

func lab93(r, g, b float64) (L, A, B float64) {
	lin := func(v float64) float64 {
		if v <= 0.04045 {
			return v / 12.92
		}
		return math.Pow((v+0.055)/1.055, 2.4)
	}
	r, g, b = lin(r), lin(g), lin(b)
	x := 0.4124*r + 0.3576*g + 0.1805*b
	y := 0.2126*r + 0.7152*g + 0.0722*b
	z := 0.0193*r + 0.1192*g + 0.9505*b
	f := func(v float64) float64 {
		if v > 216.0/24389 {
			return math.Cbrt(v)
		}
		return (24389.0/27*v + 16) / 116
	}
	fx, fy, fz := f(x/0.9505), f(y/1.0), f(z/1.089)
	return 116*fy - 16, 500 * (fx - fy), 200 * (fy - fz)
}

func skyLilac93(l *render.Linear) (sky, lilac float64) {
	var ns, nl, n int
	for i := 0; i < len(l.Pix); i += 3 {
		L, a, b := lab93(float64(render.ToSRGB(l.Pix[i])), float64(render.ToSRGB(l.Pix[i+1])), float64(render.ToSRGB(l.Pix[i+2])))
		if b < -10 && L > 12 {
			ns++
			h := math.Mod(math.Atan2(b, a)*180/math.Pi+360, 360)
			if h >= 300 && h < 350 {
				nl++
			}
		}
		n++
	}
	if n == 0 {
		return 0, 0
	}
	return float64(ns) / float64(n), float64(nl) / float64(n)
}

// skyBands93 splits the sky pixels by CIELAB hue: 240-260, 260-280,
// 280-300, 300-330 and 330-360 degrees. The shares are of the whole frame,
// so they add up to the sky share.
func skyBands93(l *render.Linear) (sky float64, bands [5]float64) {
	var n int
	for i := 0; i < len(l.Pix); i += 3 {
		L, a, b := lab93(float64(render.ToSRGB(l.Pix[i])), float64(render.ToSRGB(l.Pix[i+1])), float64(render.ToSRGB(l.Pix[i+2])))
		if b < -10 && L > 12 {
			h := math.Mod(math.Atan2(b, a)*180/math.Pi+360, 360)
			switch {
			case h < 260:
				bands[0]++
			case h < 280:
				bands[1]++
			case h < 300:
				bands[2]++
			case h < 330:
				bands[3]++
			default:
				bands[4]++
			}
			sky++
		}
		n++
	}
	if n > 0 {
		for i := range bands {
			bands[i] /= float64(n)
		}
		sky /= float64(n)
	}
	return sky, bands
}

// skyWindow93 finds the window with the most sky pixels, so a lilac crop
// shows sky and not the largest-error (usually dark or red) object.
func skyWindow93(l *render.Linear, ww, wh, step int) (int, int) {
	w, h := l.W, l.H
	mask := make([]float64, w*h)
	for i := 0; i < w*h; i++ {
		L, _, b := lab93(float64(render.ToSRGB(l.Pix[i*3])), float64(render.ToSRGB(l.Pix[i*3+1])), float64(render.ToSRGB(l.Pix[i*3+2])))
		if b < -10 && L > 12 {
			mask[i] = 1
		}
	}
	mw, mh := min(ww, w), min(wh, h)
	iw := w + 1
	ii := make([]float64, iw*(h+1))
	for y := 0; y < h; y++ {
		var row float64
		for x := 0; x < w; x++ {
			row += mask[y*w+x]
			ii[(y+1)*iw+x+1] = ii[y*iw+x+1] + row
		}
	}
	bestX, bestY, best := 0, 0, -1.0
	for y := 0; y+mh <= h; y += step {
		for x := 0; x+mw <= w; x += step {
			s := ii[(y+mh)*iw+x+mw] - ii[y*iw+x+mw] - ii[(y+mh)*iw+x] + ii[y*iw+x]
			if s > best {
				best, bestX, bestY = s, x, y
			}
		}
	}
	return bestX, bestY
}

// appRender93 is the app's current neutral render of s: the shipped raw base,
// the camera-JPEG balance (DP2 only), the bright-chroma pass and the neutral
// render with the body's compensation. It is what "ours today" means to a
// person; the ladder above is the research raw base.
func appRender93(s *s93) (*render.Linear, bool) {
	c := rawCorrectionFor(s.ph)
	if c == nil {
		return nil, false
	}
	l := applyCorrection93(c, s.Raw)
	rawJPEGBalance(s.ph, l)
	render.BrightChromaDenoiseFor(l, calibGroup(s.ph))
	img := render.Render(render.NewBase(l), preset.Neutral(), rawCompensation(s.ph))
	return rgbaToLinear(img), true
}

// ---------- ridge regression ----------

type lin93 struct {
	meanX, stdX []float64
	drop        []bool
	meanY       [3]float64
	coef        [3][]float64
}

func fitRidge93(X [][]float64, Y [][3]float64, train []int, lambda float64) *lin93 {
	k := 0
	if len(train) > 0 {
		k = len(X[train[0]])
	}
	m := &lin93{}
	if k == 0 {
		return m
	}
	m.meanX, m.stdX = make([]float64, k), make([]float64, k)
	m.drop = make([]bool, k)
	for c := 1; c < k; c++ {
		var s, s2 float64
		for _, i := range train {
			v := num93(X[i][c])
			s += v
			s2 += v * v
		}
		n := float64(len(train))
		if n > 0 {
			m.meanX[c] = s / n
		}
		v := s2/n - m.meanX[c]*m.meanX[c]
		m.stdX[c] = math.Sqrt(math.Max(1e-12, v))
		if m.stdX[c] < 1e-4 {
			m.drop[c] = true
			m.stdX[c] = 1
			m.meanX[c] = 0
		}
	}
	m.stdX[0] = 1
	for t := 0; t < 3; t++ {
		for _, i := range train {
			m.meanY[t] += Y[i][t]
		}
		if len(train) > 0 {
			m.meanY[t] /= float64(len(train))
		}
	}
	ata := make([][]float64, k)
	for r := range ata {
		ata[r] = make([]float64, k)
	}
	atb := make([][]float64, 3)
	for t := range atb {
		atb[t] = make([]float64, k)
	}
	z := make([]float64, k)
	for _, i := range train {
		z[0] = 1
		for c := 1; c < k; c++ {
			if m.drop[c] {
				z[c] = 0
				continue
			}
			z[c] = (num93(X[i][c]) - m.meanX[c]) / m.stdX[c]
		}
		for r := 0; r < k; r++ {
			for c := 0; c < k; c++ {
				ata[r][c] += z[r] * z[c]
			}
			for t := 0; t < 3; t++ {
				atb[t][r] += z[r] * (Y[i][t] - m.meanY[t])
			}
		}
	}
	for r := 1; r < k; r++ {
		ata[r][r] += lambda
	}
	for t := 0; t < 3; t++ {
		m.coef[t] = solveDense93(ata, atb[t])
	}
	return m
}

func (m *lin93) predict(x []float64) [3]float64 {
	var o [3]float64
	if len(m.coef[0]) == 0 {
		return m.meanY
	}
	for t := 0; t < 3; t++ {
		s := m.meanY[t]
		for c := range m.coef[t] {
			if c == 0 {
				s += m.coef[t][c]
			} else if c < len(m.drop) && m.drop[c] {
				continue
			} else {
				s += m.coef[t][c] * ((num93(x[c]) - m.meanX[c]) / m.stdX[c])
			}
		}
		o[t] = s
	}
	return o
}

func num93(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

func solveDense93(a [][]float64, b []float64) []float64 {
	n := len(b)
	m := make([][]float64, n)
	for i := range m {
		m[i] = append([]float64(nil), a[i]...)
	}
	x := append([]float64(nil), b...)
	for c := 0; c < n; c++ {
		p := c
		for r := c + 1; r < n; r++ {
			if math.Abs(m[r][c]) > math.Abs(m[p][c]) {
				p = r
			}
		}
		m[c], m[p] = m[p], m[c]
		x[c], x[p] = x[p], x[c]
		if math.Abs(m[c][c]) < 1e-12 {
			continue
		}
		for r := c + 1; r < n; r++ {
			f := m[r][c] / m[c][c]
			for k := c; k < n; k++ {
				m[r][k] -= f * m[c][k]
			}
			x[r] -= f * x[c]
		}
	}
	out := make([]float64, n)
	for r := n - 1; r >= 0; r-- {
		if math.Abs(m[r][r]) < 1e-12 {
			continue
		}
		s := x[r]
		for k := r + 1; k < n; k++ {
			s -= m[r][k] * out[k]
		}
		out[r] = s / m[r][r]
	}
	return out
}

// ---------- designs ----------

func oneHot93(recs []*rec93, val func(*rec93) string) func(*rec93) []float64 {
	seen := map[string]bool{}
	var cats []string
	for _, r := range recs {
		if v := val(r); !seen[v] {
			seen[v] = true
			cats = append(cats, v)
		}
	}
	sort.Strings(cats)
	return func(r *rec93) []float64 {
		out := make([]float64, max(0, len(cats)-1))
		v := val(r)
		for i := 1; i < len(cats); i++ {
			if cats[i] == v {
				out[i-1] = 1
			}
		}
		return out
	}
}

func design93(name string, recs []*rec93) [][]float64 {
	body := oneHot93(recs, func(r *rec93) string { return r.Body })
	wb := oneHot93(recs, func(r *rec93) string { return r.WB })
	f := func(r *rec93, k string) float64 { return r.F[k] }
	base := func(vals ...float64) []float64 { return append([]float64{1}, vals...) }
	out := make([][]float64, len(recs))
	for i, r := range recs {
		switch name {
		case "mean gains (no input)":
			out[i] = []float64{1}
		case "body":
			out[i] = append([]float64{1}, body(r)...)
		case "WB setting":
			out[i] = append([]float64{1}, wb(r)...)
		case "ISO":
			out[i] = base(f(r, "iso"))
		case "EXPCOMP":
			out[i] = base(f(r, "expcomp"), f(r, "capExpComp"))
		case "EXPNET":
			out[i] = base(f(r, "expnet"))
		case "EXPCOMP+EXPNET":
			out[i] = base(f(r, "expcomp"), f(r, "capExpComp"), f(r, "expnet"))
		case "aperture":
			out[i] = base(f(r, "aperture"))
		case "shutter":
			out[i] = base(f(r, "shutter"))
		case "sensor temperature":
			out[i] = base(f(r, "temp"), f(r, "sensorT"))
		case "CAMF Auto gains":
			out[i] = base(f(r, "autoRG"), f(r, "autoBG"), f(r, "autoG"))
		case "CAMF Sunlight gains":
			out[i] = base(f(r, "sunRG"), f(r, "sunBG"), f(r, "sunG"))
		case "CAMF Custom gains":
			out[i] = base(f(r, "custRG"), f(r, "custBG"), f(r, "custG"))
		case "CAMF gains + WB":
			out[i] = append(base(f(r, "autoRG"), f(r, "autoBG"), f(r, "autoG"), f(r, "sunRG"), f(r, "sunBG"), f(r, "sunG")), wb(r)...)
		case "CAMF TempGainFact+temperature":
			out[i] = base(f(r, "tg0"), f(r, "tg1"), f(r, "tg2"), f(r, "temp"), f(r, "sensorT"), f(r, "boardT"), f(r, "calT"))
		case "all recorded":
			v := base(f(r, "iso"), f(r, "expcomp"), f(r, "capExpComp"), f(r, "expnet"),
				f(r, "aperture"), f(r, "shutter"), f(r, "temp"), f(r, "sensorT"), f(r, "boardT"), f(r, "calT"),
				f(r, "autoRG"), f(r, "autoBG"), f(r, "autoG"), f(r, "sunRG"), f(r, "sunBG"), f(r, "sunG"), f(r, "custRG"), f(r, "custBG"), f(r, "custG"),
				f(r, "tg0"), f(r, "tg1"), f(r, "tg2"), f(r, "anR"), f(r, "anB"))
			out[i] = append(v, wb(r)...)
		case "log-average luminance":
			out[i] = base(f(r, "logY"))
		case "mean chroma":
			out[i] = base(f(r, "chroma"))
		case "blue sky share":
			out[i] = base(f(r, "sky"))
		case "histogram black/white":
			out[i] = base(f(r, "black"), f(r, "white"), f(r, "median"))
		case "max-RGB white":
			out[i] = base(f(r, "maxRG"), f(r, "maxBG"))
		case "mean colour (grey-world fit)":
			out[i] = base(f(r, "greyRG"), f(r, "greyBG"))
		case "JPEG witness (mean colour)":
			out[i] = base(f(r, "jpeg_dr"), f(r, "jpeg_db"))
		case "all picture":
			out[i] = base(f(r, "logY"), f(r, "meanY"), f(r, "chroma"), f(r, "sky"),
				f(r, "greyRG"), f(r, "greyBG"), f(r, "maxRG"), f(r, "maxBG"),
				f(r, "black"), f(r, "white"), f(r, "median"), f(r, "clip"))
		case "all recorded+picture":
			v := base(f(r, "iso"), f(r, "expcomp"), f(r, "capExpComp"), f(r, "expnet"),
				f(r, "aperture"), f(r, "shutter"), f(r, "temp"), f(r, "sensorT"), f(r, "boardT"), f(r, "calT"),
				f(r, "autoRG"), f(r, "autoBG"), f(r, "autoG"), f(r, "sunRG"), f(r, "sunBG"), f(r, "sunG"), f(r, "custRG"), f(r, "custBG"), f(r, "custG"),
				f(r, "tg0"), f(r, "tg1"), f(r, "tg2"), f(r, "anR"), f(r, "anB"),
				f(r, "logY"), f(r, "meanY"), f(r, "chroma"), f(r, "sky"),
				f(r, "greyRG"), f(r, "greyBG"), f(r, "maxRG"), f(r, "maxBG"),
				f(r, "black"), f(r, "white"), f(r, "median"), f(r, "clip"))
			out[i] = append(v, wb(r)...)
		case "all":
			v := base(f(r, "iso"), f(r, "expcomp"), f(r, "capExpComp"), f(r, "expnet"),
				f(r, "aperture"), f(r, "shutter"), f(r, "temp"), f(r, "sensorT"), f(r, "boardT"), f(r, "calT"),
				f(r, "autoRG"), f(r, "autoBG"), f(r, "autoG"), f(r, "sunRG"), f(r, "sunBG"), f(r, "sunG"), f(r, "custRG"), f(r, "custBG"), f(r, "custG"),
				f(r, "tg0"), f(r, "tg1"), f(r, "tg2"), f(r, "anR"), f(r, "anB"),
				f(r, "logY"), f(r, "meanY"), f(r, "chroma"), f(r, "sky"),
				f(r, "greyRG"), f(r, "greyBG"), f(r, "maxRG"), f(r, "maxBG"),
				f(r, "black"), f(r, "white"), f(r, "median"), f(r, "clip"))
			v = append(v, wb(r)...)
			out[i] = append(v, body(r)...)
		default:
			out[i] = []float64{1}
		}
	}
	return out
}

func isDirect93(name string) bool {
	return strings.HasPrefix(name, "direct:") || strings.HasPrefix(name, "leak:")
}

func directLG93(name string, f map[string]float64) ([3]float64, bool) {
	switch name {
	case "direct:no change":
		return [3]float64{}, true
	case "direct:grey world":
		return [3]float64{0, -f["greyRG"], -f["greyBG"]}, true
	case "direct:max-RGB":
		return [3]float64{0, -f["maxRG"], -f["maxBG"]}, true
	case "direct:JPEG balance":
		if f["jpeg_ok"] <= 0 {
			return [3]float64{}, false
		}
		g := [3]float64{f["jpeg_gR"], f["jpeg_gG"], f["jpeg_gB"]}
		return lgains93(g), true
	case "leak: own gains":
		return [3]float64{f["ownG"], f["ownRG"], f["ownBG"]}, true
	}
	return [3]float64{}, false
}

var predNames93 = []string{
	"mean gains (no input)",
	"body",
	"WB setting",
	"ISO",
	"EXPCOMP",
	"EXPNET",
	"EXPCOMP+EXPNET",
	"aperture",
	"shutter",
	"sensor temperature",
	"CAMF Auto gains",
	"CAMF Sunlight gains",
	"CAMF Custom gains",
	"CAMF gains + WB",
	"CAMF TempGainFact+temperature",
	"all recorded",
	"log-average luminance",
	"mean chroma",
	"blue sky share",
	"histogram black/white",
	"max-RGB white",
	"mean colour (grey-world fit)",
	"direct:grey world",
	"direct:max-RGB",
	"direct:no change",
	"leak: own gains",
	"JPEG witness (mean colour)",
	"direct:JPEG balance",
	"all picture",
	"all recorded+picture",
	"all",
}

// ---------- prediction and scoring ----------

type rowP93 struct {
	name   string
	x      [][]float64
	loso   [][3]float64
	lobo   [][3]float64
	loboOK []bool
	has    []bool
}

type predScore93 struct {
	Name          string
	LOORec        float64
	LOORecMed     float64
	LOBORec       float64
	PerBody       map[string]float64
	LoboBody      map[string]float64
	RMSE          [3]float64
	N             int
	E0, EPred, E2 float64
}

type gate93 struct {
	Body     string
	N        int
	Oracle   float64
	ShufMean float64
	ShufLo   float64
	ShufHi   float64
	LeakMax  float64
}

type evalResult93 struct {
	Recs   []*rec93
	Preds  []*predScore93
	Gates  []gate93
	Best   string
	BestLG map[string][3]float64
}

type foldIdx93 struct {
	Body  string
	Shoot int
	Train []int
	Held  []int
}

func evaluate93(recs []*rec93, folds []fold93, samples []*s93, out, cache string, logf func(string, ...any)) (*evalResult93, error) {
	res := &evalResult93{Recs: recs, BestLG: map[string][3]float64{}}
	Y := make([][3]float64, len(recs))
	for i, r := range recs {
		Y[i] = r.R.LG
	}
	var hidden []foldIdx93
	for _, f := range folds {
		var held, train []int
		for i, r := range recs {
			if r.Body == f.Body && r.Shoot == f.Shoot {
				held = append(held, i)
			} else {
				train = append(train, i)
			}
		}
		hidden = append(hidden, foldIdx93{Body: f.Body, Shoot: f.Shoot, Train: train, Held: held})
	}

	var rows []*rowP93
	for _, name := range predNames93 {
		row := &rowP93{
			name: name, loso: make([][3]float64, len(recs)), lobo: make([][3]float64, len(recs)),
			loboOK: make([]bool, len(recs)), has: make([]bool, len(recs)),
		}
		if !isDirect93(name) {
			row.x = design93(name, recs)
		}
		for i, r := range recs {
			row.has[i] = !isDirect93(name) || name != "direct:JPEG balance"
			if name == "JPEG witness (mean colour)" {
				row.has[i] = r.F["jpeg_ok"] > 0
			}
			if isDirect93(name) {
				row.has[i] = true
				if name == "direct:JPEG balance" && r.F["jpeg_ok"] <= 0 {
					row.has[i] = false
				}
			}
		}
		for _, fd := range hidden {
			train := fd.Train
			if name == "JPEG witness (mean colour)" {
				var t []int
				for _, i := range train {
					if row.has[i] {
						t = append(t, i)
					}
				}
				train = t
			}
			var model *lin93
			if !isDirect93(name) {
				model = fitRidge93(row.x, Y, train, 0.5)
			}
			for _, i := range fd.Held {
				if !row.has[i] {
					continue
				}
				if isDirect93(name) {
					if lg, ok := directLG93(name, recs[i].F); ok {
						row.loso[i] = lg
					}
				} else {
					row.loso[i] = model.predict(row.x[i])
				}
			}
		}
		// Leave-one-body-out.
		for _, b := range bodiesOf93(recs) {
			var train []int
			for i, r := range recs {
				if r.Body != b && row.has[i] {
					train = append(train, i)
				}
			}
			var model *lin93
			if !isDirect93(name) {
				if len(train) < 4 {
					continue
				}
				model = fitRidge93(row.x, Y, train, 0.5)
			}
			for i, r := range recs {
				if r.Body != b || !row.has[i] {
					continue
				}
				if isDirect93(name) {
					if lg, ok := directLG93(name, r.F); ok {
						row.lobo[i], row.loboOK[i] = lg, true
					}
				} else {
					row.lobo[i], row.loboOK[i] = model.predict(row.x[i]), true
				}
			}
		}
		rows = append(rows, row)
	}

	ePred := make([][]float64, len(rows))
	eLobo := make([][]float64, len(rows))
	for i := range ePred {
		ePred[i] = make([]float64, len(recs))
		eLobo[i] = make([]float64, len(recs))
		for j := range ePred[i] {
			ePred[i][j], eLobo[i][j] = math.NaN(), math.NaN()
		}
	}
	eMatrix := map[string][][]float64{}
	bodyRecs := map[string][]int{}
	for i, r := range recs {
		bodyRecs[r.Body] = append(bodyRecs[r.Body], i)
	}
	sampleByName := map[string]*s93{}
	for _, s := range samples {
		sampleByName[s.Name] = s
	}
	foldOf := map[string]fold93{}
	for _, f := range folds {
		foldOf[fmt.Sprintf("%s/%d", f.Body, f.Shoot)] = f
	}
	for _, b := range bodiesOf93(recs) {
		idxs := bodyRecs[b]
		pix := make([]*s93, len(idxs))
		preds := make([]*render.Linear, len(idxs))
		for n, i := range idxs {
			s := sampleByName[recs[i].Name]
			if s == nil {
				return nil, fmt.Errorf("no sample for %s", recs[i].Name)
			}
			if err := loadPixels93(s, cache); err != nil {
				return nil, fmt.Errorf("%s: %w", recs[i].Name, err)
			}
			pix[n] = s
			f := foldOf[fmt.Sprintf("%s/%d", b, recs[i].Shoot)]
			preds[n] = applyCorrection93(&f.Base, s.Raw)
		}
		for n, i := range idxs {
			for p, row := range rows {
				if !recs[i].InSampleBase && row.has[i] {
					ePred[p][i] = errWithLGains93(preds[n], pix[n].SPP, row.loso[i])
				}
				if !recs[i].InSampleBase && row.loboOK[i] {
					eLobo[p][i] = errWithLGains93(preds[n], pix[n].SPP, row.lobo[i])
				}
			}
		}
		mat := make([][]float64, len(idxs))
		for a := range mat {
			mat[a] = make([]float64, len(idxs))
			for c := range idxs {
				mat[a][c] = errWithGains93(preds[a], pix[a].SPP, recs[idxs[c]].R.Gains)
			}
		}
		eMatrix[b] = mat
		for n, i := range idxs {
			if d := math.Abs(mat[n][n] - recs[i].R.EGains); d > 0.02 {
				logf("  warning: %s +gains diagonal %.3f vs measured %.3f", recs[i].Name, mat[n][n], recs[i].R.EGains)
			}
		}
		for _, s := range pix {
			s.Raw, s.SPP, s.JPEG = nil, nil, nil
		}
	}

	heldCount := 0
	for _, r := range recs {
		if !r.InSampleBase {
			heldCount++
		}
	}
	bestP, bestRec := -1, math.Inf(-1)
	for p, row := range rows {
		ps := predScore93{Name: row.name, PerBody: map[string]float64{}, LoboBody: map[string]float64{}}
		var e0, ep, e2, recsPer, loboErrs []float64
		var sq [3]float64
		var sqn int
		for i, r := range recs {
			if r.InSampleBase || math.IsNaN(ePred[p][i]) {
				continue
			}
			e0 = append(e0, r.R.E0)
			ep = append(ep, ePred[p][i])
			e2 = append(e2, r.R.EGains)
			if d := r.R.E0 - r.R.EGains; d > 0.05 {
				recsPer = append(recsPer, (r.R.E0-ePred[p][i])/d)
			}
			for t := 0; t < 3; t++ {
				d := row.loso[i][t] - r.R.LG[t]
				sq[t] += d * d
			}
			sqn++
			if !math.IsNaN(eLobo[p][i]) {
				loboErrs = append(loboErrs, eLobo[p][i])
			}
		}
		ps.N = len(e0)
		if len(e0) > 0 {
			ps.E0, ps.EPred, ps.E2 = mean93(e0), mean93(ep), mean93(e2)
			if den := ps.E0 - ps.E2; math.Abs(den) > 1e-9 {
				ps.LOORec = (ps.E0 - ps.EPred) / den
			}
			ps.LOORecMed = median93(recsPer)
			if sqn > 0 {
				for t := 0; t < 3; t++ {
					ps.RMSE[t] = math.Sqrt(sq[t] / float64(sqn))
				}
			}
		}
		for _, b := range bodiesOf93(recs) {
			var be0, bep, be2 []float64
			for i, r := range recs {
				if r.Body != b || r.InSampleBase || math.IsNaN(ePred[p][i]) {
					continue
				}
				be0, bep, be2 = append(be0, r.R.E0), append(bep, ePred[p][i]), append(be2, r.R.EGains)
			}
			if len(be0) > 0 {
				if den := mean93(be0) - mean93(be2); math.Abs(den) > 1e-9 {
					ps.PerBody[b] = (mean93(be0) - mean93(bep)) / den
				}
			}
			var le0, lep, le2 []float64
			for i, r := range recs {
				if r.Body != b || r.InSampleBase || math.IsNaN(eLobo[p][i]) {
					continue
				}
				le0, lep, le2 = append(le0, r.R.E0), append(lep, eLobo[p][i]), append(le2, r.R.EGains)
			}
			if len(le0) > 0 {
				if den := mean93(le0) - mean93(le2); math.Abs(den) > 1e-9 {
					ps.LoboBody[b] = (mean93(le0) - mean93(lep)) / den
				}
			}
		}
		if len(loboErrs) > 0 {
			var all0, all2 float64
			var n int
			for i, r := range recs {
				if r.InSampleBase || math.IsNaN(eLobo[p][i]) {
					continue
				}
				all0 += r.R.E0
				all2 += r.R.EGains
				n++
			}
			if n > 0 {
				if den := all0/float64(n) - all2/float64(n); math.Abs(den) > 1e-9 {
					ps.LOBORec = (all0/float64(n) - mean93(loboErrs)) / den
				}
			}
		}
		res.Preds = append(res.Preds, &ps)
		if !isDirect93(row.name) && row.name != "body" && !strings.HasPrefix(row.name, "leak:") && ps.N == heldCount && ps.LOORec > bestRec {
			bestP, bestRec = p, ps.LOORec
		}
	}
	if bestP < 0 || bestRec <= 0 {
		for p, row := range rows {
			if row.name == "direct:no change" {
				bestP = p
				break
			}
		}
	}
	res.Best = rows[bestP].name
	for i, r := range recs {
		if r.InSampleBase || math.IsNaN(ePred[bestP][i]) {
			continue
		}
		res.BestLG[r.Name] = rows[bestP].loso[i]
	}

	for _, b := range bodiesOf93(recs) {
		idxs := bodyRecs[b]
		mat := eMatrix[b]
		if len(idxs) < 2 {
			continue
		}
		var e0, e2 []float64
		for _, i := range idxs {
			e0 = append(e0, recs[i].R.E0)
			e2 = append(e2, recs[i].R.EGains)
		}
		den := mean93(e0) - mean93(e2)
		if math.Abs(den) < 1e-9 {
			continue
		}
		var diag float64
		for i := range idxs {
			diag += mat[i][i]
		}
		oracle := (mean93(e0) - diag/float64(len(idxs))) / den
		const draws = 2000
		rec := make([]float64, 0, draws)
		leak := 0.0
		seed := uint64(12345)
		for d := 0; d < draws; d++ {
			perm := derange93(shuffle93(len(idxs), &seed))
			var s float64
			for i := range perm {
				s += mat[i][perm[i]]
			}
			v := (mean93(e0) - s/float64(len(perm))) / den
			rec = append(rec, v)
			if math.Abs(v) > leak {
				leak = math.Abs(v)
			}
		}
		sort.Float64s(rec)
		res.Gates = append(res.Gates, gate93{
			Body: b, N: len(idxs), Oracle: oracle, ShufMean: mean93(rec),
			ShufLo: rec[len(rec)*5/1000], ShufHi: rec[len(rec)*995/1000], LeakMax: leak,
		})
	}

	writePhotosCSV93(filepath.Join(out, "photos.csv"), recs)
	writePredictorsCSV93(filepath.Join(out, "predictors.csv"), res.Preds)
	writeGatesCSV93(filepath.Join(out, "gates.csv"), res.Gates)
	if err := writeTables93(filepath.Join(out, "tables.md"), res); err != nil {
		return nil, err
	}
	lilac93(res, samples, folds, out, cache, logf)
	return res, nil
}

func bodiesOf93(recs []*rec93) []string {
	seen := map[string]bool{}
	var out []string
	for _, r := range recs {
		if !seen[r.Body] {
			seen[r.Body] = true
			out = append(out, r.Body)
		}
	}
	sort.Strings(out)
	return out
}

func shuffle93(n int, seed *uint64) []int {
	p := make([]int, n)
	for i := range p {
		p[i] = i
	}
	for i := n - 1; i > 0; i-- {
		*seed = *seed*6364136223846793005 + 1442695040888963407
		j := int((*seed >> 33) % uint64(i+1))
		p[i], p[j] = p[j], p[i]
	}
	return p
}

// derange93 makes a permutation have no fixed point, so every photo's
// prediction comes from a different photo.
func derange93(p []int) []int {
	for i := range p {
		if p[i] == i {
			j := (i + 1) % len(p)
			p[i], p[j] = p[j], p[i]
		}
	}
	return p
}

// ---------- tables ----------

func writePredictorsCSV93(path string, ps []*predScore93) {
	f, err := os.Create(path)
	if err != nil {
		return
	}
	defer f.Close()
	cw := csv.NewWriter(f)
	defer cw.Flush()
	cw.Write([]string{"predictor", "n", "loo_recovery", "loo_recovery_median", "lobo_recovery",
		"rmse_G", "rmse_RG", "rmse_BG", "sd9", "sd10", "sd14"})
	for _, p := range ps {
		cw.Write([]string{p.Name, fmt.Sprintf("%d", p.N), fmt.Sprintf("%.4f", p.LOORec),
			fmt.Sprintf("%.4f", p.LOORecMed), fmt.Sprintf("%.4f", p.LOBORec),
			fmt.Sprintf("%.4f", p.RMSE[0]), fmt.Sprintf("%.4f", p.RMSE[1]), fmt.Sprintf("%.4f", p.RMSE[2]),
			fmt.Sprintf("%.4f", p.PerBody["SD9"]), fmt.Sprintf("%.4f", p.PerBody["SD10"]), fmt.Sprintf("%.4f", p.PerBody["SD14"])})
	}
}

func writeGatesCSV93(path string, gs []gate93) {
	f, err := os.Create(path)
	if err != nil {
		return
	}
	defer f.Close()
	cw := csv.NewWriter(f)
	defer cw.Flush()
	cw.Write([]string{"body", "n", "oracle_recovery", "shuffle_mean", "shuffle_p005", "shuffle_p995", "max_abs_draw"})
	for _, g := range gs {
		cw.Write([]string{g.Body, fmt.Sprintf("%d", g.N), fmt.Sprintf("%.4f", g.Oracle),
			fmt.Sprintf("%.4f", g.ShufMean), fmt.Sprintf("%.4f", g.ShufLo), fmt.Sprintf("%.4f", g.ShufHi),
			fmt.Sprintf("%.4f", g.LeakMax)})
	}
}

func writeTables93(path string, res *evalResult93) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := func(format string, a ...any) { fmt.Fprintf(f, format, a...) }
	w("# TASK-93 tables\n\n")
	w("Errors are 8-bit sRGB mean absolute difference (the measure `calib.DiagnoseRaw` prints).\n")
	w("`held out` = matrix+curves fitted on the other shoots of the same body; +exp, +gains, +matrix, +curves and own fit are in-sample for the photo.\n")
	w("SD15 is one shoot, so its base is in-sample and it is not scored held out.\n\n")

	w("## Table 1 — shoots\n\n")
	w("| body | photos | shoots | photos/shoot | note |\n|---|---:|---:|---|---|\n")
	byBody := map[string][]*rec93{}
	for _, r := range res.Recs {
		byBody[r.Body] = append(byBody[r.Body], r)
	}
	for _, b := range bodiesOf93(res.Recs) {
		xs := byBody[b]
		sh := map[int]bool{}
		for _, r := range xs {
			sh[r.Shoot] = true
		}
		note := "held out leave-one-shoot-out"
		if len(sh) < 3 {
			note = "fewer than 3 shoots: report only, not held out"
		}
		if len(sh) == 1 {
			note = "one series: in-sample only"
		}
		w("| %s | %d | %d | %.1f | %s |\n", b, len(xs), len(sh), float64(len(xs))/float64(len(sh)), note)
	}

	w("\n## Table 1b — what the files record\n\n")
	w("`auto/sun/custom` are CAMF per-illuminant gain matrices present (3 numbers); `temp` is IMAGERTEMP, `sensorT` the CAMF sensor temperature; `jpeg` a full embedded preview the JPEG witness could read. WB names are the recorded PROP `WB_DESC` values.\n\n")
	w("| body | n | WB names | auto | sun | custom | temp | sensorT | TempGainFact | jpeg |\n")
	w("|---|---:|---|---:|---:|---:|---:|---:|---:|---:|\n")
	for _, b := range bodiesOf93(res.Recs) {
		xs := byBody[b]
		var nAuto, nSun, nCust, nTemp, nST, nTG, nJPEG int
		wbs := map[string]bool{}
		for _, r := range xs {
			if r.AutoGain[0] > 0 && r.AutoGain[1] > 0 && r.AutoGain[2] > 0 {
				nAuto++
			}
			if r.SunGain[0] > 0 && r.SunGain[1] > 0 && r.SunGain[2] > 0 {
				nSun++
			}
			if r.CustGain[0] > 0 && r.CustGain[1] > 0 && r.CustGain[2] > 0 {
				nCust++
			}
			if r.TempC != 0 {
				nTemp++
			}
			if r.SensorT != 0 {
				nST++
			}
			if r.TempGain[0] != 0 || r.TempGain[1] != 0 || r.TempGain[2] != 0 {
				nTG++
			}
			if r.F["jpeg_ok"] > 0 {
				nJPEG++
			}
			wbs[r.WB] = true
		}
		var names []string
		for k := range wbs {
			names = append(names, k)
		}
		sort.Strings(names)
		w("| %s | %d | %s | %d | %d | %d | %d | %d | %d | %d |\n",
			b, len(xs), strings.Join(names, ", "), nAuto, nSun, nCust, nTemp, nST, nTG, nJPEG)
	}

	w("\n## Table 2 — per-photo ladder\n\n")
	w("| photo | body | shoot | ISO | WB | held? | held out | +exp | +gains | +matrix | +curves | own fit | own fit (calib) | low4 | detail4 | G | R-G | B-G |\n")
	w("|---|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n")
	for _, r := range res.Recs {
		held := "yes"
		if r.InSampleBase {
			held = "no (in-sample)"
		}
		w("| %s | %s | %d | %.0f | %s | %s | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %+.2f | %+.2f | %+.2f |\n",
			r.Name, r.Body, r.Shoot, r.ISO, r.WB, held, r.R.E0, r.R.EExp, r.R.EGains, r.R.EMatrix, r.R.ECurves,
			r.R.EOwn, r.R.EOwnCalib, r.R.Low0, r.R.Detail0, r.R.LG[0], r.R.LG[1], r.R.LG[2])
	}

	for _, kind := range []string{"means", "medians"} {
		w("\n## Table %d — %s per body\n\n", 3+boolInt93(kind == "medians"), kind)
		w("| body | n | held out | +exp | +gains | +matrix | +curves | own fit | low4 base | detail4 base | low4 own | detail4 own |\n")
		w("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n")
		for _, b := range bodiesOf93(res.Recs) {
			var e0, e1, e2, e3, e4, e5, lo, de, loo, doo []float64
			for _, r := range res.Recs {
				if r.Body != b {
					continue
				}
				e0, e1, e2, e3, e4, e5 = append(e0, r.R.E0), append(e1, r.R.EExp), append(e2, r.R.EGains),
					append(e3, r.R.EMatrix), append(e4, r.R.ECurves), append(e5, r.R.EOwn)
				lo, de = append(lo, r.R.Low0), append(de, r.R.Detail0)
				loo, doo = append(loo, r.R.LowOwn), append(doo, r.R.DetailOwn)
			}
			fn := mean93
			if kind == "medians" {
				fn = median93
			}
			w("| %s | %d | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f |\n",
				b, len(e0), fn(e0), fn(e1), fn(e2), fn(e3), fn(e4), fn(e5), fn(lo), fn(de), fn(loo), fn(doo))
		}
	}

	w("\n## Table 5 — predictor recovery (held out)\n\n")
	w("LOSO = model fitted on all other shoots; LOBO = fitted on the other bodies. Recovery = (held out error − predicted)/(held out error − +gains error).\n")
	w("| predictor | n | LOSO recovery | LOSO median | SD9 | SD10 | SD14 | LOBO recovery | LOBO SD9 | LOBO SD10 | LOBO SD14 | RMSE G | RMSE R-G | RMSE B-G |\n")
	w("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n")
	pct := func(m map[string]float64, b string) string {
		v, ok := m[b]
		if !ok {
			return "—"
		}
		return fmt.Sprintf("%+.0f%%", 100*v)
	}
	for _, p := range res.Preds {
		w("| %s | %d | %+.0f%% | %+.0f%% | %s | %s | %s | %+.0f%% | %s | %s | %s | %.3f | %.3f | %.3f |\n",
			p.Name, p.N, 100*p.LOORec, 100*p.LOORecMed, pct(p.PerBody, "SD9"), pct(p.PerBody, "SD10"), pct(p.PerBody, "SD14"),
			100*p.LOBORec, pct(p.LoboBody, "SD9"), pct(p.LoboBody, "SD10"), pct(p.LoboBody, "SD14"),
			p.RMSE[0], p.RMSE[1], p.RMSE[2])
	}

	w("\n## Table 6 — the check that must fail (shuffled gains)\n\n")
	w("| body | n | oracle (own gains) | shuffled mean | 5%% | 95%% | max abs draw |\n")
	w("|---|---:|---:|---:|---:|---:|---:|\n")
	for _, g := range res.Gates {
		w("| %s | %d | %+.0f%% | %+.1f%% | %+.1f%% | %+.1f%% | %.1f%% |\n",
			g.Body, g.N, 100*g.Oracle, 100*g.ShufMean, 100*g.ShufLo, 100*g.ShufHi, 100*g.LeakMax)
	}
	return nil
}

func boolInt93(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ---------- lilac ----------

func lilac93(res *evalResult93, samples []*s93, folds []fold93, out, cache string, logf func(string, ...any)) {
	foldOf := map[string]fold93{}
	for _, f := range folds {
		foldOf[fmt.Sprintf("%s/%d", f.Body, f.Shoot)] = f
	}
	byName := map[string]*s93{}
	for _, s := range samples {
		byName[s.Name] = s
	}
	type lrow struct {
		name                        string
		sky, base, spp, best, delta float64
		app                         float64
		bandsBase, bandsSPP         [5]float64
	}
	var rows []lrow
	nCrop := 0
	for _, r := range res.Recs {
		if r.Body != "SD14" || r.F["sky"] < 0.02 {
			continue
		}
		s := byName[r.Name]
		if s == nil {
			continue
		}
		if err := loadPixels93(s, cache); err != nil {
			continue
		}
		f := foldOf[fmt.Sprintf("%s/%d", r.Body, r.Shoot)]
		pred := applyCorrection93(&f.Base, s.Raw)
		best := applyLGains93(pred, res.BestLG[r.Name])
		sky, lilacBase := skyLilac93(pred)
		_, lilacSPP := skyLilac93(s.SPP)
		_, lilacBest := skyLilac93(best)
		_, bandsBase := skyBands93(pred)
		_, bandsSPP := skyBands93(s.SPP)
		appLilac := 0.0
		if app, ok := appRender93(s); ok {
			_, appLilac = skyLilac93(app)
		}
		rows = append(rows, lrow{r.Name, sky, lilacBase, lilacSPP, lilacBest, lilacBest - lilacBase, appLilac, bandsBase, bandsSPP})
		// Sky crops: SPP | our base | base + best, in the sky, not the worst
		// error window (which is usually the red hull or a dark object).
		if nCrop < 2 {
			em := errorMap93(best, s.SPP)
			x0, y0 := skyWindow93(s.SPP, 300, 220, 20)
			name := fmt.Sprintf("sky_%d_%s.png", nCrop+1, r.Name)
			if err := writePanels93(filepath.Join(out, name), s.SPP, pred, best, em, s.SPP.W, x0, y0, 300, 220, 2); err == nil {
				nCrop++
			}
		}
		s.Raw, s.SPP, s.JPEG = nil, nil, nil
	}
	byName = nil
	var b strings.Builder
	b.WriteString("Lilac share of the frame: sky pixels are CIELAB b* < -10 and L* > 12; lilac is a sky pixel with hue 300–350°.\n\n")
	b.WriteString("`app today` is the app's current neutral render (shipped raw base + neutral render), the thing a person sees; `base` is this tool's held-out research raw base.\n\n")
	b.WriteString("The hue columns are shares of the frame in the base render, 260–280°, 280–300°, 300–330° and 330–360°; `SPP 300–330` is SPP's.\n\n")
	b.WriteString("| photo | sky share | lilac base | lilac app today | lilac SPP | lilac + best | change | base 260–280 | base 280–300 | base 300–330 | base 330–360 | SPP 300–330 |\n")
	b.WriteString("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n")
	var sky, base, spp, best, app []float64
	for _, r := range rows {
		b.WriteString(fmt.Sprintf("| %s | %.3f | %.3f | %.3f | %.3f | %.3f | %+.3f | %.3f | %.3f | %.3f | %.3f | %.3f |\n",
			r.name, r.sky, r.base, r.app, r.spp, r.best, r.delta, r.bandsBase[1], r.bandsBase[2], r.bandsBase[3], r.bandsBase[4], r.bandsSPP[3]))
		sky, base, spp, best, app = append(sky, r.sky), append(base, r.base), append(spp, r.spp), append(best, r.best), append(app, r.app)
	}
	b.WriteString(fmt.Sprintf("\nmean over %d SD14 sky photos: sky %.3f, lilac base %.3f, app today %.3f, SPP %.3f, +best %.3f.\n",
		len(rows), mean93(sky), mean93(base), mean93(app), mean93(spp), mean93(best)))
	b.WriteString("best predictor: " + res.Best + "\n")
	os.WriteFile(filepath.Join(out, "lilac.md"), []byte(b.String()), 0o644)
	if f, err := os.OpenFile(filepath.Join(out, "tables.md"), os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		f.WriteString("\n## Table 7 — SD14 lilac sky\n\n" + b.String())
		f.Close()
	}
	logf("lilac: %d SD14 sky photos", len(rows))
}
