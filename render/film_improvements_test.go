package render

import (
	"bytes"
	"math"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

// Guards that PaperScanFrontier and PaperScanNoritsu keep neutral grey neutral,
// render distinctly from each other and from PaperScan, and mirror GPU = CPU
// within 1 8-bit level.
// A failure means a lab scan profile introduced a neutral cast or GPU drift.
// Change only when the Frontier/Noritsu scan matrices or tone curves change deliberately.
func TestFrontierAndNoritsuScansNeutralAndDistinct(t *testing.T) {
	const w, h = 16, 12
	l := &Linear{W: w, H: h, Pix: make([]float32, w*h*3), Scale: 1, ISO: 100, Sensor: "Merrill"}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := (y*w + x) * 3
			u := float64(x) / float64(w-1)
			v := float64(y) / float64(h-1)
			l.Pix[i] = float32(0.02 + 0.40*u)
			l.Pix[i+1] = float32(0.02 + 0.35*v)
			l.Pix[i+2] = float32(0.02 + 0.30*(1-u))
		}
	}
	b := NewBase(l)
	cc := [9]float64{1.5, -0.4, -0.1, -0.2, 1.4, -0.2, 0.0, -0.5, 1.5}
	comp := Compensation{Family: "SD1", Sensor: "Merrill", CC: &cc, SatFactor: 1}

	renderPaper := func(paper string) []uint8 {
		p := preset.Neutral()
		p.Film, p.Paper, p.NoGrain = "Kodak Portra 400", paper, true
		return RenderOpt(b, p, comp, false).Pix
	}
	pixGen := renderPaper(PaperScan)
	pixFr := renderPaper(PaperScanFrontier)
	pixNo := renderPaper(PaperScanNoritsu)
	if bytes.Equal(pixGen, pixFr) || bytes.Equal(pixGen, pixNo) || bytes.Equal(pixFr, pixNo) {
		t.Fatal("PaperScan, PaperScanFrontier, and PaperScanNoritsu must produce distinct renders")
	}

	// Neutral grey stays neutral and GPU = CPU within 1 8-bit level.
	for _, paper := range []string{PaperScanFrontier, PaperScanNoritsu} {
		f := colorFilmOnPush("Kodak Portra 400", paper, "sRGB", 0, ColorPrint{})
		if f == nil {
			t.Fatalf("%s: colorFilmOnPush returned nil", paper)
		}
		r, g, bl := f.apply(0.18, 0.18, 0.18)
		a, bb := scanAB(float64(r), float64(g), float64(bl))
		if math.Hypot(a, bb) > 1.5 {
			t.Errorf("%s neutral mid-grey has cast a*=%.2f b*=%.2f", paper, a, bb)
		}
		p := preset.Neutral()
		p.Film, p.Paper, p.NoGrain = "Kodak Portra 400", paper, true
		cpu := RenderOpt(b, p, comp, false)
		rec := NewGPURecipe(b, p, comp)
		if rec.ColorFilm == nil {
			t.Fatalf("%s: missing ColorFilm in GPURecipe", paper)
		}
		worst := 0
		for i := 0; i < w*h; i++ {
			c := [3]float32{l.Pix[i*3], l.Pix[i*3+1], l.Pix[i*3+2]}
			gc := gpuFilmPass(rec, c)
			for k := 0; k < 3; k++ {
				gv := int(enc(gc[k])*255 + 0.5)
				cv := int(cpu.Pix[i*4+k])
				if d := absInt(gv - cv); d > worst {
					worst = d
				}
			}
		}
		if worst > 1 {
			t.Errorf("%s: GPU vs CPU max diff = %d, want <= 1", paper, worst)
		}
	}
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// Guards that DIR couplers preserve neutral grey exactly while deepening chroma
// separation on colour negatives (both RA-4 print and lab scan) and generating
// distinct GPU LUT keys/tables.
// A failure means DIR couplers shifted neutral grey, had no effect, or collided in GPU cache.
// Change only if applyDIR's mathematical model changes deliberately.
func TestDIRCouplersNeutralAndBoostsChroma(t *testing.T) {
	b := NewBase(&Linear{W: 4, H: 4, Pix: make([]float32, 4*4*3), Scale: 1, ISO: 100, Sensor: "Merrill"})
	id := [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	c := Compensation{CC: &id, Sensor: "Merrill", SatFactor: 1}

	for _, tc := range []struct {
		name, paper, sensor string
		midGrey             float32
	}{
		{"RA-4 print", "Kodak Portra Endura", "Merrill", float32(midGreyLayer)},
		{"Frontier scan", PaperScanFrontier, "sRGB", 0.18},
	} {
		f0 := colorFilmOnPush("Kodak Portra 400", tc.paper, tc.sensor, 0, ColorPrint{DIR: 0})
		f1 := colorFilmOnPush("Kodak Portra 400", tc.paper, tc.sensor, 0, ColorPrint{DIR: 0.7})
		if f0 == nil || f1 == nil {
			t.Fatalf("%s: nil colorFilm", tc.name)
		}
		// Mid-grey stays perceptually neutral under DIR (allowing tiny 33^3
		// trilinear LUT curvature from adjacent non-neutral grid corners).
		r0, g0, b0 := f0.apply(tc.midGrey, tc.midGrey, tc.midGrey)
		r1, g1, b1 := f1.apply(tc.midGrey, tc.midGrey, tc.midGrey)
		a1g, b1g := scanAB(float64(r1), float64(g1), float64(b1))
		if math.Hypot(a1g, b1g) > 2.0 || math.Abs(float64(g0-g1)) > 0.01 {
			t.Errorf("%s mid-grey %.3f drifted under DIR: (%.4f,%.4f,%.4f) -> (%.4f,%.4f,%.4f) a*=%.2f b*=%.2f",
				tc.name, tc.midGrey, r0, g0, b0, r1, g1, b1, a1g, b1g)
		}
		// Mid-chroma sample gains meaningful chroma separation under DIR.
		r0, g0, b0 = f0.apply(tc.midGrey*1.35, tc.midGrey*0.85, tc.midGrey*0.75)
		r1, g1, b1 = f1.apply(tc.midGrey*1.35, tc.midGrey*0.85, tc.midGrey*0.75)
		a0, bb0 := scanAB(float64(r0), float64(g0), float64(b0))
		a1, bb1 := scanAB(float64(r1), float64(g1), float64(b1))
		c0, c1 := math.Hypot(a0, bb0), math.Hypot(a1, bb1)
		if c1 <= c0+2.0 {
			t.Errorf("%s chromatic C* did not increase meaningfully under DIR: %.2f -> %.2f", tc.name, c0, c1)
		}
	}

	// GPU recipe keys & data differ when DIRCouplers changes.
	p0 := preset.Params{Film: "Kodak Portra 400", Paper: PaperScanFrontier, DIRCouplers: 0}
	p1 := preset.Params{Film: "Kodak Portra 400", Paper: PaperScanFrontier, DIRCouplers: 0.6}
	r0 := NewGPURecipe(b, p0, c)
	r1 := NewGPURecipe(b, p1, c)
	if r0.ColorFilm == nil || r1.ColorFilm == nil || r0.ColorFilm.Key == r1.ColorFilm.Key {
		t.Fatalf("DIRCouplers 0 and 0.6 must produce distinct GPU keys: %v vs %v", r0.ColorFilm, r1.ColorFilm)
	}
	d0, ok0 := GPUColorFilmData(r0.ColorFilm.Key)
	d1, ok1 := GPUColorFilmData(r1.ColorFilm.Key)
	if !ok0 || !ok1 || bytes.Equal(d0, d1) {
		t.Fatal("DIRCouplers 0 and 0.6 must produce distinct GPU tables")
	}
}
