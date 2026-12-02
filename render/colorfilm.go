package render

// Colour slide film, from its maker's data (colorfilms.json), through the
// physics of a reversal film:
//
//  1. The scene exposes the film's three layers. A 3×3 matrix takes the
//     sensor's white-balanced layers to the film's layer exposures, fitted
//     (least squares, 400 reflectance spectra in 5500 K daylight) from the
//     film's spectral sensitivities and the sensor generation's own silicon
//     model (spectralfilter.go) — the filter pad's machinery.
//  2. Mid-grey gets 10/ISO lux·s (the B&W films' convention; on the slide
//     curves' absolute axis it lands at a density of about 1). The sensor's
//     mid-grey is 10/78 of its saturation: a digital ISO is rated by
//     saturation (ISO 12232, H_sat = 78/S) where a meter puts mid-grey at
//     10/S — so a layer value of 0.128 (1 = saturation) is the film's
//     mid-grey exposure.
//  3. Each layer's characteristic curve (Status A density, daylight)
//     gives its density.
//  4. Each channel's density is read at one wavelength (narrow-band, as
//     Status A's filters), fitted to the film's grey balance (a neutral
//     exposure makes a neutral slide); that gives the dye amounts; the slide
//     passes 10^-(Σ amount·ε(λ)) of a 5500 K light, seen by the CIE 1931
//     observer (Wyman's fit), the eye adapted to the clearest part of the
//     slide (D-min = white, as on a light box).
//
// Step 4 is baked into a 3-D table over the three densities (log output,
// interpolated trilinearly).
//
// 5. A slide is viewed on a light box, and the eye adapts to its overall
//    density: the film's absolute densities are not what is seen. The render
//    is scaled so the scene's mid-grey (the model's 0.128 layer value) prints
//    as 18%, the same convention the printed negatives already use. Without
//    it every slide came out about a stop dark.

import (
	_ "embed"
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
)

//go:embed colorfilms.json
var colorFilmsJSON []byte

type colorFilmData struct {
	Film string                  `json:"film"`
	ISO  float64                 `json:"iso"`
	Src  string                  `json:"src"`
	URL  string                  `json:"url"`
	Char map[string][][2]float64 `json:"char"` // R, G, B: log H -> Status A density
	Sens map[string][][2]float64 `json:"sens"` // R, G, B: nm -> log relative sensitivity
	Dye  map[string][][2]float64 `json:"dye"`  // C, M, Y: nm -> normalised spectral density
	// Shift is a per-layer log-exposure registration (decades, R G B),
	// subtracted from log H when a layer's curve is read. A sheet may draw
	// the three characteristic curves at the layer's own effective exposure
	// rather than at one common log H; the registration puts them back on a
	// common exposure axis so that a neutral exposure is neutral. Zero (the
	// field absent) leaves the digitised axis untouched.
	Shift []float64 `json:"shift,omitempty"`
	// ReadStatusA marks a slide whose Status A densities are read through
	// the standard's full spectral products (statusa.go) rather than at one
	// fitted wavelength per channel. Only a film whose mid-grey registration
	// is inside the digitisation tolerance and whose measured grey balance
	// does not get worse than the fitted read carries it (task 73); every
	// other slide keeps the fitted read byte for byte.
	ReadStatusA bool `json:"read_statusa,omitempty"`
	// IRApprox marks Kodak Ektachrome Infrared (EIR), whose cyan-forming
	// layer is infrared-sensitive: no X3F carries an infrared channel, so
	// the IR layer's exposure is estimated from a scale-invariant vegetation
	// index and the pixel's visible luminance (irEstimate) rather than
	// measured. This is an approximation and the UI says so.
	IRApprox bool `json:"ir_approx,omitempty"`
	// OwnBalance marks a film whose sheet is not neutral at the ISO
	// mid-grey: a published push family, say. The strict
	// absolute-neutrality check does not apply; the wedge drift is reported
	// by the tests and the report. No film in the library sets it now that
	// P1600 has no model (REPORT-70).
	OwnBalance bool `json:"own_balance,omitempty"`
}

var colorFilmData_ = sync.OnceValue(func() map[string]*colorFilmData {
	var d struct {
		Films []*colorFilmData `json:"films"`
	}
	if err := json.Unmarshal(colorFilmsJSON, &d); err != nil {
		panic("colorfilms.json: " + err.Error())
	}
	m := map[string]*colorFilmData{}
	for _, f := range d.Films {
		for _, c := range []map[string][][2]float64{f.Char, f.Sens, f.Dye} {
			for _, pts := range c {
				sort.Slice(pts, func(i, j int) bool { return pts[i][0] < pts[j][0] })
			}
		}
		m[f.Film] = f
	}
	return m
})

// IsColorFilm reports whether the library film named key has the colour
// model (its data sheet's curves).
func IsColorFilm(key string) bool {
	_, ok := colorFilmData_()[key]
	return ok || IsColorNegative(key)
}

// pinterp interpolates sorted points linearly, flat past the ends.
func pinterp(pts [][2]float64, x float64) float64 {
	n := len(pts)
	if x <= pts[0][0] {
		return pts[0][1]
	}
	if x >= pts[n-1][0] {
		return pts[n-1][1]
	}
	i := sort.Search(n, func(i int) bool { return pts[i][0] >= x })
	t := (x - pts[i-1][0]) / (pts[i][0] - pts[i-1][0])
	return pts[i-1][1] + t*(pts[i][1]-pts[i-1][1])
}

// sensAt is a layer's linear relative sensitivity at λ: the drawn curve,
// and past its ends (drawn down to ~-0.7) falling a decade per 15 nm.
func sensAt(pts [][2]float64, l float64) float64 {
	n := len(pts)
	switch {
	case l < pts[0][0]:
		return math.Pow(10, pts[0][1]-(pts[0][0]-l)/15)
	case l > pts[n-1][0]:
		return math.Pow(10, pts[n-1][1]-(l-pts[n-1][0])/15)
	}
	return math.Pow(10, pinterp(pts, l))
}

// cmf1931 is Wyman, Sloan & Shirley's multi-lobe fit of the CIE 1931 2°
// observer.
func cmf1931(l float64) [3]float64 {
	g := func(mu, s1, s2 float64) float64 {
		s := s1
		if l >= mu {
			s = s2
		}
		t := (l - mu) / s
		return math.Exp(-0.5 * t * t)
	}
	return [3]float64{
		1.056*g(599.8, 37.9, 31.0) + 0.362*g(442.0, 16.0, 26.7) - 0.065*g(501.1, 20.4, 26.2),
		0.821*g(568.8, 46.9, 40.5) + 0.286*g(530.9, 16.3, 31.1),
		1.217*g(437.0, 11.8, 36.0) + 0.681*g(459.0, 26.0, 13.8),
	}
}

var xyzToLinSRGB = [9]float64{3.2406, -1.5372, -0.4986, -0.9689, 1.8758, 0.0415, 0.0557, -0.2040, 1.0570}

// sensorGrey: mid-grey as a fraction of the sensor's saturation, 10/78
// (ISO 12232 saturation-based speed vs an exposure meter's 10/S). A
// colourimetric linear-sRGB source has 0.18 as its mid-grey instead.
const sensorGrey = 10.0 / 78

func sourceGrey(sensor string) float64 {
	if sensor == "sRGB" {
		return 0.18
	}
	return sensorGrey
}

const (
	cfLutN    = 33  // samples per density axis
	cfLutDMax = 4.0 // density range of the table
)

// fromExposure needs three log10 and three 10^-x per pixel; written through the
// base-2 routines (one multiply each) that is a fifth of a film tile's cost
// (395 -> 312 ns a pixel). The result moves by at most 8e-6 in linear light,
// which is a five-hundredth of an 8-bit level.
const (
	log2of10 = 3.3219280948873623478703194294894  // log2(10)
	ln10ln2  = 0.30102999566398119521373889472449 // log10(2) = 1/log2(10)
)

// colorFilm is one film prepared for one sensor generation.
type colorFilm struct {
	// rp: sensor layers -> film layer exposures (R, G, B), white = 1, a
	// root-polynomial (fitLayerMap): rows 0-8 times (r, g, b), rows 9-17
	// times (√rg, √gb, √rb).
	rp     [18]float32
	hWhite float64 // lux·s at the sensor's saturation (layer value 1)
	// irApprox: EIR's visible-light approximation. Its source is the film's
	// ordinary one (the camera's layers, or linear sRGB for a non-raw
	// source); apply estimates the IR layer with irEstimate instead of a
	// linear row, and the UI flags the film as approximate.
	irApprox bool
	curve    [3][][2]float64
	// shift: per-layer log-exposure registration (decades, R G B), see
	// colorFilmData.Shift. Zero for every film digitised on one common axis.
	shift [3]float64
	lut   []float32 // lutSize()^3 × 3: -log10 of linear sRGB, over (D_R, D_G, D_B)
	// lutN is the table's samples per density axis when it is not the
	// default cfLutN. A scan uses a finer table: its neutral scale is a
	// curve through the density cube, and at 33³ the trilinear
	// interpolation around that curve left a visible wedge cast at the toe.
	lutN int
	// readLam: a negative's fitted reading wavelengths (R, G, B). For a slide
	// it is the nominal Status A peak wavelengths (R/G/B 620/530/440 nm),
	// reported for orientation only: a slide read through the full Status A
	// responses has no fitted read (task 72). greyRMS is the remaining
	// neutral error (natural log of R/G and B/G), the same units before and
	// after task 72.
	readLam [3]float64
	greyRMS float64
	// integrated: the dyes are read through the published Status A spectral
	// products (statusa.go), not at one wavelength per channel.
	integrated bool
	// eps2: the dyes' spectral densities on the Status A integration grid,
	// times log2(10), so T = exp2(-Σ c·eps2).
	eps2 [][3]float64
	// aInv: inverse of the dye densities at the nominal Status A peaks; it is
	// only the starting point of the integrated Newton solve.
	aInv [9]float64
	// invFails and invMaxRes: diagnostics of the integrated LUT solve — cells
	// that did not reach 1e-6 D, and the largest residual seen.
	invFails  int
	invMaxRes float64
	// gain: the viewing exposure of a slide, so the scene's mid-grey prints
	// mid-grey (the eye adapted to the light box). 1 for a negative, whose
	// print exposure is set by its own table.
	gain float64
	// black: the viewing black level of a slide (linear light, relative to
	// the display white): the light a light box's or scanner's black point
	// still passes at the film's D-max. 0 for a negative, whose black comes
	// from its own print/scan table.
	black float64
	// filtration: a printed negative's enlarger filtration (log10 gain per
	// paper layer, R G B).
	filtration [3]float64
	// ei: the exposure index a colour negative's curve family is rated at
	// (its ISO, or a published push family's EI).
	ei float64
	// printLUT: a printed negative's table for a filtration and DIR strength
	// (colorneg.go); nil for a slide.
	printLUT func(lg [3]float64, dir float64) []float32
}

var (
	colorFilmMu    sync.Mutex
	colorFilmCache = map[string]*colorFilm{}
	// scanCacheOrder bounds the per-frame scan tables build with levels: a
	// scan preset on the grid builds one table per photo (each frame has its
	// own black and white points), and 65³ tables must not pile up. The
	// oldest leveled scan table is dropped when the bound is passed; the
	// frames it evicts simply rebuild their table when shown again.
	scanCacheOrder []string
)

// scanCacheMax is the number of per-frame scan tables kept (about 3.3 MB
// each at 65³ float32).
const scanCacheMax = 12

// colorFilmFor is film key prepared for sensor, nil if either has no model.
func colorFilmFor(key, sensor string) *colorFilm { return colorFilmOn(key, "", sensor, ColorPrint{}) }

// colorFilmOn is film key (a slide, or a negative printed on paper or
// scanned; "" = the first colour paper, with the enlarger's colour head cp;
// PaperScan = a scan) prepared for sensor, nil if any has no model. A colour
// negative is at box speed.
func colorFilmOn(key, paper, sensor string, cp ColorPrint) *colorFilm {
	return colorFilmOnPush(key, paper, sensor, 0, cp)
}

// colorFilmOnPush is colorFilmOn with a colour negative rated push stops
// over its ISO: its published family at that EI (colorneg.go), or box speed
// when the sheet publishes none. Slides ignore push.
func colorFilmOnPush(key, paper, sensor string, push float64, cp ColorPrint) *colorFilm {
	if n := colorNegs().negs[key]; n != nil {
		scan := isScanPaper(paper)
		// A scan is chosen explicitly. An empty or unknown paper keeps the
		// old meaning: the first colour paper (so presets saved before the
		// paper menu, and before the scan existed, render as they did).
		if !scan && (paper == "" || colorNegs().papers[paper] == nil) {
			if o := colorNegs().order; len(o) > 0 {
				paper = o[0]
			}
		}
		var pp *colorPaperData
		if !scan {
			pp = colorNegs().papers[paper]
			if pp == nil {
				return nil
			}
		}
		colorFilmMu.Lock()
		k := key + "|" + paper + "|" + sensor + "|" + strconv.FormatFloat(push, 'g', -1, 64)
		if scan && cp != (ColorPrint{}) {
			// The scanner's exposure, DIR couplers and per-frame levels are
			// part of the scan's table.
			k += "|" + cp.key()
		}
		f, ok := colorFilmCache[k]
		colorFilmMu.Unlock()
		if !ok {
			// Building a negative fits its layer map (about half a second);
			// hold no lock across it, so the preset grid's distinct films
			// build on different cores instead of one after another. A
			// duplicate build for the same key is harmless.
			if scan {
				f = newColorScan(n, paper, sensor, push, cp.Exp, cp.DIR, cp.Scan)
			} else {
				f = newColorNeg(n, pp, sensor, push)
			}
			colorFilmMu.Lock()
			if old, ok := colorFilmCache[k]; ok {
				f = old
			} else {
				colorFilmCache[k] = f
				if scan && (cp.Scan != nil || cp.DIR != 0) {
					scanCacheOrder = append(scanCacheOrder, k)
					for len(scanCacheOrder) > scanCacheMax {
						old := scanCacheOrder[0]
						scanCacheOrder = scanCacheOrder[1:]
						if old != k {
							delete(colorFilmCache, old)
						}
					}
				}
			}
			colorFilmMu.Unlock()
		}
		// A scan has no enlarger filtration to apply.
		if f == nil || scan || cp == (ColorPrint{}) {
			return f
		}
		// The darkroom's filtration and DIR couplers: its own table (the last
		// one kept per film, paper and sensor, so a slider drag doesn't pile
		// them up).
		colorFilmMu.Lock()
		defer colorFilmMu.Unlock()
		kc := k + "|" + cp.key()
		if g, ok := colorFilmCache[kc]; ok {
			return g
		}
		for old := range colorFilmCache {
			if strings.HasPrefix(old, k+"|cp:") {
				delete(colorFilmCache, old)
			}
		}
		g := *f
		o := cp.offsets()
		for i := range g.filtration {
			g.filtration[i] += o[i]
		}
		g.lut = f.printLUT(g.filtration, cp.DIR)
		colorFilmCache[kc] = &g
		return &g
	}
	d := colorFilmData_()[key]
	if d == nil {
		return nil
	}
	colorFilmMu.Lock()
	f, ok := colorFilmCache[key+"|"+sensor]
	colorFilmMu.Unlock()
	if ok {
		return f
	}
	f = newColorFilm(d, sensor)
	colorFilmMu.Lock()
	if old, ok := colorFilmCache[key+"|"+sensor]; ok {
		f = old
	} else {
		colorFilmCache[key+"|"+sensor] = f
	}
	colorFilmMu.Unlock()
	return f
}

// newColorFilm dispatches a slide to the read its data supports: the
// integrated Status A read with a mid-grey registration (task 73) for the
// films marked ReadStatusA, and the fitted one-wavelength read (v0.4.108) for
// every other slide, including EIR. The fitted path is unchanged, so a film
// that is not marked renders byte for byte as before.
func newColorFilm(d *colorFilmData, sensor string) *colorFilm {
	if d.ReadStatusA && !d.IRApprox {
		return newColorFilmStatusA(d, sensor)
	}
	return newColorFilmLambda(d, sensor)
}

// newColorFilmStatusA builds a slide read through the published ISO 5-3
// Status A spectral products (statusa.go). The sheet's Status A densities are
// what a densitometer reports through S_k(λ):
//
//	D_k(c) = −log10( ∫ 10^(−Σ c_j·ε_j(λ))·S_k(λ) dλ / ∫ S_k(λ) dλ )
//
// and the dye amounts c are the inverse of that. The R and B curves carry the
// film's mid-grey registration (colorFilmData.Shift), solved from one exposure
// for each kept film; nothing else is fitted.
func newColorFilmStatusA(d *colorFilmData, sensor string) *colorFilm {
	S := layerSens(sensor)
	grey := sourceGrey(sensor)
	if S == nil {
		return nil
	}
	sp := spectral()
	names := [3]string{"R", "G", "B"}
	// 1. Sensor layers (or linear sRGB on a non-raw source) -> film
	// exposures (fitLayerMap).
	f := &colorFilm{hWhite: 10 / d.ISO / grey, irApprox: d.IRApprox}
	if d.IRApprox {
		// EIR's layers: R (cyan dye) is infrared-sensitive, G (magenta) is
		// red-sensitive, B (yellow) is green-sensitive. Fit the two visible
		// layers from the sheet's own sensitivities; the IR layer is left to
		// apply's irEstimate. The film is always shot through a Wratten 12
		// yellow filter, so the sheet's blue sensitivity of every layer is
		// cut before the fit.
		t12 := func(pts [][2]float64) [][2]float64 {
			out := make([][2]float64, len(pts))
			for i, p := range pts {
				t := 1 / (1 + math.Exp(-(p[0]-485)/10))
				if t < 1e-3 {
					t = 1e-3
				}
				out[i] = [2]float64{p[0], p[1] + math.Log10(t)}
			}
			return out
		}
		vis := map[string][][2]float64{
			"R": t12(d.Sens["G"]), // red-sensitive / magenta-forming
			"G": t12(d.Sens["B"]), // green-sensitive / yellow-forming
			"B": t12(d.Sens["B"]), // fitted and ignored
		}
		if !fitLayerMap(f, S, vis) {
			return nil
		}
		var red, green [6]float32
		copy(red[:3], f.rp[0:3])
		copy(red[3:], f.rp[9:12])
		copy(green[:3], f.rp[3:6])
		copy(green[3:], f.rp[12:15])
		for i := range f.rp {
			f.rp[i] = 0
		}
		// The IR layer (row 0) is not a linear combination of the visible
		// layers; apply computes it with irEstimate. The row stays zero so a
		// reader cannot mistake it for the model.
		copy(f.rp[3:6], red[:3])
		copy(f.rp[12:15], red[3:])
		copy(f.rp[6:9], green[:3])
		copy(f.rp[15:18], green[3:])
	} else if !fitLayerMap(f, S, d.Sens) {
		return nil
	}
	for k, n := range names {
		f.curve[k] = d.Char[n]
	}
	if len(d.Shift) == 3 {
		copy(f.shift[:], d.Shift)
	}
	// 4. Dyes. The sheet's Status A densities are what a densitometer
	// reports through its three published spectral products S_k(λ):
	//
	//	D_k(c) = −log10( ∫ 10^(−Σ c_j·ε_j(λ))·S_k(λ) dλ / ∫ S_k(λ) dλ )
	//
	// and the dye amounts c are the inverse of that. There is no reading
	// wavelength and nothing to fit: S_k is the standard's table
	// (statusa.json), and the film's own dyes and curves are the data. The
	// inverse is Newton from the nominal Status A peaks; it runs here, at
	// build time, never per pixel.
	dyes := [3]string{"C", "M", "Y"}
	eps := make([][3]float64, len(sp.lams))
	for i, l := range sp.lams {
		for j, n := range dyes {
			eps[i][j] = math.Max(0, pinterp(d.Dye[n], l))
		}
	}
	cmfE := make([][3]float64, len(sp.lams))
	for i, l := range sp.lams {
		c := cmf1931(l)
		for k := range c {
			cmfE[i][k] = c[k] * sp.illum[i]
		}
	}
	slide := func(c [3]float64) [3]float64 {
		var xyz [3]float64
		for i := range sp.lams {
			t := math.Pow(10, -(c[0]*eps[i][0] + c[1]*eps[i][1] + c[2]*eps[i][2]))
			for k := 0; k < 3; k++ {
				xyz[k] += cmfE[i][k] * t
			}
		}
		return [3]float64{
			xyzToLinSRGB[0]*xyz[0] + xyzToLinSRGB[1]*xyz[1] + xyzToLinSRGB[2]*xyz[2],
			xyzToLinSRGB[3]*xyz[0] + xyzToLinSRGB[4]*xyz[1] + xyzToLinSRGB[5]*xyz[2],
			xyzToLinSRGB[6]*xyz[0] + xyzToLinSRGB[7]*xyz[1] + xyzToLinSRGB[8]*xyz[2],
		}
	}
	// The Status A grid is shared; sample the dyes on it.
	lamsA := statusAGrid().lams
	f.integrated = true
	f.eps2 = make([][3]float64, len(lamsA))
	for i, l := range lamsA {
		for j, n := range dyes {
			f.eps2[i][j] = math.Max(0, pinterp(d.Dye[n], l)) * log2of10
		}
	}
	// The Newton start is the old narrow-band solution at the status peaks
	// (620/530/440 nm). Those are fixed by the standard, not fitted, and are
	// used for nothing else.
	f.readLam = [3]float64{620, 530, 440}
	var A [9]float64 // A[k][j]: dye j's density at channel k's peak
	for k := 0; k < 3; k++ {
		for j, n := range dyes {
			A[k*3+j] = pinterp(d.Dye[n], f.readLam[k])
		}
	}
	ok := false
	f.aInv, ok = invert3x3(A)
	if !ok {
		f.aInv = [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	}
	var dmin [3]float64
	for k := range dmin {
		dmin[k] = f.curve[k][0][1]
		for _, p := range f.curve[k] {
			dmin[k] = math.Min(dmin[k], p[1])
		}
	}
	// Grey balance: neutral exposures from 1/16 to 2× mid-grey's, read
	// through the integrated Status A. Nothing is fitted; this is the error
	// that remains.
	var e float64
	w := slide(f.amountsStatusA(dmin))
	for s := -4.0; s <= 1.01; s += 0.5 {
		lg := math.Log10(grey*f.hWhite) + s*math.Log10(2)
		D := [3]float64{f.density(0, lg), f.density(1, lg), f.density(2, lg)}
		v := slide(f.amountsStatusA(D))
		if v[0] <= 0 || v[1] <= 0 || v[2] <= 0 {
			e = math.Inf(1)
			break
		}
		rg := math.Log(v[0]/w[0]) - math.Log(v[1]/w[1])
		bg := math.Log(v[2]/w[2]) - math.Log(v[1]/w[1])
		e += rg*rg + bg*bg
	}
	f.greyRMS = math.Sqrt(math.Min(e, 1e12) / 11)
	rgbOf := func(D [3]float64) [3]float64 { return slide(f.amountsStatusA(D)) }
	// The eye adapts to the slide's clearest part: D-min is white.
	white := rgbOf(dmin)
	f.lut = make([]float32, cfLutN*cfLutN*cfLutN*3)
	step := cfLutDMax / (cfLutN - 1)
	var statMu sync.Mutex
	parallelRows(cfLutN, func(a0, a1 int) {
		fails, maxRes := 0, 0.0
		for a := a0; a < a1; a++ {
			for b := 0; b < cfLutN; b++ {
				for c := 0; c < cfLutN; c++ {
					D := [3]float64{float64(a) * step, float64(b) * step, float64(c) * step}
					amt, _, res := f.invertStatusA(D)
					if res > 1e-6 {
						fails++
						if res > maxRes {
							maxRes = res
						}
					}
					rgb := slide(amt)
					i := ((a*cfLutN+b)*cfLutN + c) * 3
					for k := 0; k < 3; k++ {
						f.lut[i+k] = float32(-math.Log10(math.Max(1e-7, rgb[k]/white[k])))
					}
				}
			}
		}
		statMu.Lock()
		f.invFails += fails
		if maxRes > f.invMaxRes {
			f.invMaxRes = maxRes
		}
		statMu.Unlock()
	})
	// Viewing exposure: a slide's absolute densities land dark on screen (a
	// mid-grey comes out near 0.09, not 0.18), because the eye adapts to the
	// light box. Normalise so the scene's mid-grey prints mid-grey.
	f.gain = 1
	mg := midGreyLayer
	if r, g, b := f.fromExposure([3]float64{mg, mg, mg}); true {
		if y := 0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b); y > 1e-6 {
			f.gain = 0.18 / y
		}
	}
	// The viewing black point: a light box or a scanner never reaches zero
	// light. A slide's D-max is about 3.5, whose transmission is ~0.03% of
	// the clear film's; mapped straight to a display that is black, and the
	// darkest tones lose their gradation and their colour (task 67). The
	// scanner's black point keeps a little light there, the same fixed
	// headroom the black-and-white scan uses (bwScanBlack): half a percent
	// of the light box's white, one constant for every slide.
	f.black = slideBlack
	return f
}

func newColorFilmLambda(d *colorFilmData, sensor string) *colorFilm {
	S := layerSens(sensor)
	grey := sourceGrey(sensor)
	if S == nil {
		return nil
	}
	sp := spectral()
	names := [3]string{"R", "G", "B"}
	// 1. Sensor layers (or linear sRGB on a non-raw source) -> film
	// exposures (fitLayerMap).
	f := &colorFilm{hWhite: 10 / d.ISO / grey, irApprox: d.IRApprox}
	if d.IRApprox {
		// EIR's layers: R (cyan dye) is infrared-sensitive, G (magenta) is
		// red-sensitive, B (yellow) is green-sensitive. Fit the two visible
		// layers from the sheet's own sensitivities; the IR layer is left to
		// apply's irEstimate. The film is always shot through a Wratten 12
		// yellow filter, so the sheet's blue sensitivity of every layer is
		// cut before the fit.
		t12 := func(pts [][2]float64) [][2]float64 {
			out := make([][2]float64, len(pts))
			for i, p := range pts {
				t := 1 / (1 + math.Exp(-(p[0]-485)/10))
				if t < 1e-3 {
					t = 1e-3
				}
				out[i] = [2]float64{p[0], p[1] + math.Log10(t)}
			}
			return out
		}
		vis := map[string][][2]float64{
			"R": t12(d.Sens["G"]), // red-sensitive / magenta-forming
			"G": t12(d.Sens["B"]), // green-sensitive / yellow-forming
			"B": t12(d.Sens["B"]), // fitted and ignored
		}
		if !fitLayerMap(f, S, vis) {
			return nil
		}
		var red, green [6]float32
		copy(red[:3], f.rp[0:3])
		copy(red[3:], f.rp[9:12])
		copy(green[:3], f.rp[3:6])
		copy(green[3:], f.rp[12:15])
		for i := range f.rp {
			f.rp[i] = 0
		}
		// The IR layer (row 0) is not a linear combination of the visible
		// layers; apply computes it with irEstimate. The row stays zero so a
		// reader cannot mistake it for the model.
		copy(f.rp[3:6], red[:3])
		copy(f.rp[12:15], red[3:])
		copy(f.rp[6:9], green[:3])
		copy(f.rp[15:18], green[3:])
	} else if !fitLayerMap(f, S, d.Sens) {
		return nil
	}
	for k, n := range names {
		f.curve[k] = d.Char[n]
	}
	if len(d.Shift) == 3 {
		copy(f.shift[:], d.Shift)
	}
	// 4. Dyes. Channel k (R, G, B) reads the dyes' density at one
	// wavelength λ_k (a narrow-band reading, as Status A's filters): D =
	// A(λ)·c, so the dye amounts are c = A⁻¹·D. The λ_k are fitted to the
	// film's grey balance — a neutral daylight exposure, which the curves
	// are, makes a visually neutral slide — over the whole scale.
	dyes := [3]string{"C", "M", "Y"}
	eps := make([][3]float64, len(sp.lams))
	for i, l := range sp.lams {
		for j, n := range dyes {
			eps[i][j] = math.Max(0, pinterp(d.Dye[n], l))
		}
	}
	cmfE := make([][3]float64, len(sp.lams))
	for i, l := range sp.lams {
		c := cmf1931(l)
		for k := range c {
			cmfE[i][k] = c[k] * sp.illum[i]
		}
	}
	slide := func(c [3]float64) [3]float64 {
		var xyz [3]float64
		for i := range sp.lams {
			t := math.Pow(10, -(c[0]*eps[i][0] + c[1]*eps[i][1] + c[2]*eps[i][2]))
			for k := 0; k < 3; k++ {
				xyz[k] += cmfE[i][k] * t
			}
		}
		return [3]float64{
			xyzToLinSRGB[0]*xyz[0] + xyzToLinSRGB[1]*xyz[1] + xyzToLinSRGB[2]*xyz[2],
			xyzToLinSRGB[3]*xyz[0] + xyzToLinSRGB[4]*xyz[1] + xyzToLinSRGB[5]*xyz[2],
			xyzToLinSRGB[6]*xyz[0] + xyzToLinSRGB[7]*xyz[1] + xyzToLinSRGB[8]*xyz[2],
		}
	}
	readAt := func(lam [3]float64) ([9]float64, bool) {
		var A [9]float64 // A[k][j]: dye j's density at channel k's wavelength
		for k := 0; k < 3; k++ {
			for j, n := range dyes {
				A[k*3+j] = pinterp(d.Dye[n], lam[k])
			}
		}
		return invert3x3(A)
	}
	amountsWith := func(Ainv [9]float64, D [3]float64) [3]float64 {
		var c [3]float64
		for j := 0; j < 3; j++ {
			for k := 0; k < 3; k++ {
				c[j] += Ainv[j*3+k] * D[k]
			}
			c[j] = math.Max(0, c[j])
		}
		return c
	}
	var dmin [3]float64
	for k := range dmin {
		dmin[k] = f.curve[k][0][1]
		for _, p := range f.curve[k] {
			dmin[k] = math.Min(dmin[k], p[1])
		}
	}
	// Grey balance: neutral exposures from 1/16 to 2× mid-grey's.
	greyErr := func(lam [3]float64) float64 {
		Ainv, ok := readAt(lam)
		if !ok {
			return math.Inf(1)
		}
		w := slide(amountsWith(Ainv, dmin))
		var e float64
		for s := -4.0; s <= 1.01; s += 0.5 {
			lg := math.Log10(grey*f.hWhite) + s*math.Log10(2)
			D := [3]float64{f.density(0, lg), f.density(1, lg), f.density(2, lg)}
			v := slide(amountsWith(Ainv, D))
			if v[0] <= 0 || v[1] <= 0 || v[2] <= 0 {
				return math.Inf(1)
			}
			rg := math.Log(v[0]/w[0]) - math.Log(v[1]/w[1])
			bg := math.Log(v[2]/w[2]) - math.Log(v[1]/w[1])
			e += rg*rg + bg*bg
		}
		return e
	}
	best, lam := math.Inf(1), [3]float64{}
	if d.IRApprox {
		// A false-colour film has no grey axis to fit a balance to: Status A
		// reads its three dyes at their own bands, as the sheet's
		// densitometry does. Fix the read wavelengths there and report the
		// remaining grey error rather than searching for a neutral.
		lam = [3]float64{650, 540, 450}
		best = greyErr(lam)
	} else {
		for lr := 590.0; lr <= 690; lr += 5 {
			for lg := 515.0; lg <= 580; lg += 5 {
				for lb := 420.0; lb <= 475; lb += 5 {
					if e := greyErr([3]float64{lr, lg, lb}); e < best {
						best, lam = e, [3]float64{lr, lg, lb}
					}
				}
			}
		}
	}
	f.readLam, f.greyRMS = lam, math.Sqrt(math.Min(best, 1e12)/11)
	Ainv, ok := readAt(lam)
	if !ok {
		return nil
	}
	rgbOf := func(D [3]float64) [3]float64 { return slide(amountsWith(Ainv, D)) }
	// The eye adapts to the slide's clearest part: D-min is white.
	white := rgbOf(dmin)
	f.lut = make([]float32, cfLutN*cfLutN*cfLutN*3)
	step := cfLutDMax / (cfLutN - 1)
	parallelRows(cfLutN, func(a0, a1 int) {
		for a := a0; a < a1; a++ {
			for b := 0; b < cfLutN; b++ {
				for c := 0; c < cfLutN; c++ {
					rgb := rgbOf([3]float64{float64(a) * step, float64(b) * step, float64(c) * step})
					i := ((a*cfLutN+b)*cfLutN + c) * 3
					for k := 0; k < 3; k++ {
						f.lut[i+k] = float32(-math.Log10(math.Max(1e-7, rgb[k]/white[k])))
					}
				}
			}
		}
	})
	// Viewing exposure: a slide's absolute densities land dark on screen (a
	// mid-grey comes out near 0.09, not 0.18), because the eye adapts to the
	// light box. Normalise so the scene's mid-grey prints mid-grey.
	f.gain = 1
	mg := midGreyLayer
	if r, g, b := f.fromExposure([3]float64{mg, mg, mg}); true {
		if y := 0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b); y > 1e-6 {
			f.gain = 0.18 / y
		}
	}
	// The viewing black point: a light box or a scanner never reaches zero
	// light. A slide's D-max is about 3.5, whose transmission is ~0.03% of
	// the clear film's; mapped straight to a display that is black, and the
	// darkest tones lose their gradation and their colour (task 67). The
	// scanner's black point keeps a little light there, the same fixed
	// headroom the black-and-white scan uses (bwScanBlack): half a percent
	// of the light box's white, one constant for every slide.
	f.black = slideBlack
	return f
}

// slideBlack is the viewing black level of a slide: linear light, relative to
// the display white, that the film's D-max still passes on a light box or in
// a scanner. It is a property of the viewing system, not of the film, and the
// same for every slide (as bwScanBlack is for every black-and-white film).
const slideBlack = 0.005

// density is layer k's density at log exposure lg (after its registration).
func (f *colorFilm) density(k int, lg float64) float64 {
	return pinterp(f.curve[k], lg-f.shift[k])
}

// irEstimate is EIR's visible-light estimate of the infrared-sensitive cyan
// layer's exposure (white-balanced linear sRGB or camera layers, white = 1).
// A normal X3F has no infrared channel, so the film's one job — foliage red,
// sky blue, skin pale — has to be inferred from the visible chromaticity.
//
// The vegetation test is a chromaticity ratio, independent of brightness:
//
//	vi = (G − (R+B)/2) / (R+G+B)      the green side of the green–magenta axis
//	bg = B / G                        low blue-green: separates foliage from sky
//
// (G−R)/(G+R) alone puts a blue sky above a dark pine on the Foveon base,
// whose green layer sees blue; the (R+B)/2 axis with low B/G does not. Where
// the index says vegetation the layer gets a plant-like NIR reflectance of
// 0.45 of white, independent of how dark the leaf looks in visible light — a
// dark conifer reflects as much near-infrared as a sunlit one. Elsewhere the
// estimate is the visible luminance, except for a blue-dominant sky, whose
// brightness comes from blue light the infrared-sensitive layer does not see:
// that pixel's IR is driven to zero so its cyan dye stays and the sky stays
// blue. Lit non-vegetation tends to a 0.30 NIR reflectance (skin, paint and
// soil reflect 30% or more); deep shadow and dark hair stay at their visible
// luminance rather than being lifted. The transition is a smooth ramp over
// y = 0.02..0.10 rather than a threshold at 0.04: a step there would make
// every noisy dark-skin or hair pixel flip its IR by a factor of seven, which
// showed as hard red/black patches in the portrait (task 71). With the ramp,
// lit = y below 0.02; it rises continuously to 0.30 at 0.10 (while y < 0.30);
// above 0.10 it is max(y, 0.30).
//
// This is an approximation of a film with no infrared data, not a
// measurement; the UI flags it (Film.Approximate).
func irEstimate(r, g, b float64) float64 {
	s := r + g + b + 1e-6
	vi := (g - 0.5*(r+b)) / s
	bg := b / (g + 1e-6)
	veg := smoothstep(0.00, 0.06, vi) * (1 - smoothstep(0.80, 1.02, bg))
	be := (b - r) / s
	sky := smoothstep(0.06, 0.22, be)
	y := 0.2126*r + 0.7152*g + 0.0722*b
	lit := y + (math.Max(y, 0.30)-y)*smoothstep(0.02, 0.10, y)
	return veg*0.45 + (1-veg)*(1-sky)*lit
}

// apply takes one pixel of white-balanced sensor layers (relative to the
// metered exposure: 1 = a white of reflectance 1) to the slide's linear
// sRGB.
func (f *colorFilm) apply(r, g, b float32) (float32, float32, float32) {
	x := rpFeatures(r, g, b)
	var h [3]float64
	for k := 0; k < 3; k++ {
		if k == 0 && f.irApprox {
			// EIR's IR layer is not a linear combination of the visible
			// layers: it is the false-colour estimate above.
			h[0] = irEstimate(float64(r), float64(g), float64(b))
			continue
		}
		for j := 0; j < 3; j++ {
			h[k] += float64(f.rp[k*3+j]*x[j] + f.rp[9+k*3+j]*x[3+j])
		}
	}
	return f.fromExposure(h)
}

// lutSize is the table's samples per density axis (cfLutN unless a finer
// table was built, as for the scan).
func (f *colorFilm) lutSize() int {
	if f.lutN > 0 {
		return f.lutN
	}
	return cfLutN
}

// fromExposure is the film's linear sRGB for its layer exposures h (white
// = 1): each layer's curve, then the table.
func (f *colorFilm) fromExposure(h [3]float64) (float32, float32, float32) {
	var D [3]float64
	for k := 0; k < 3; k++ {
		// log10(x) as log2(x)·log10(2): one multiply, a third of the cost.
		D[k] = f.density(k, math.Log2(math.Max(h[k]*f.hWhite, 1e-6))*ln10ln2)
	}
	// Trilinear in the table.
	n := f.lutSize()
	var idx [3]int
	var fr [3]float64
	for k := 0; k < 3; k++ {
		x := math.Max(0, math.Min(float64(n)-1-1e-9, D[k]/cfLutDMax*float64(n-1)))
		idx[k] = int(x)
		fr[k] = x - float64(idx[k])
	}
	var out [3]float64
	for c := 0; c < 8; c++ {
		w := 1.0
		var j [3]int
		for k := 0; k < 3; k++ {
			if c>>k&1 == 1 {
				j[k], w = idx[k]+1, w*fr[k]
			} else {
				j[k], w = idx[k], w*(1-fr[k])
			}
		}
		i := ((j[0]*n+j[1])*n + j[2]) * 3
		for k := 0; k < 3; k++ {
			out[k] += w * float64(f.lut[i+k])
		}
	}
	// 10^-out as exp2(-out·log2(10)), same trick; the viewing black level is
	// the light a light box's black point still passes, so it is added after
	// the viewing exposure (not scaled by it).
	g := f.viewGain()
	return float32(math.Exp2(-out[0]*log2of10)*g + f.black),
		float32(math.Exp2(-out[1]*log2of10)*g + f.black),
		float32(math.Exp2(-out[2]*log2of10)*g + f.black)
}

// viewGain is the film's viewing exposure (1 when unset, e.g. for negatives).
func (f *colorFilm) viewGain() float64 {
	if f.gain <= 0 {
		return 1
	}
	return f.gain
}

// midGreyLayer is the layer value the model treats as the scene's mid-grey:
// the sensor's 18% grey is 10/78 of its saturation (ISO 12232).
const midGreyLayer = 0.128
