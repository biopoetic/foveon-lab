package render

// Raw base: for camera families where it was measured to help, the preview
// starts from the raw data (decoded by x3f_extract) mapped onto SPP's own
// neutral rendering, instead of the camera's embedded JPEG, which carries
// the in-camera colour mode (Vivid, FC Blue…). The mapping is a 3×3 matrix
// in linear light plus a tone curve per channel, fitted on pairs of SPP
// neutral exports and raw decodes of the same photos (foveon-lab fit-raw).

import (
	_ "embed"
	"encoding/json"
	"math"
	"sync"
)

// RawCorrection maps an x3f_extract sRGB decode to SPP's neutral look.
type RawCorrection struct {
	Family string `json:"family"` // "SD1" (Merrill) or "SD15"
	// WB restricts the entry to one in-camera white balance ("Auto", ...).
	// The base is white-balance dependent: fitted on Auto photos it made the
	// Overcast SD15 set 10.69 -> 51.26 dE (2026-10-22), so entries can be
	// per balance, with the WB-less one as the fallback.
	WB string `json:"wb,omitempty"`
	// UseRaw: the held-out test showed the raw base beats the camera JPEG.
	UseRaw bool       `json:"useRaw"`
	Matrix [9]float64 `json:"matrix"` // linear RGB, row-major
	// Curves[c][b]: output (sRGB 0..1) for input bin b of 64; -1 = identity.
	Curves [3][64]float64 `json:"curves"`
	// Held-out mean error (8-bit) vs SPP, raw base and camera JPEG.
	HeldOutRaw  float64 `json:"heldOutRaw"`
	HeldOutJPEG float64 `json:"heldOutJPEG"`
	Photos      int     `json:"photos"`
	// Taste, when set, replaces the matrix and curves: the camera's own
	// colour (already colorimetric) with only SPP's tone curve on luminance
	// (Tone, sRGB-encoded, one value per equal bin) and a saturation (Sat).
	// It has few parameters, so it carries over between bodies: TasteFrom
	// names the group it was learnt on (e.g. the Quattro uses the SD1's).
	Tone      []float64 `json:"tone,omitempty"`
	Sat       float64   `json:"sat,omitempty"`
	TasteFrom string    `json:"tasteFrom,omitempty"`
	// HueGain and HueRot (12 bins of CIELAB hue, 30° each, centred at
	// 15°+30°·k, interpolated) correct what the matrix and curves leave:
	// a chroma gain and a hue rotation (degrees), faded in over chroma 0-6
	// so near-neutrals stay put. See hueSat. fit-raw does not fit them: carry
	// them over by hand when copying a refitted rawbase.json.
	HueGain []float64 `json:"hueGain,omitempty"`
	HueRot  []float64 `json:"hueRot,omitempty"`
	// hueANeg: every hue HueGain/HueRot change lies within 90-270° (a* < 0),
	// so hueSat may skip pixels with a* >= 0 before converting them.
	hueANeg bool
}

//go:embed rawbase.json
var rawBaseJSON []byte

var rawBases map[string]*RawCorrection

func init() {
	var list []RawCorrection
	if json.Unmarshal(rawBaseJSON, &list) != nil {
		return
	}
	rawBases = map[string]*RawCorrection{}
	for i := range list {
		list[i].MakeMonotone()
		list[i].hueANeg = list[i].hueChangesOnlyANeg()
		key := list[i].Family
		if list[i].WB != "" {
			key += "|" + list[i].WB
		}
		rawBases[key] = &list[i]
	}
}

// MakeMonotone makes each channel curve non-decreasing, working down from
// the top: a brighter input never comes out darker. The fitted curves'
// lowest bin can be polluted by matrix outputs clipped at 0 (a saturated
// colour whose channel went negative), which SPP shows bright: the SD1
// base's green came out 0.85 there instead of ~0.014, turning near-black
// pixels bright green (a night shot, v0.4.2).
func (c *RawCorrection) MakeMonotone() {
	for k := 0; k < 3; k++ {
		next := -1.0
		for b := 63; b >= 0; b-- {
			v := c.Curves[k][b]
			if v < 0 {
				continue
			}
			if next >= 0 && v > next {
				c.Curves[k][b] = next
			} else {
				next = v
			}
		}
	}
}

// RawBaseFor is the correction for a camera family, or nil when the raw
// base is not (measured to be) better than the camera JPEG there.
// rawBase looks the family up, preferring an entry fitted for this white
// balance over the family's WB-less one.
func rawBase(family, wb string) *RawCorrection {
	if wb != "" {
		// A per-balance entry only counts when it won its held-out test
		// (UseRaw): a small fit can be badly overfit - a 4-photo SD15|Auto
		// entry cost the wider set 12-54 dE on 13 photos (2026-10-22) - and
		// FitRawBase had already rejected it. The family's WB-less base keeps
		// its old behaviour.
		if c := rawBases[family+"|"+wb]; c != nil && c.UseRaw {
			return c
		}
	}
	return rawBases[family]
}

func RawBaseFor(family, wb string) *RawCorrection {
	c := rawBase(family, wb)
	if c == nil || !c.UseRaw {
		return nil
	}
	return c
}

// RawBaseSlideScale reports whether family's RawBase carries a large chroma
// correction at mid-grey (|a*| > 10 in CIELAB: SD15 is +30.5 and DP is +16.3,
// while Merrill/Quattro/SD14/SD9/SD10 are all <= 3.3). On those bodies the raw
// layers before RawBase carry an equal and opposite green cast, so a colour
// slide exposed from rawlayers:film turns warm indoor scenes olive and cream
// walls green. Returning 0.18 / Y(RawBase(sensorGrey)) lets the slide run from
// the RawBase-corrected linear sRGB base at the same mid-grey exposure.
func RawBaseSlideScale(family, wb string) (float64, bool) {
	rb := RawBaseFor(family, wb)
	if rb == nil {
		return 0, false
	}
	r, g, b := rb.Pixel(float32(sensorGrey), float32(sensorGrey), float32(sensorGrey))
	rf, gf, bf := float64(r), float64(g), float64(b)
	x := (rgbToXYZ[0]*rf + rgbToXYZ[1]*gf + rgbToXYZ[2]*bf) / whiteXYZ[0]
	y := (rgbToXYZ[3]*rf + rgbToXYZ[4]*gf + rgbToXYZ[5]*bf) / whiteXYZ[1]
	f := func(t float64) float64 {
		if t > 0.008856 {
			return math.Cbrt(t)
		}
		return 7.787*t + 16.0/116.0
	}
	a := 500 * (f(x) - f(y))
	if math.Abs(a) <= 10 {
		return 0, false
	}
	if y <= 1e-6 {
		return 0, false
	}
	return sensorGrey / y, true
}

// linearA is the scale that takes the matrix output of a neutral mid-grey to
// sensorGrey. The sRGB-fitted film prints a mid-grey as mid-grey for an input of
// sensorGrey, not 0.18 (measured on all 29 slides: the same Y as the Merrill
// path at its own mid-grey; 0.18 prints it 0.8 stop too bright). The neutral
// decode of an SD15 or DP is not equal-channel (the decode carries a green
// cast the matrix removes), so the neutral mid-grey is found by searching the
// decode ratios that make the base's own output neutral at sensorGrey.
func (c *RawCorrection) linearA() float64 {
	if v, ok := linearACache.Load(c); ok {
		return v.(float64)
	}
	x := sensorGrey
	best := [2]float64{1, 1}
	bestE := math.MaxFloat64
	for ar := 0.3; ar <= 3.0; ar += 0.01 {
		for ab := 0.3; ab <= 3.0; ab += 0.01 {
			r, g, b := c.Pixel(float32(x*ar), float32(x), float32(x*ab))
			if e := math.Abs(float64(r-g)) + math.Abs(float64(b-g)); e < bestE {
				bestE, best = e, [2]float64{ar, ab}
			}
		}
	}
	m := c.Matrix
	fr, fg, fb := x*best[0], x, x*best[1]
	vr := m[0]*fr + m[1]*fg + m[2]*fb
	vg := m[3]*fr + m[4]*fg + m[5]*fb
	vb := m[6]*fr + m[7]*fg + m[8]*fb
	y := 0.2126*vr + 0.7152*vg + 0.0722*vb
	a := 1.0
	if y > 1e-6 {
		a = sensorGrey / y
	}
	linearACache.Store(c, a)
	return a
}

// linearACache holds linearA per correction (a RawCorrection is copied by
// value elsewhere, so it cannot carry a sync.Once).
var linearACache sync.Map

// ApplyLinear maps l (an x3f_extract decode, linear) to scene-linear sRGB: the
// base's colour matrix only, with none of SPP's tone curves, and scaled so a
// neutral mid-grey is sensorGrey. A colour film brings its own tone; exposing it
// from Apply's already tone-mapped, clipped output both lifted the mid-tones
// by a stop and threw away everything above scene 0.4 (SD15, 2026-12-31).
func (c *RawCorrection) ApplyLinear(l *Linear) {
	a := c.linearA()
	m := c.Matrix
	parallelRows(l.H, func(y0, y1 int) {
		for i := y0 * l.W; i < y1*l.W; i++ {
			j := i * 3
			// The decode runs past 1 where the sensor is above output white; the
			// layers a colour film is otherwise exposed from are clipped to white
			// there, and so are these. A clipped channel has lost its ratio to
			// the others, so the matrix would turn a blown white magenta: those
			// pixels go to neutral.
			rr, rg, rb := float64(l.Pix[j]), float64(l.Pix[j+1]), float64(l.Pix[j+2])
			fr, fg, fb := math.Min(1, rr), math.Min(1, rg), math.Min(1, rb)
			o0 := math.Max(0, (m[0]*fr+m[1]*fg+m[2]*fb)*a)
			o1 := math.Max(0, (m[3]*fr+m[4]*fg+m[5]*fb)*a)
			o2 := math.Max(0, (m[6]*fr+m[7]*fg+m[8]*fb)*a)
			if t := math.Min(1, (math.Max(rr, math.Max(rg, rb))-blownFrom)/(blownFull-blownFrom)); t > 0 {
				top := math.Max(o0, math.Max(o1, o2))
				o0, o1, o2 = o0+t*(top-o0), o1+t*(top-o1), o2+t*(top-o2)
			}
			l.Pix[j], l.Pix[j+1], l.Pix[j+2] = float32(o0), float32(o1), float32(o2)
		}
	})
}

// blownFrom..blownFull: the decode value over which ApplyLinear fades a
// clipped pixel to neutral.
const (
	blownFrom = 0.95
	blownFull = 1.15
)

// LinearFilmScale is what takes ApplyLinear's output (neutral mid-grey at
// sensorGrey) to the mid-grey film's sRGB-fitted model expects: a slide prints
// sensorGrey as mid-grey, a colour negative's print 0.18 (both measured
// against the Merrill path, the same on every film of a kind).
func LinearFilmScale(film string) float64 {
	if IsColorNegative(film) {
		return 0.18 / sensorGrey
	}
	return 1
}

// RawBaseFitted is the family's fitted correction even where it did not
// beat the camera JPEG at base ISO (nil if none was fitted).
func RawBaseFitted(family, wb string) *RawCorrection {
	c := rawBase(family, wb)
	if c == nil || (c.Photos < 3 && c.TasteFrom == "") {
		return nil
	}
	return c
}

// curve maps brightness e (sRGB 0..1) through channel k's measured curve,
// interpolating between bin centres (bins without data are identity).
func (c *RawCorrection) curve(k int, e float64) float64 {
	at := func(b int) float64 {
		if v := c.Curves[k][b]; v >= 0 {
			return v
		}
		return (float64(b) + 0.5) / 64
	}
	f := e*64 - 0.5
	if f <= 0 {
		return at(0) * e * 128 // linear down to black at 0 (bin 0's centre is 1/128)
	}
	if f >= 63 {
		return min(1, at(63)+(e-63.5/64))
	}
	b := int(f)
	t := f - float64(b)
	return at(b)*(1-t) + at(b+1)*t
}

// tone maps linear luminance y through the taste curve.
func (c *RawCorrection) tone(y float64) float64 {
	n := len(c.Tone)
	e := float64(enc(float32(max(0, min(1, y)))))
	f := e*float64(n) - 0.5
	var v float64
	switch {
	case f <= 0:
		v = c.Tone[0] * e * 2 * float64(n)
	case f >= float64(n-1):
		v = c.Tone[n-1]
	default:
		b := int(f)
		t := f - float64(b)
		v = c.Tone[b]*(1-t) + c.Tone[b+1]*t
	}
	return float64(dec(float32(max(0, min(1, v)))))
}

// tastePixel: scale to the new luminance (hue kept), then chroma by Sat.
func (c *RawCorrection) tastePixel(r, g, b float32) (float32, float32, float32) {
	y := 0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b)
	if y <= 1e-6 {
		return 0, 0, 0
	}
	y2 := c.tone(y)
	k := y2 / y
	f := func(v float32) float32 { return float32(y2 + c.Sat*(float64(v)*k-y2)) }
	return f(r), f(g), f(b)
}

// Pixel maps one linear pixel.
func (c *RawCorrection) Pixel(r, g, b float32) (float32, float32, float32) {
	if len(c.Tone) > 0 {
		return c.tastePixel(r, g, b)
	}
	if len(c.HueGain) == hueBins && len(c.HueRot) == hueBins {
		return c.hueSat(c.matrixCurves(r, g, b))
	}
	return c.matrixCurves(r, g, b)
}

// matrixCurves is the matrix and per-channel curves.
func (c *RawCorrection) matrixCurves(r, g, b float32) (float32, float32, float32) {
	m := c.Matrix
	fr, fg, fb := float64(r), float64(g), float64(b)
	v := [3]float64{m[0]*fr + m[1]*fg + m[2]*fb, m[3]*fr + m[4]*fg + m[5]*fb, m[6]*fr + m[7]*fg + m[8]*fb}
	var o [3]float32
	for k := 0; k < 3; k++ {
		// The fitted curve is defined on 0..1, but the native raw path's
		// white-balanced value goes past 1 wherever the sensor is above
		// output white. SPP keeps rising there (measured against its neutral
		// exports in task 20: a smooth climb to white over roughly 1.4-2.2
		// depending on the frame); the old clamp to 1 flattened all of that
		// to the curve's top, 0.93 linear, which is why our whites stopped
		// at 0.93 and the top of the range lost its local contrast. Extend
		// the curve linearly to white at rawBaseWhite and hold it there.
		u := v[k]
		if u > 1 {
			u = 1
		}
		o[k] = dec(float32(c.curve(k, float64(enc(float32(max(0, u)))))))
		if v[k] > 1 {
			t := (v[k] - 1) / (rawBaseWhite - 1)
			if t >= 1 {
				o[k] = 1
			} else {
				o[k] = o[k] + (1-o[k])*float32(t)
			}
		}
	}
	return o[0], o[1], o[2]
}

// Apply maps l (an x3f_extract decode, linear) in place.
func (c *RawCorrection) Apply(l *Linear) {
	parallelRows(l.H, func(y0, y1 int) {
		for i := y0 * l.W; i < y1*l.W; i++ {
			j := i * 3
			l.Pix[j], l.Pix[j+1], l.Pix[j+2] = c.Pixel(l.Pix[j], l.Pix[j+1], l.Pix[j+2])
		}
	})
}

// rawBaseWhite is the white-balanced value at which the raw base reaches
// white, past the fitted curve's 0..1 domain. The curve's output at 1 is
// ~0.93 linear; SPP's neutral exports keep rising from there and are white
// by about 1.5-2 (task 20). 1.8 was the best of 1.4/1.5/1.6/1.8 on the
// 57-photo SD14+DPM subset of spp-check; every one of those was better than
// the old clamp (7.502 at 1.8 against 7.579).
const rawBaseWhite = 1.8

const hueBins = 12

// sRGB (linear) <-> XYZ, D65.
var (
	rgbToXYZ = [9]float64{0.4124, 0.3576, 0.1805, 0.2126, 0.7152, 0.0722, 0.0193, 0.1192, 0.9505}
	xyzToRGB = func() [9]float64 { m, _ := invert3(rgbToXYZ); return m }()
	whiteXYZ = [3]float64{0.9505, 1.0, 1.089}
)

// hueSat applies HueGain/HueRot to a linear sRGB pixel in CIELAB.
//
// The SD1 base's greens were weak (12 SD1/SD15 photos: green chroma 0.72x
// SPP's on average, 0.67-0.72 on foliage, hue 4-8° towards cyan); a 3×3
// matrix with per-channel curves cannot add chroma to one hue only.
// Fitted on 16 SD1 photos against SPP's neutral exports (area colour,
// blurred, so detail does not count), leave-one-out: chroma ×1.40/×1.27
// and -2°/-7° for hues 120-180°, area colour error 2.38 -> 2.25, foliage
// 0097 2.08 -> 1.46, 0075 1.33 -> 1.03, 0031 3.33 -> 2.68, the worst
// photo +0.06. Correcting every hue, or hue × lightness, did not carry
// over to unseen photos (2.33, 2.37).
func (c *RawCorrection) hueSat(r, g, b float32) (float32, float32, float32) {
	lr, lg, lb := float64(r), float64(g), float64(b)
	m := &rgbToXYZ
	// When only hues with a* < 0 change (hueANeg), a pixel with a* >= 0,
	// i.e. X/Xn >= Y/Yn, returns before the cube roots.
	if c.hueANeg && (m[0]*lr+m[1]*lg+m[2]*lb)/whiteXYZ[0] >= (m[3]*lr+m[4]*lg+m[5]*lb)/whiteXYZ[1] {
		return r, g, b
	}
	var f [3]float64
	for i := 0; i < 3; i++ {
		v := (m[i*3]*lr + m[i*3+1]*lg + m[i*3+2]*lb) / whiteXYZ[i]
		if v > 216.0/24389 {
			f[i] = math.Cbrt(v)
		} else {
			f[i] = (24389.0/27*v + 16) / 116
		}
	}
	L, A, B := 116*f[1]-16, 500*(f[0]-f[1]), 200*(f[1]-f[2])
	ch := math.Hypot(A, B)
	if ch < 1e-6 {
		return r, g, b
	}
	h := math.Atan2(B, A)
	deg := math.Mod(h*180/math.Pi+360, 360)
	pos := deg/(360.0/hueBins) - 0.5
	i0 := int(math.Floor(pos))
	t := pos - float64(i0)
	i0 = ((i0 % hueBins) + hueBins) % hueBins
	i1 := (i0 + 1) % hueBins
	gain := c.HueGain[i0]*(1-t) + c.HueGain[i1]*t
	rot := c.HueRot[i0]*(1-t) + c.HueRot[i1]*t
	if gain == 1 && rot == 0 {
		return r, g, b
	}
	w := math.Min(1, ch/6)
	gain = 1 + (gain-1)*w
	rot = rot * w * math.Pi / 180
	ch *= gain
	h += rot
	A, B = ch*math.Cos(h), ch*math.Sin(h)
	fy := (L + 16) / 116
	fv := [3]float64{fy + A/500, fy, fy - B/200}
	var xyz [3]float64
	for i, v := range fv {
		if v*v*v > 216.0/24389 {
			xyz[i] = v * v * v
		} else {
			xyz[i] = (116*v - 16) / (24389.0 / 27)
		}
		xyz[i] *= whiteXYZ[i]
	}
	n := &xyzToRGB
	return float32(n[0]*xyz[0] + n[1]*xyz[1] + n[2]*xyz[2]),
		float32(n[3]*xyz[0] + n[4]*xyz[1] + n[5]*xyz[2]),
		float32(n[6]*xyz[0] + n[7]*xyz[1] + n[8]*xyz[2])
}

// hueChangesOnlyANeg reports whether every hue that HueGain/HueRot change
// (a bin that is not identity, interpolated out to its neighbours' centres)
// lies strictly within 90-270°, where a* < 0.
func (c *RawCorrection) hueChangesOnlyANeg() bool {
	if len(c.HueGain) != hueBins || len(c.HueRot) != hueBins {
		return false
	}
	w := 360.0 / hueBins
	for k := 0; k < hueBins; k++ {
		if c.HueGain[k] == 1 && c.HueRot[k] == 0 {
			continue
		}
		lo, hi := w*(float64(k)-0.5), w*(float64(k)+1.5) // neighbours' centres
		if lo <= 90 || hi >= 270 {
			return false
		}
	}
	return true
}

// SetHue sets HueGain/HueRot (nil clears them), keeping hueSat's shortcut
// consistent.
func (c *RawCorrection) SetHue(gain, rot []float64) {
	c.HueGain, c.HueRot = gain, rot
	c.hueANeg = c.hueChangesOnlyANeg()
}

// ShippedRawBaseJSON is the raw-base file built into the app
// (render/rawbase.json), for fit-raw to merge a refit into.
func ShippedRawBaseJSON() []byte { return rawBaseJSON }
