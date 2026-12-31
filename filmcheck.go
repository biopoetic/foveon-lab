//go:build research

package main

// film-check: the look of the colour films on warm and daylight photos, so a
// change that turns skin green or burns the highlights cannot pass unseen.
// spp-check holds the neutral render; nothing held the films, and both happened
// on 31 December 2026 (olive skin on SD15 slides in v0.6.0, blown highlights in
// v0.6.1).
//
// Every photo is rendered through the app's own render handler (which source a
// film is exposed from is where both faults were), neutral and with each film,
// and measured: the hue shift of the coloured pixels, the share of warm pixels
// the film turned green, the share of clipped pixels and the median lightness.
// A run fails when a number moved against the saved baseline, or when warm
// colours turn green whatever the baseline says.
//
//	go run -tags research . film-check            # check
//	go run -tags research . film-check -save      # accept the current look
//
// Photos of the owner's own (warm indoor scenes) stay out of the repository:
// -warm names their folder (or FOVEON_WARM_PHOTOS), and their baseline is kept
// beside the calibration files in the user's local data folder.

import (
	"encoding/json"
	"flag"
	"fmt"
	"image"
	"image/jpeg"
	"math"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

// filmCheckPhotos are the sample photos of the committed baseline: warm light
// and daylight, across the bodies.
var filmCheckPhotos = []string{
	// warm
	"DP1MINBI0100", "RYTTERFALK_SDIM4080", "SIGMA_DP3_MERRILL_01", "RAW_SIGMA_DP1S",
	// daylight
	"DP1MFAR2I100", "DP1MPINE", "_P3M9383", "KRON_SD15_SDIM0009", "KRON_DPREDITMYPIC_SDIM0140",
	"SIGMA-PHOTO_SD10-0353-IMG00398", "RYTTERFALK_SDIM0060", "SIGMA_DP1_QUATTRO_12", "SIGMA_SD_QUATTRO_H_22",
}

var filmCheckFilms = []string{"Kodak Ektachrome E100G", "Fujifilm Fujichrome Velvia 50", "Kodak Portra 400"}

// filmLook is one photo under one film.
type filmLook struct {
	Hue     float64 `json:"hue"`     // median hue shift of coloured pixels, degrees
	Green   float64 `json:"green"`   // % of warm pixels the film turned green
	Warm    int     `json:"warm"`    // warm pixels measured
	Clipped float64 `json:"clipped"` // % of pixels with a channel at 250 or more
	L       float64 `json:"l"`       // median CIELAB lightness
}

const (
	filmCheckHueTol     = 3.0  // degrees
	filmCheckShareTol   = 1.0  // percentage points, clipped and green
	filmCheckLTol       = 2.0  // L*
	filmCheckGreenLimit = 25.0 // % of warm pixels turned green, whatever the baseline
	filmCheckMinWarm    = 500
)

func filmCheckCommand(desk string) {
	fs := flag.NewFlagSet("film-check", flag.ExitOnError)
	photos := fs.String("photos", desk, "folders with the sample X3F files (separated by ;)")
	baseline := fs.String("baseline", filepath.Join("docs", "film-check.json"), "baseline of the sample photos")
	warm := fs.String("warm", os.Getenv("FOVEON_WARM_PHOTOS"), "folder of your own warm-light photos, every X3F in it (optional)")
	warmBase := fs.String("warm-baseline", defaultWarmBaseline(), "baseline of the -warm photos (kept outside the repository)")
	save := fs.Bool("save", false, "write the current measurements as the baselines instead of checking")
	fs.Parse(os.Args[2:])

	want := map[string]bool{}
	for _, n := range filmCheckPhotos {
		want[n] = true
	}
	var samples []*Photo
	seen := map[string]bool{}
	for _, ph := range scanPhotos(strings.Split(*photos, ";"), false) {
		n := filmCheckName(ph)
		if ph.Kind == "x3f" && want[n] && !seen[n] {
			seen[n] = true
			samples = append(samples, ph)
		}
	}
	failed := 0
	for _, n := range filmCheckPhotos {
		if !seen[n] {
			fmt.Printf("MISSING sample %s (under %s)\n", n, *photos)
			failed++
		}
	}
	failed += filmCheckSet("samples", samples, *baseline, *save)
	if *warm != "" {
		var own []*Photo
		for _, ph := range scanPhotos([]string{*warm}, false) {
			if ph.Kind == "x3f" {
				own = append(own, ph)
			}
		}
		if len(own) == 0 {
			fmt.Printf("MISSING: no X3F under %s\n", *warm)
			failed++
		}
		failed += filmCheckSet("warm", own, *warmBase, *save)
	} else {
		fmt.Println("note: no -warm folder; only the sample photos were checked")
	}
	if failed > 0 {
		fmt.Printf("film-check FAILED: %d problem(s)\n", failed)
		os.Exit(1)
	}
	fmt.Println("film-check passed")
}

func defaultWarmBaseline() string {
	dir, err := os.UserCacheDir() // %LOCALAPPDATA% on Windows
	if err != nil {
		return "film-check-warm.json"
	}
	return filepath.Join(dir, "foveon-calib", "film-check-warm.json")
}

func filmCheckName(ph *Photo) string {
	return strings.ToUpper(strings.TrimSuffix(ph.Name, filepath.Ext(ph.Name)))
}

// filmCheckSet measures photos and either saves them as the baseline or counts
// the problems against it.
func filmCheckSet(set string, photos []*Photo, path string, save bool) int {
	if len(photos) == 0 {
		return 0
	}
	before := map[string]filmLook{}
	if !save {
		b, err := os.ReadFile(path)
		if err != nil || json.Unmarshal(b, &before) != nil {
			fmt.Printf("%s: no baseline at %s (make one with -save)\n", set, path)
			return 1
		}
	}
	got := map[string]filmLook{}
	problems := 0
	sort.Slice(photos, func(i, j int) bool { return filmCheckName(photos[i]) < filmCheckName(photos[j]) })
	for _, ph := range photos {
		looks, err := filmCheckMeasure(ph)
		if err != nil {
			fmt.Printf("%s %s: %v\n", set, filmCheckName(ph), err)
			problems++
			continue
		}
		for _, film := range filmCheckFilms {
			key := filmCheckName(ph) + "|" + film
			now := looks[film]
			got[key] = now
			old, ok := before[key]
			if !save && !ok {
				fmt.Printf("NEW     %s %s: not in the baseline\n", set, key)
				problems++
				continue
			}
			for _, why := range filmLookProblems(film, old, now, save) {
				fmt.Printf("FAIL    %s %s: %s\n", set, key, why)
				problems++
			}
		}
	}
	if save {
		if problems > 0 {
			fmt.Printf("%s: baseline NOT saved, fix the problems above first\n", set)
			return problems
		}
		b, _ := json.MarshalIndent(got, "", " ")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err == nil {
			err = os.WriteFile(path, b, 0o644)
			if err != nil {
				fmt.Println(err)
				return 1
			}
		}
		fmt.Printf("%s: baseline of %d renders saved to %s\n", set, len(got), path)
		return 0
	}
	fmt.Printf("%s: %d photos, %d renders compared, %d problem(s)\n", set, len(photos), len(got), problems)
	return problems
}

// filmLookProblems says what is wrong with now against old. saving skips the
// comparison and keeps only the limit that holds without a baseline.
func filmLookProblems(film string, old, now filmLook, saving bool) []string {
	var out []string
	if now.Warm >= filmCheckMinWarm && now.Green > filmCheckGreenLimit {
		out = append(out, fmt.Sprintf("warm colours turn green: %.0f%% of them (limit %.0f%%)", now.Green, filmCheckGreenLimit))
	}
	if saving {
		return out
	}
	if d := now.Hue - old.Hue; math.Abs(d) > filmCheckHueTol {
		out = append(out, fmt.Sprintf("hue moved %+.1f deg (%.1f -> %.1f)", d, old.Hue, now.Hue))
	}
	if d := now.Green - old.Green; now.Warm >= filmCheckMinWarm && d > filmCheckShareTol {
		out = append(out, fmt.Sprintf("warm turned green %+.1f points (%.1f%% -> %.1f%%)", d, old.Green, now.Green))
	}
	if d := now.Clipped - old.Clipped; math.Abs(d) > filmCheckShareTol {
		out = append(out, fmt.Sprintf("clipped pixels %+.1f points (%.1f%% -> %.1f%%)", d, old.Clipped, now.Clipped))
	}
	if d := now.L - old.L; math.Abs(d) > filmCheckLTol {
		out = append(out, fmt.Sprintf("lightness %+.1f L* (%.1f -> %.1f)", d, old.L, now.L))
	}
	return out
}

// filmCheckMeasure renders ph neutral and under each film through the app's
// render handler.
func filmCheckMeasure(ph *Photo) (map[string]filmLook, error) {
	// A server of its own, so no photo keeps another's memory.
	s := &server{byID: map[string]*Photo{ph.ID: ph}, sources: newLRU(6), bases: newLRU(8), thumbs: newLRU(8),
		cullImgs: newLRU(2), sem: make(chan struct{}, max(2, runtime.NumCPU()/2)),
		rawState: map[string]string{}, rawBusy: map[string]bool{},
		rawQueue: make(chan *Photo, 8), rawQueueLow: make(chan *Photo, 8)}
	// The neutral the page settles on once the raw is decoded.
	s.rawState[ph.ID] = rawReady
	render := func(film string) (image.Image, error) {
		p := "{}"
		if film != "" {
			b, _ := json.Marshal(map[string]string{"film": film})
			p = string(b)
		}
		q := url.Values{"id": {ph.ID}, "w": {"240"}, "p": {p}}
		w := httptest.NewRecorder()
		s.handleRender(w, httptest.NewRequest("GET", "/api/render?"+q.Encode(), nil))
		if w.Code != 200 {
			return nil, fmt.Errorf("render %q: %d %s", film, w.Code, strings.TrimSpace(w.Body.String()))
		}
		return jpeg.Decode(w.Body)
	}
	neutral, err := render("")
	if err != nil {
		return nil, err
	}
	out := map[string]filmLook{}
	for _, film := range filmCheckFilms {
		img, err := render(film)
		if err != nil {
			return nil, err
		}
		if img.Bounds() != neutral.Bounds() {
			return nil, fmt.Errorf("%s: size differs from the neutral render", film)
		}
		out[film] = measureFilmLook(neutral, img)
	}
	return out, nil
}

// measureFilmLook compares a film render with the neutral one, pixel by pixel.
func measureFilmLook(neutral, film image.Image) filmLook {
	r := neutral.Bounds()
	var shifts, ls []float64
	var warm, green, clipped, total int
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			L0, a0, b0 := filmLab(neutral, x, y)
			L1, a1, b1 := filmLab(film, x, y)
			total++
			ls = append(ls, L1)
			cr, cg, cb, _ := film.At(x, y).RGBA()
			if max(cr, cg, cb)>>8 >= 250 {
				clipped++
			}
			c0, c1 := math.Hypot(a0, b0), math.Hypot(a1, b1)
			if c0 <= 15 || L0 <= 15 || L0 >= 90 || c1 <= 6 {
				continue
			}
			h0 := math.Mod(math.Atan2(b0, a0)*180/math.Pi+360, 360)
			h1 := math.Mod(math.Atan2(b1, a1)*180/math.Pi+360, 360)
			shifts = append(shifts, math.Mod(h1-h0+540, 360)-180)
			// Warm: red-orange to orange (skin, wood, tungsten walls).
			if h0 >= 30 && h0 <= 80 && c0 > 25 {
				warm++
				if h1 > 100 && h1 < 200 {
					green++
				}
			}
		}
	}
	median := func(v []float64) float64 {
		if len(v) == 0 {
			return 0
		}
		sort.Float64s(v)
		return math.Round(v[len(v)/2]*10) / 10
	}
	share := func(n, of int) float64 {
		if of == 0 {
			return 0
		}
		return math.Round(1000*float64(n)/float64(of)) / 10
	}
	return filmLook{Hue: median(shifts), Green: share(green, warm), Warm: warm, Clipped: share(clipped, total), L: median(ls)}
}

// filmLab is the CIELAB of an 8-bit sRGB pixel.
func filmLab(img image.Image, x, y int) (L, a, b float64) {
	cr, cg, cb, _ := img.At(x, y).RGBA()
	lin := func(v uint32) float64 {
		c := float64(v>>8) / 255
		if c <= 0.04045 {
			return c / 12.92
		}
		return math.Pow((c+0.055)/1.055, 2.4)
	}
	r, g, bl := lin(cr), lin(cg), lin(cb)
	f := func(t float64) float64 {
		if t > 0.008856 {
			return math.Cbrt(t)
		}
		return 7.787*t + 16.0/116
	}
	fx := f((0.4124*r + 0.3576*g + 0.1805*bl) / 0.95047)
	fy := f(0.2126*r + 0.7152*g + 0.0722*bl)
	fz := f((0.0193*r + 0.1192*g + 0.9505*bl) / 1.08883)
	return 116*fy - 16, 500 * (fx - fy), 200 * (fy - fz)
}
