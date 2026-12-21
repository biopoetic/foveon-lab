package render

// The GPU preview: the editor renders the photo on the GPU (web/gpu.js)
// from the Base, sent once as half floats (GPUBase), and a recipe of the
// current settings (NewGPURecipe). The recipe is the state of the same
// pixOp the CPU render builds — its matrices, and its per-brightness
// functions sampled into tables — so the GPU executes this file's model,
// not a second copy of it. What the GPU can't do yet (colour blotches) is
// reported in CPU, and the editor renders those settings here instead.

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"sync"

	"github.com/biopoetic/foveon-lab/preset"
)

// GPULutN: the tables have GPULutN+1 samples over 0..1.
const GPULutN = toneLUTN

// GPUCorr is a RawCorrection (raw base or measured colour mode) for the
// GPU: Matrix then a curve per channel on the encoded value (Curves, 3 ×
// GPULutN+1, linear output), or the taste form (Tone over enc(Y), linear
// output, and Sat).
type GPUCorr struct {
	Matrix [9]float32 `json:"matrix"`
	Curves []float32  `json:"curves,omitempty"`
	Tone   []float32  `json:"tone,omitempty"`
	Sat    float32    `json:"sat"`
}

func gpuCorr(c *RawCorrection) *GPUCorr {
	if c == nil {
		return nil
	}
	g := &GPUCorr{Sat: float32(c.Sat)}
	if len(c.Tone) > 0 {
		g.Tone = make([]float32, GPULutN+1)
		for i := range g.Tone {
			g.Tone[i] = float32(c.tone(float64(dec(float32(i) / GPULutN))))
		}
		return g
	}
	for i, v := range c.Matrix {
		g.Matrix[i] = float32(v)
	}
	g.Curves = make([]float32, 3*(GPULutN+1))
	for k := 0; k < 3; k++ {
		for i := 0; i <= GPULutN; i++ {
			g.Curves[k*(GPULutN+1)+i] = dec(float32(c.curve(k, float64(i)/GPULutN)))
		}
	}
	return g
}

// GPUGrainOct is one spatially resolved grain octave: its correlation
// length in output pixels and its density-RMS amplitude.
type GPUGrainOct struct {
	Cell float32 `json:"cell"`
	Amp  float32 `json:"amp"`
}

// GPUDensity is a graduated density filter's geometry for the GPU.
type GPUDensity struct {
	Stops  float32 `json:"stops"`
	Cos    float32 `json:"cos"`
	Sin    float32 `json:"sin"`
	Centre float32 `json:"centre"`
	Soft   float32 `json:"soft"`
}

// GPUMonoGrain is SPP's monochrome grain for the GPU: the same lattice
// field monograin.go builds (one coarse octave plus the per-pixel one), the
// peak SD and mean in 8-bit levels, the tone exponent and the seed.
// The field names are what web/gpu.js reads; without the tags the preview
// got "Sigma"/"Oct", read sigma/oct as missing and drew no grain.
type GPUMonoGrain struct {
	Sigma float32       `json:"sigma"`
	Mean  float32       `json:"mean"`
	Q     float32       `json:"q"`
	Seed  uint32        `json:"seed"`
	Fine  float32       `json:"fine"`
	Oct   []GPUGrainOct `json:"oct"`
	// Task 81: at a reduced view the mono grain is laid on after SPP and
	// the Sharpness slider in the output pass, with Gain (the export's
	// retained sharpening gain), exactly as the CPU does.
	Post bool    `json:"post,omitempty"`
	Gain float32 `json:"gain,omitempty"`
}

// GPUHSL carries the 8-band HSL colour editor offsets for the GPU.
type GPUHSL struct {
	H [8]float32 `json:"h"`
	S [8]float32 `json:"s"`
	L [8]float32 `json:"l"`
}

// GPURecipe is a render's settings for the GPU (see web/gpu.js for the
// order of the steps, which follows renderInto / pixOp.apply).
type GPURecipe struct {
	CPU string `json:"cpu,omitempty"` // non-empty: render on the CPU (why)

	Undo      *[9]float32 `json:"undo,omitempty"`
	UndoGamma bool        `json:"undoGamma,omitempty"`
	Layer     *[9]float32 `json:"layer,omitempty"`
	LayerMono *[3]float32 `json:"layerMono,omitempty"`
	Mono      bool        `json:"mono"`
	// SPP's Monochrome tab: the mixer's base tone, toning offsets and the
	// Shading Effect. A film turns all of them off.
	MonoNew    bool       `json:"monoNew,omitempty"`
	MonoGamma  float32    `json:"monoGamma,omitempty"`
	MonoTone   [3]float32 `json:"monoTone,omitempty"`
	MonoShadeR float32    `json:"monoShadeR,omitempty"`
	MonoShadeA float32    `json:"monoShadeA,omitempty"`
	// Task 54: SPP mixes tone-mapped layers after the mix; the GPU reads them
	// from the base's second RGB block (GPUBase) and uses these weights,
	// per-layer high-ISO gains/floors and black lift.
	MonoLayers bool          `json:"monoLayers,omitempty"`
	MonoW      [3]float32    `json:"monoW,omitempty"`
	MonoG      [9]float32    `json:"monoG,omitempty"`
	MonoA      [3]float32    `json:"monoA,omitempty"`
	MonoF      [3]float32    `json:"monoF,omitempty"`
	MonoB      float32       `json:"monoB,omitempty"`
	SGrain     *GPUMonoGrain `json:"sGrain,omitempty"`

	Measured bool `json:"measured"`
	// Formula path.
	Gain          [3]float32 `json:"gain"`
	MaskScale     float32    `json:"maskScale"`
	Fill          float32    `json:"fill"`
	HL            float32    `json:"hl"`
	Blk           float32    `json:"blk"`
	CT            float32    `json:"ct"`
	SatF          float32    `json:"satF"`
	Mode          int        `json:"mode"`
	FilmTone      []float32  `json:"filmTone,omitempty"` // filmToneN+1 over Y^(1/4)
	FilmToneScale float32    `json:"filmToneScale,omitempty"`
	// Measured path.
	WB         *GPUCorr   `json:"wb,omitempty"`
	ModeMap    *GPUCorr   `json:"modeMap,omitempty"`
	Tint       [3]float32 `json:"tint"`
	Pre        []float32  `json:"pre,omitempty"` // x then chroma, 2 × GPULutN+1
	Post       []float32  `json:"post,omitempty"`
	FillABCK   []float32  `json:"fillABCK,omitempty"`  // two-scale Fill Light: A, B, C, chroma
	FillLocal  []float32  `json:"fillLocal,omitempty"` // one-scale: 8×8 over (m, x), then chroma GPULutN+1
	SatMeasure float32    `json:"satMeasure"`

	// Film grain (output-linear) and sharpening (on the encoded image).
	// The field is the same one render/film.go builds: GrainOct are the
	// spatially resolved clumps (cell in pixels, density amplitude), and
	// GrainFine is the per-pixel density sigma of everything finer than a
	// pixel. GrainRho is the common share of the three colour layers.
	GrainMono bool          `json:"grainMono"`
	GrainRho  float32       `json:"grainRho"`
	GrainFine float32       `json:"grainFine"`
	GrainSeed uint32        `json:"grainSeed"`
	GrainOct  []GPUGrainOct `json:"grainOct,omitempty"`
	// Task 58: at a reduced view the shader holds the grain out of the first
	// pass and lays it on in the output pass, after SPP and the Sharpness
	// slider, with GrainGain (the export's retained sharpening gain).
	GrainPost bool    `json:"grainPost,omitempty"`
	GrainGain float32 `json:"grainGain,omitempty"`
	// Halation & Optical Bloom (render/film.go + render/grading.go): 3-pass
	// box blur of radius HaloRadius; R = halation, G = bloom.
	HaloRadius int     `json:"haloRadius,omitempty"`
	HaloK      float32 `json:"haloK,omitempty"`
	BloomK     float32 `json:"bloomK,omitempty"`
	// Creative grading (render/grading.go) & tone curves (render/curve.go).
	WBGain     *[3]float32 `json:"wbGain,omitempty"`
	Split      *GPUSplit   `json:"split,omitempty"`
	VigAmt     float32     `json:"vigAmt,omitempty"`
	VigMid     float32     `json:"vigMid,omitempty"`
	CurveLUT   []float32   `json:"curveLut,omitempty"` // 4x256 floats (L, R, G, B) when any curve is active
	HSL        *GPUHSL     `json:"hsl,omitempty"`      // 8-band HSL colour editor when non-zero
	ChromaK    float32     `json:"chromaK,omitempty"`  // Colour blotches strength (0..1)
	ChromaCell int         `json:"chromaCell,omitempty"`
	// Density filters (render/density.go): NDGain is the neutral filter's
	// per-channel gain (1 = none); GND is a graduated filter's geometry.
	NDGain     float32     `json:"ndGain,omitempty"`
	GND        *GPUDensity `json:"gnd,omitempty"`
	SppSharpen float32     `json:"sppSharpen"`
	// SppKernel is the blur of SPP's mask at this view (sppView).
	SppKernel []float32 `json:"sppKernel,omitempty"`
	// SppThr is the mask's high-ISO neighbour-range gate scale in 8-bit
	// levels (sppsharpen.go usmThresh); 0 = the old mask.
	SppThr  float32 `json:"sppThr,omitempty"`
	Sharpen float32 `json:"sharpen"`
	// ImpulseDev and ImpulseSpan mirror RenderOpt's impulseClean8
	// (render/impulse.go) for high-ISO DPM/Quattro frames; 0 = off.
	ImpulseDev  float32 `json:"impulseDev,omitempty"`
	ImpulseSpan float32 `json:"impulseSpan,omitempty"`

	// A colour film (colorfilm.go): its matrices here; its curves and 3-D
	// table from /api/gpu/colorfilm?key= (GPUColorFilmData), fetched once.
	ColorFilm *GPUColorFilm `json:"colorFilm,omitempty"`
}

// GPUSplit carries split-toning parameters for the GPU PIX shader.
type GPUSplit struct {
	SRGB [3]float32 `json:"sRGB"`
	HRGB [3]float32 `json:"hRGB"`
	SSat float32    `json:"sSat"`
	HSat float32    `json:"hSat"`
	Mid  float32    `json:"mid"`
}

// GPUColorFilm is a colour film's per-render part.
type GPUColorFilm struct {
	Key    string      `json:"key"`
	RP     [18]float32 `json:"rp"`  // sensor layers -> film exposures (colorFilm.rp)
	Inv    [9]float32  `json:"inv"` // linear sRGB -> sensor layers
	HWhite float32     `json:"hWhite"`
	Exp    float32     `json:"exp"` // the exposure gain the film sees, without the tint
	// Black is a slide's viewing black level (colorFilm.black): light the
	// light box's/scanner's black point still passes, added after the table's
	// viewing gain. 0 for a negative.
	Black float32 `json:"black,omitempty"`
	// IR marks EIR's estimated infrared layer: the shader replaces the first
	// layer's exposure with irEstimate (colorfilm.go) instead of the linear
	// root-polynomial row (whose row 0 is zero for such a film).
	IR bool `json:"ir,omitempty"`
}

// GPU colour-film tables: each layer's curve sampled over log H, and the
// 3-D table over the densities.
const (
	gpuCFCurveN = 2048
	gpuCFLgMin  = -7.0
	gpuCFLgMax  = 3.0
)

const gpuCFMax = 64

var (
	gpuCFMu    sync.Mutex
	gpuCFKeys  = map[string]*colorFilm{}
	gpuCFOrder []string
)

// putGPUColorFilm stores f under key and evicts the oldest entries past
// gpuCFMax so dragging darkroom filtration sliders does not leak tables.
func putGPUColorFilm(key string, f *colorFilm) {
	gpuCFMu.Lock()
	defer gpuCFMu.Unlock()
	if _, exists := gpuCFKeys[key]; exists {
		gpuCFKeys[key] = f
		for i, k := range gpuCFOrder {
			if k == key {
				gpuCFOrder = append(gpuCFOrder[:i], gpuCFOrder[i+1:]...)
				break
			}
		}
		gpuCFOrder = append(gpuCFOrder, key)
		return
	}
	gpuCFKeys[key] = f
	gpuCFOrder = append(gpuCFOrder, key)
	for len(gpuCFOrder) > gpuCFMax {
		old := gpuCFOrder[0]
		gpuCFOrder = gpuCFOrder[1:]
		delete(gpuCFKeys, old)
	}
}

// GPUColorFilmData is a colour film's tables for the GPU: a little-endian
// uint32 header length, a JSON header, then float32s: the 3-D table
// (cfLutN³ × 3, -log10 linear sRGB over D_R, D_G, D_B; R fastest is the
// LAST axis, as colorFilm.lut), then the three curves (gpuCFCurveN each,
// density over log H from gpuCFLgMin to gpuCFLgMax).
func GPUColorFilmData(key string) ([]byte, bool) {
	gpuCFMu.Lock()
	f := gpuCFKeys[key]
	gpuCFMu.Unlock()
	if f == nil {
		return nil, false
	}
	hdr, _ := json.Marshal(map[string]any{"n": f.lutSize(), "dmax": cfLutDMax, "curveN": gpuCFCurveN, "lgMin": gpuCFLgMin, "lgMax": gpuCFLgMax})
	var buf bytes.Buffer
	binary.Write(&buf, binary.LittleEndian, uint32(len(hdr)))
	buf.Write(hdr)
	for buf.Len()%4 != 0 {
		buf.WriteByte(' ')
	}
	// The table holds -log10 of the output; a slide's viewing gain
	// (fromExposure) is folded in, so the preview matches the export.
	lut := f.lut
	if g := f.viewGain(); g != 1 {
		lg := float32(math.Log10(g))
		lut = make([]float32, len(f.lut))
		for i, v := range f.lut {
			lut[i] = v - lg
		}
	}
	binary.Write(&buf, binary.LittleEndian, lut)
	cv := make([]float32, 3*gpuCFCurveN)
	for k := 0; k < 3; k++ {
		for i := 0; i < gpuCFCurveN; i++ {
			lg := gpuCFLgMin + (gpuCFLgMax-gpuCFLgMin)*float64(i)/(gpuCFCurveN-1)
			cv[k*gpuCFCurveN+i] = float32(f.density(k, lg))
		}
	}
	binary.Write(&buf, binary.LittleEndian, cv)
	return buf.Bytes(), true
}

// NewGPURecipe is the recipe for rendering b with p and c (only b's
// geometry and metadata are used, not its pixels).
func NewGPURecipe(b *Base, p preset.Params, c Compensation) *GPURecipe {
	op := newPixOp(p, c)
	op.forBase(b)
	r := &GPURecipe{
		Undo: op.undo, UndoGamma: op.undoGamma, Layer: op.layer, LayerMono: op.layerMono,
		Mono: op.mono, Measured: op.measured,
		Gain: [3]float32{op.cr, op.cg, op.cb}, MaskScale: op.maskScale, Fill: op.fill,
		HL: op.hl, Blk: op.blk, CT: op.ct, SatF: float32(op.satF), Mode: op.mode,
		Tint: op.tint, SatMeasure: float32(op.satMeasure),
		MonoNew: op.monoNew, MonoTone: op.monoTone,
		MonoShadeR: op.monoShadeR, MonoShadeA: op.monoShadeA,
	}
	if op.monoNew {
		r.MonoGamma = monoBaseGamma
		if op.monoLayers != nil {
			// SPP's order: the layer tone and the mixer happen before the
			// usual steps, from the base's layer block, not from the RGB
			// base through LayerMono.
			r.MonoGamma = op.monoGamma
			r.MonoLayers = true
			r.MonoW, r.MonoA, r.MonoF, r.MonoB = op.monoW, op.monoA, op.monoF, op.monoB
			r.MonoG = op.monoG
			r.LayerMono = nil
		}
		var gp *monoGrainParams
		if b.monoGrainN() > 1.0000001 {
			// The GPU always runs SPP and the slider, so a reduced view
			// uses the deferred grain (task 81).
			gp = b.monoGrainDeferredFor(p)
		} else {
			gp = b.monoGrainFor(p)
		}
		if gp != nil {
			g := &GPUMonoGrain{Sigma: gp.sigma, Mean: gp.mean, Q: gp.q, Seed: gp.seed,
				Fine: float32(math.Sqrt(gp.fine)), Post: gp.deferred, Gain: float32(gp.gain)}
			for _, o := range gp.oct {
				g.Oct = append(g.Oct, GPUGrainOct{Cell: float32(o.cell), Amp: o.amp})
			}
			r.SGrain = g
		}
	}
	gr := newGrading(b, p, false)
	if p.Halation > 0 || p.Bloom > 0 {
		r.HaloRadius = max(1, int(math.Round(haloSigma/b.pitch(p))))
		if p.Halation > 0 {
			r.HaloK = float32(math.Min(1, p.Halation) * haloMax)
		}
		if p.Bloom > 0 {
			r.BloomK = gr.bloomK
		}
	}
	if gr.wbOn {
		wbg := gr.wb
		r.WBGain = &wbg
	}
	if gr.splitOn {
		r.Split = &GPUSplit{SRGB: gr.sRGB, HRGB: gr.hRGB, SSat: gr.sSat, HSat: gr.hSat, Mid: gr.splitMid}
	}
	if gr.vigOn {
		r.VigAmt = gr.vigAmt
		r.VigMid = gr.vigMid
	}
	if tc := newToneCurves(p); tc.on {
		r.CurveLUT = tc.gpuPack()
	}
	if hsl := newHSLOp(p); hsl.on {
		r.HSL = &GPUHSL{H: hsl.h, S: hsl.s, L: hsl.l}
	}
	if ct := chromaStrength(p.ChromaSmooth); ct > 0 {
		sc := b.scale()
		if sc <= 0 {
			sc = 1
		}
		r.ChromaK = ct
		r.ChromaCell = max(1, int(math.Round(chromaCellFull*sc)))
	}
	// Density filters: a constant gain and/or a gradient, applied after the
	// grain exactly as renderInto does.
	dens := densitySetupFor(p)
	if dens.nd != 1 {
		r.NDGain = dens.nd
	}
	if dens.gnd {
		r.GND = &GPUDensity{Stops: float32(dens.stops), Cos: float32(dens.cos), Sin: float32(dens.sin), Centre: float32(dens.centre), Soft: float32(dens.soft)}
	}
	if f := op.cfilm; f != nil {
		keySensor := c.Sensor
		if isScanPaper(p.Paper) {
			// A scan is fitted to the colourimetric sRGB response, not to a
			// camera body's layers (render.newPixOp); the recipe must cache
			// the same film the CPU built.
			keySensor = "sRGB"
		}
		key := fmt.Sprintf("%s|%s|%s|%g|%s", p.Film, p.Paper, keySensor, p.Push, negPrintFor(p, c).key())
		putGPUColorFilm(key, f)
		r.ColorFilm = &GPUColorFilm{Key: key, RP: f.rp, Inv: op.cfInv, HWhite: float32(f.hWhite), Exp: op.exp, Black: float32(f.black), IR: f.irApprox}
	}
	if op.tone != nil && !op.measured {
		r.FilmTone, r.FilmToneScale = op.tone.lut[:], op.tone.scale
	}
	if op.measured {
		r.WB, r.ModeMap = gpuCorr(op.wb), gpuCorr(op.modeMap)
		pack := func(t *toneLUT) []float32 { return append(append([]float32{}, t.x[:]...), t.c[:]...) }
		r.Pre, r.Post = pack(op.preL), pack(op.postL)
		if op.fillL != nil {
			t := op.fillL
			r.FillABCK = append(append(append(append([]float32{}, t.a[:]...), t.b[:]...), t.c[:]...), t.k[:]...)
		} else if f := op.fillM; f != nil {
			var tab [64]float32
			k := make([]float32, GPULutN+1)
			for i := range k {
				k[i] = 1
			}
			for j, s := range f.steps {
				w := f.weights[j]
				for a := 0; a < 8; a++ {
					for q := 0; q < 8; q++ {
						tab[a*8+q] += float32(s.Local[a][q] * w)
					}
				}
				for i := range k {
					k[i] += float32((knot(&s.Chroma, float64(i)/GPULutN) - 1) * math.Abs(w))
				}
			}
			r.FillLocal = append(tab[:], k...)
		}
	}
	filmP := p
	filmP.Halation = 0 // halo blur runs on the GPU; avoid building CPU haloLight here
	if op.monoNew && p.MonoGrainSize > 0 {
		// renderInto skips the film/manual grain when SPP's mono grain is on;
		// the recipe must do the same.
		filmP.Grain = 0
	}
	if film := b.newFilmOp(filmP, op.mono || op.layerMono != nil, false); film != nil {
		r.GrainMono, r.GrainRho, r.GrainFine = film.mono, film.rho, film.fine
		r.GrainSeed = grainSeed(p)
		for _, o := range film.oct {
			r.GrainOct = append(r.GrainOct, GPUGrainOct{Cell: float32(o.cell), Amp: o.amp})
		}
		// A reduced view's grain is laid on after the sharpening passes (the
		// same decision and gain as RenderOpt).
		if film.reduced {
			r.GrainPost = true
			r.GrainGain = float32(film.deferredGain(b, p, true))
		}
	}
	if b.Raw {
		a, k := sppViewDetail(b.scale(), b.ISO, b.Sensor, p.SPPDetail)
		r.SppSharpen, r.SppKernel = a, k[:]
		r.SppThr = usmThresh(b.ISO)
	}
	if p.Sharpness != 0 {
		r.Sharpen = float32(math.Max(-1, math.Min(2, p.Sharpness*1.5*b.scale())))
	}
	if !noImpulse && b.ISO >= 800 && (b.Sensor == "DPM" || b.Sensor == "Quattro") {
		r.ImpulseDev, r.ImpulseSpan = 80, 12
	}
	return r
}

// f16 is the IEEE half float nearest to v (no NaN; out of range clamps).
func f16(v float32) uint16 {
	b := math.Float32bits(v)
	sign := uint16(b>>16) & 0x8000
	exp := int(b>>23&0xff) - 127 + 15
	man := b & 0x7fffff
	switch {
	case exp >= 31:
		return sign | 0x7bff
	case exp <= 0:
		if exp < -10 {
			return sign
		}
		man |= 0x800000
		shift := uint(14 - exp)
		h := uint16(man >> shift)
		if man>>(shift-1)&1 != 0 {
			h++
		}
		return sign | h
	}
	h := sign | uint16(exp)<<10 | uint16(man>>13)
	if man&0x1000 != 0 {
		h++ // round to nearest (may carry into the exponent: still correct)
	}
	return h
}

// GPUBase is b for the GPU: a little-endian uint32 header length, a JSON
// header, then half floats: RGB (W·H·3), then the Fill Light mask and the
// two surroundings' differences (W·H each).
func (b *Base) GPUBase() []byte {
	b.fields()
	fw, fh := b.fullSize()
	n := b.W * b.H
	layers := len(b.MonoLayers) == n*3
	hdr, _ := json.Marshal(map[string]any{
		"w": b.W, "h": b.H, "scale": b.scale(), "frame": b.frame(), "raw": b.Raw, "iso": b.ISO, "sensor": b.Sensor,
		"ox": b.OriginX, "oy": b.OriginY, "fw": int(math.Round(fw)), "fh": int(math.Round(fh)), "layers": layers,
	})
	stride := 12
	if layers {
		stride = 18
	}
	var buf bytes.Buffer
	buf.Grow(8 + len(hdr) + n*stride)
	binary.Write(&buf, binary.LittleEndian, uint32(len(hdr)))
	buf.Write(hdr)
	for buf.Len()%2 != 0 {
		buf.WriteByte(' ')
	}
	out := make([]byte, n*stride)
	parallelRows(b.H, func(y0, y1 int) {
		for j := y0 * b.W; j < y1*b.W; j++ {
			for k := 0; k < 3; k++ {
				binary.LittleEndian.PutUint16(out[(j*3+k)*2:], f16(b.Pix[j*3+k]))
				if layers {
					binary.LittleEndian.PutUint16(out[(n*6+j*3+k)*2:], f16(b.MonoLayers[j*3+k]))
				}
			}
			binary.LittleEndian.PutUint16(out[(n*3+j)*2:], f16(b.mPix[j]))
			binary.LittleEndian.PutUint16(out[(n*4+j)*2:], f16(b.da[j]))
			binary.LittleEndian.PutUint16(out[(n*5+j)*2:], f16(b.db[j]))
		}
	})
	buf.Write(out)
	return buf.Bytes()
}
