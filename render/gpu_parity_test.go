package render

import (
	"bytes"
	"fmt"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

// Guards that pushed colour negatives carry their push stop in GPURecipe.ColorFilm.Key
// so web/gpu.js does not reuse the box-speed curve and 3D LUT when Push changes.
// A failure means the GPU preview can render a stale push curve compared to CPU export.
// Change only if the GPU colour-film cache key format changes deliberately.
func TestGPUColorFilmPushKeyDistinct(t *testing.T) {
	b := NewBase(&Linear{W: 4, H: 4, Pix: make([]float32, 4*4*3), Scale: 1, ISO: 100, Sensor: "Merrill"})
	id := [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	c := Compensation{CC: &id, Sensor: "Merrill", SatFactor: 1}

	pushes := ColorNegPushes("Kodak Portra 800")
	if len(pushes) == 0 {
		t.Fatal("expected Kodak Portra 800 to have published push curves")
	}
	p0 := preset.Params{Film: "Kodak Portra 800", Push: 0}
	pPush := preset.Params{Film: "Kodak Portra 800", Push: pushes[0].Stops}
	r0 := NewGPURecipe(b, p0, c)
	rPush := NewGPURecipe(b, pPush, c)
	if r0.ColorFilm == nil || rPush.ColorFilm == nil {
		t.Fatalf("expected colour-film recipes, got %v / %v", r0.ColorFilm, rPush.ColorFilm)
	}
	if r0.ColorFilm.Key == rPush.ColorFilm.Key {
		t.Fatalf("push 0 and push +%g share GPU colour-film key %q", pPush.Push, r0.ColorFilm.Key)
	}
	d0, ok0 := GPUColorFilmData(r0.ColorFilm.Key)
	dPush, okPush := GPUColorFilmData(rPush.ColorFilm.Key)
	if !ok0 || !okPush {
		t.Fatalf("GPUColorFilmData lookup failed: ok0=%v okPush=%v", ok0, okPush)
	}
	if bytes.Equal(d0, dPush) {
		t.Fatalf("push 0 and push +%g returned identical GPU colour-film tables", pPush.Push)
	}
}

// Guards that gpuCFKeys evicts old entries past gpuCFMax so dragging darkroom
// filtration sliders cannot leak colour-film 3D tables unboundedly on the server.
// A failure means server memory will grow without bound during darkroom editing.
// Change only if gpuCFMax or the eviction policy changes deliberately.
func TestGPUColorFilmCacheBounded(t *testing.T) {
	gpuCFMu.Lock()
	savedMap := gpuCFKeys
	savedOrder := gpuCFOrder
	gpuCFKeys = map[string]*colorFilm{}
	gpuCFOrder = nil
	gpuCFMu.Unlock()
	defer func() {
		gpuCFMu.Lock()
		gpuCFKeys = savedMap
		gpuCFOrder = savedOrder
		gpuCFMu.Unlock()
	}()

	dummy := &colorFilm{}
	total := gpuCFMax + 20
	for i := 0; i < total; i++ {
		putGPUColorFilm(fmt.Sprintf("k-%d", i), dummy)
	}
	gpuCFMu.Lock()
	defer gpuCFMu.Unlock()
	if len(gpuCFKeys) != gpuCFMax || len(gpuCFOrder) != gpuCFMax {
		t.Fatalf("cache size = %d (order %d), want %d", len(gpuCFKeys), len(gpuCFOrder), gpuCFMax)
	}
	if _, ok := gpuCFKeys["k-0"]; ok {
		t.Fatal("oldest key k-0 was not evicted")
	}
	if _, ok := gpuCFKeys[fmt.Sprintf("k-%d", total-1)]; !ok {
		t.Fatal("newest key missing after eviction")
	}
}

// Guards that an active full-spectrum IR look does not stack a colour film on top
// of the IR layer matrix output (PIPELINE.md §7).
// A failure means IR + colour film will feed false-colour output into colorFilm.apply.
// Change only if IR and colour-film composition semantics are redesigned deliberately.
func TestIRLookDisablesColorFilmOverlap(t *testing.T) {
	const w, h = 8, 8
	pix := make([]float32, w*h*3)
	for i := 0; i < w*h; i++ {
		pix[i*3], pix[i*3+1], pix[i*3+2] = 0.25, 0.18, 0.12
	}
	b := NewBase(&Linear{W: w, H: h, Pix: pix, Scale: 1, ISO: 100, Sensor: "Merrill"})
	id := [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	c := Compensation{CC: &id, Sensor: "Merrill", SatFactor: 1}

	irOnly := preset.Params{Filter: "ir-ir590"}
	irWithFilm := preset.Params{Filter: "ir-ir590", Film: "Kodak Portra 400"}
	irWithScan := preset.Params{Filter: "ir-ir590", Film: "Kodak Portra 400", Paper: PaperScan}

	if r := NewGPURecipe(b, irWithFilm, c); r.ColorFilm != nil {
		t.Fatalf("expected ColorFilm nil when IR look is active, got %+v", r.ColorFilm)
	}
	if r := NewGPURecipe(b, irWithScan, c); r.ColorFilm != nil {
		t.Fatalf("expected ColorFilm nil when IR look + scan is active, got %+v", r.ColorFilm)
	}
	imgOnly := Render(b, irOnly, c)
	imgWithFilm := Render(b, irWithFilm, c)
	if !bytes.Equal(imgOnly.Pix, imgWithFilm.Pix) {
		t.Fatal("IR look with colour film differed from IR look alone")
	}
}

// Guards that GPURecipe mirrors RenderOpt's impulseClean8 condition (DPM/Quattro at ISO >= 800).
// A failure means high-ISO DPM/Quattro GPU previews will diverge from CPU renders on hot pixels.
// Change only when RenderOpt's impulseClean8 sensor/ISO thresholds change.
func TestGPUImpulseRecipeCondition(t *testing.T) {
	mk := func(sensor string, iso float64) *GPURecipe {
		b := NewBase(&Linear{W: 4, H: 4, Pix: make([]float32, 4*4*3), Scale: 1, ISO: iso, Sensor: sensor})
		return NewGPURecipe(b, preset.Neutral(), Compensation{Sensor: sensor})
	}
	for _, tc := range []struct {
		sensor string
		iso    float64
		want   bool
	}{
		{"DPM", 800, true},
		{"DPM", 6400, true},
		{"Quattro", 1600, true},
		{"DPM", 400, false},
		{"Quattro", 400, false},
		{"Merrill", 1600, false},
	} {
		r := mk(tc.sensor, tc.iso)
		got := r.ImpulseDev == 80 && r.ImpulseSpan == 12
		if got != tc.want {
			t.Errorf("%s ISO %g: impulse=(%g,%g), want active=%v", tc.sensor, tc.iso, r.ImpulseDev, r.ImpulseSpan, tc.want)
		}
	}
}

// Guards that halation renders on the GPU (no CPU fallback) with the same radius
// and haloK as film.go newFilmOp, and without building the CPU haloLight buffer.
// A failure means halation fell back to CPU or drifted from CPU film.go parameters.
// Change only if halation's radius/strength formula changes in render/film.go.
func TestGPUHalationRecipe(t *testing.T) {
	const w, h = 64, 48
	b := NewBase(&Linear{W: w, H: h, Pix: make([]float32, w*h*3), Scale: 0.25, ISO: 100, Sensor: "Merrill"})
	p := preset.Params{Halation: 0.5, FilmWidth: 36}
	r := NewGPURecipe(b, p, Compensation{Sensor: "Merrill"})
	if r.CPU != "" {
		t.Fatalf("halation triggered CPU fallback: %q", r.CPU)
	}
	if len(b.halos) != 0 {
		t.Fatal("NewGPURecipe unexpectedly computed CPU haloLight")
	}
	f := b.newFilm(p, false)
	if f == nil || r.HaloK != f.haloK {
		t.Fatalf("HaloK = %g, want %g", r.HaloK, f.haloK)
	}
	if r.HaloRadius < 1 || len(b.halos[r.HaloRadius]) == 0 {
		t.Fatalf("HaloRadius = %d did not match CPU haloLight radius keys", r.HaloRadius)
	}
	rOff := NewGPURecipe(b, preset.Neutral(), Compensation{Sensor: "Merrill"})
	if rOff.HaloRadius != 0 || rOff.HaloK != 0 {
		t.Fatalf("expected zero halo when off, got radius=%d k=%g", rOff.HaloRadius, rOff.HaloK)
	}
}
