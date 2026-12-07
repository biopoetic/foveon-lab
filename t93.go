//go:build research

package main

// oldbody-gap (TASK-93): where the SD9/SD10/SD14/SD15 gap to SPP comes from,
// and whether a per-photo exposure/white-balance estimator predicts it on a
// shoot the estimator has not seen. Research only; nothing here changes the
// app.
//
//	foveon-lab oldbody-gap [-photos DIR] [-dir CALIB] [-out zz-out/t93]
//
// The pairs are built as `fit-raw -go -diagnose` builds them: the native raw
// development (camera white balance + CAMF colour matrix, highlight clip, the
// app's default denoise, per-model exposure), turned and reduced to the SPP
// export's analysis frame. The ladder is tools/t86's, with every base fitted
// leave-one-SHOOT-out (a shoot is a folder, or capture times within a few
// hours).

import (
	"encoding/binary"
	"encoding/csv"
	"encoding/json"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"

	"github.com/biopoetic/foveon-lab/calib"
	"github.com/biopoetic/foveon-lab/render"
	"github.com/biopoetic/foveon-lab/x3f"
)

const (
	t93GapHours = 3.0
	t93TopW     = 1600
	t93NR       = 0.3
)

// s93 is one photo with its decode, metadata and measured rungs.
type s93 struct {
	ph     *Photo
	Name   string
	Path   string
	Export string
	Folder string
	Body   string
	Model  string
	Camera string
	Shoot  int
	ISO    float64
	Time   int64
	Rot    int

	PrevW, PrevH int

	WB        string
	LightSrc  int
	ExpComp   float64
	ExpNet    float64
	HasExpNet bool
	Aperture  float64
	Shutter   float64
	TempC     float64

	AutoGain, SunGain, CustGain [3]float64
	TempGain                    [3]float64
	AutoNeutral                 [3]float64
	SensorT, BoardT, CalT       float64
	CapExpComp                  float64

	Raw, SPP *render.Linear
	JPEG     *render.Linear

	R R93
	F map[string]float64
}

// rec93 is the serialisable part of s93 (no pixels).
type rec93 struct {
	Name         string             `json:"name"`
	Path         string             `json:"path"`
	Export       string             `json:"export"`
	Folder       string             `json:"folder"`
	Body         string             `json:"body"`
	Model        string             `json:"model"`
	Camera       string             `json:"camera"`
	Shoot        int                `json:"shoot"`
	ISO          float64            `json:"iso"`
	Time         int64              `json:"time"`
	Rot          int                `json:"rot"`
	PrevW        int                `json:"prevW"`
	PrevH        int                `json:"prevH"`
	WB           string             `json:"wb"`
	LightSrc     int                `json:"lightSrc"`
	ExpComp      float64            `json:"expComp"`
	ExpNet       float64            `json:"expNet"`
	HasExpNet    bool               `json:"hasExpNet"`
	Aperture     float64            `json:"aperture"`
	Shutter      float64            `json:"shutter"`
	TempC        float64            `json:"tempC"`
	AutoGain     [3]float64         `json:"autoGain"`
	SunGain      [3]float64         `json:"sunGain"`
	CustGain     [3]float64         `json:"custGain"`
	TempGain     [3]float64         `json:"tempGain"`
	AutoNeutral  [3]float64         `json:"autoNeutral"`
	SensorT      float64            `json:"sensorT"`
	BoardT       float64            `json:"boardT"`
	CalT         float64            `json:"calT"`
	CapExpComp   float64            `json:"capExpComp"`
	R            R93                `json:"rungs"`
	F            map[string]float64 `json:"features"`
	InSampleBase bool               `json:"inSampleBase"`
}

type fold93 struct {
	Body   string               `json:"body"`
	Shoot  int                  `json:"shoot"`
	Base   render.RawCorrection `json:"base"`
	Photos int                  `json:"photos"`
}

type measureFile93 struct {
	Photos []*rec93 `json:"photos"`
	Gap    float64  `json:"gap"`
	Mode   string   `json:"mode"`
}

var t93Bodies = map[string]bool{"SD9": true, "SD10": true, "SD14": true, "SD15": true}

func oldBodyGap93Command(desk string) {
	fs := flag.NewFlagSet("oldbody-gap", flag.ExitOnError)
	photosFlag := fs.String("photos", filepath.Join(desk, "foveon-samples"), "folders with the X3F files")
	calibFlag := fs.String("dir", filepath.Join(desk, "foveon-calibration"), "calibration folder (exports under its exports/)")
	outFlag := fs.String("out", filepath.Join("zz-out", "t93"), "output folder")
	only := fs.String("only", "", "only these bodies, comma separated (default all four)")
	gapH := fs.Float64("gap", t93GapHours, "a new shoot starts after this many hours")
	foldMode := fs.String("folds", "shoot", "shoot | photo (photo = the app's leave-one-photo-out, for a cross-check)")
	reuse := fs.Bool("reuse", false, "reuse measure.json and folds.json, skip decoding and the ladder")
	pictures := fs.Bool("pictures", true, "write the side-by-side crops")
	limit := fs.Int("limit", 0, "only the first N photos per body (development)")
	cacheFlag := fs.String("cache", "", "decode cache (default <out>/cache; empty string disables)")
	fs.Parse(os.Args[2:])

	out := *outFlag
	if err := os.MkdirAll(out, 0o755); err != nil {
		fatal93(err)
	}
	logf := func(format string, a ...any) { fmt.Fprintf(os.Stderr, format+"\n", a...) }
	cache := *cacheFlag
	if cache == "" {
		cache = filepath.Join(out, "cache")
	}
	want := map[string]bool{}
	if *only != "" {
		for _, b := range strings.Split(*only, ",") {
			want[strings.TrimSpace(b)] = true
		}
	} else {
		want = t93Bodies
	}

	samples, err := load93(*photosFlag, *calibFlag, cache, want, logf)
	if err != nil {
		fatal93(err)
	}
	if *limit > 0 {
		byBody := map[string]int{}
		var keep []*s93
		for _, s := range samples {
			if byBody[s.Body] < *limit {
				keep = append(keep, s)
				byBody[s.Body]++
			}
		}
		samples = keep
	}
	if len(samples) == 0 {
		fatal93(fmt.Errorf("no SD9/SD10/SD14/SD15 X3F with an A00 export under %s / %s", *photosFlag, *calibFlag))
	}
	assignShoots93(samples, int64(math.Round(*gapH*3600)), *foldMode)
	if *foldMode != "shoot" && *foldMode != "photo" {
		fatal93(fmt.Errorf("-folds must be shoot or photo"))
	}
	logf("%d photos, %d bodies, %d shoots", len(samples), countBodies93(samples), countShoots93(samples))

	measurePath := filepath.Join(out, "measure.json")
	foldsPath := filepath.Join(out, "folds-"+*foldMode+".json")
	if *gapH != t93GapHours {
		foldsPath = strings.TrimSuffix(foldsPath, ".json") + fmt.Sprintf("-g%.2f.json", *gapH)
	}
	var recs []*rec93
	var folds []fold93
	if *reuse {
		recs, err = loadMeasure93(measurePath)
		if err != nil {
			fatal93(fmt.Errorf("reuse: %w", err))
		}
		folds, err = loadFolds93(foldsPath)
		if err != nil {
			fatal93(fmt.Errorf("reuse: %w", err))
		}
		samples = rebuildSamples93(recs, samples)
		logf("reusing %s (%d photos, %d folds)", measurePath, len(recs), len(folds))
	} else {
		recs, folds, err = measureAll93(samples, out, cache, logf)
		if err != nil {
			fatal93(err)
		}
		if err := saveJSON93(measurePath, measureFile93{Photos: recs, Gap: *gapH, Mode: *foldMode}); err != nil {
			logf("measure cache: %v", err)
		}
		if err := saveJSON93(foldsPath, folds); err != nil {
			logf("fold cache: %v", err)
		}
		logf("wrote %s and %s", measurePath, foldsPath)
	}

	res, err := evaluate93(recs, folds, samples, out, cache, logf)
	if err != nil {
		fatal93(err)
	}
	if *pictures {
		if err := pictures93(res, samples, folds, out, cache, logf); err != nil {
			logf("pictures: %v", err)
		}
	}
	fmt.Printf("wrote %s, photos.csv, predictors.csv, gates.csv and pictures in %s\n", filepath.Join(out, "tables.md"), out)
}

func fatal93(err error) {
	fmt.Fprintln(os.Stderr, "oldbody-gap:", err)
	os.Exit(1)
}

// ---------- loading ----------

func load93(photosRoot, calibRoot, cache string, want map[string]bool, logf func(string, ...any)) ([]*s93, error) {
	exports := calib.ExportsAnywhere(calibRoot, "A00")
	if len(exports) == 0 {
		return nil, fmt.Errorf("no A00 exports under %s", calibRoot)
	}
	var out []*s93
	for _, ph := range scanPhotos([]string{photosRoot}, false) {
		if ph.Kind != "x3f" || ph.Unsupported != "" {
			continue
		}
		stem := strings.ToUpper(strings.TrimSuffix(ph.Name, filepath.Ext(ph.Name)))
		exp, ok := exports[stem]
		if !ok {
			continue
		}
		body := calibGroup(ph)
		if !want[body] {
			continue
		}
		s := &s93{
			ph: ph, Name: ph.Name, Path: ph.path, Export: exp, Folder: ph.Folder,
			Body: body, Camera: ph.Camera, Model: modelOf(ph), Rot: ph.Rotation,
			PrevW: ph.previewW, PrevH: ph.previewH, F: map[string]float64{},
		}
		if err := fillMeta93(s); err != nil {
			logf("  %s: %v (skipped)", ph.Name, err)
			continue
		}
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Body != out[j].Body {
			return out[i].Body < out[j].Body
		}
		if out[i].Time != out[j].Time {
			return out[i].Time < out[j].Time
		}
		return out[i].Name < out[j].Name
	})
	logf("found %d photos with an A00 export (%d exports)", len(out), len(exports))
	_ = cache
	return out, nil
}

func fillMeta93(s *s93) error {
	f, err := x3f.Open(s.Path)
	if err != nil {
		return err
	}
	c, err := f.CAMF()
	if err != nil {
		return err
	}
	s.WB = strings.TrimSpace(s.ph.props["WB_DESC"])
	if s.WB == "" {
		s.WB = "unrecorded"
	}
	s.ISO = photoISO(s.ph)
	s.Time = parseInt64(s.ph.props["TIME"])
	if s.Time == 0 {
		if st, err := os.Stat(s.Path); err == nil {
			s.Time = st.ModTime().Unix()
		}
	}
	s.ExpComp = parseFloat93(s.ph.props["EXPCOMP"])
	s.ExpNet = parseFloat93(s.ph.props["EXPNET"])
	_, s.HasExpNet = s.ph.props["EXPNET"]
	s.Aperture = parseFloat93(s.ph.props["AP_DESC"])
	if s.Aperture == 0 {
		s.Aperture = parseFloat93(s.ph.props["APERTURE"])
	}
	s.Shutter = parseFloat93(s.ph.props["EXPTIME"])
	if s.Shutter == 0 {
		s.Shutter = parseFloat93(s.ph.props["SHUTTER"])
	}
	s.TempC = parseFloat93(s.ph.props["IMAGERTEMP"])
	s.AutoGain = wbTransform93(c, "Auto")
	s.SunGain = wbTransform93(c, "Sunlight")
	s.CustGain = wbTransform93(c, "Custom")
	s.TempGain = matrix93(c, "TempGainFact")
	copySlice93(s.AutoNeutral[:], c.Matrices["AutoRGBNeutral"])
	s.SensorT = first93(c.Matrices["SensorTemperature"])
	s.BoardT = first93(c.Matrices["SensorBoardTemperature"])
	s.CalT = first93(c.Matrices["CalTemperature"])
	s.CapExpComp = first93(c.Matrices["CaptureExpComp"])
	// EXIF LightSource, if the preview has one.
	if f.Rotation != 0 {
		s.Rot = f.Rotation
	}
	return nil
}

func wbGain93(c *x3f.CAMF, name string) [3]float64 {
	n := c.Props["WhiteBalanceGains"][name]
	if n == "" {
		return [3]float64{}
	}
	return matrix93(c, n)
}

// wbTransform93 is the camera's per-illuminant gain triple as the app's
// development uses it. Unlike the TRUE-engine WhiteBalanceGains list (absent
// on SD9/SD10/SD14), CAMF.WBTransform also derives the gains from the
// illuminant and correction matrices of the older bodies; for Auto it folds
// in the camera's own AutoRGBNeutral. A body without that illuminant returns
// zero.
func wbTransform93(c *x3f.CAMF, name string) [3]float64 {
	g, _, err := c.WBTransform(name)
	if err != nil {
		return [3]float64{}
	}
	return g
}

func matrix93(c *x3f.CAMF, name string) [3]float64 {
	var g [3]float64
	v := c.Matrices[name]
	if len(v) != 3 {
		return g
	}
	copy(g[:], v)
	return g
}

func copySlice93(dst, src []float64) {
	for i := range dst {
		if i < len(src) {
			dst[i] = src[i]
		}
	}
}

func first93(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	return v[0]
}

func parseFloat93(s string) float64 {
	v, _ := strconv.ParseFloat(strings.TrimSpace(strings.TrimPrefix(s, "+")), 64)
	return v
}

func parseInt64(s string) int64 {
	v, _ := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	return v
}

func assignShoots93(ss []*s93, gap int64, mode string) {
	if mode == "photo" {
		for i := range ss {
			ss[i].Shoot = i
		}
		return
	}
	sort.Slice(ss, func(i, j int) bool {
		if ss[i].Body != ss[j].Body {
			return ss[i].Body < ss[j].Body
		}
		if ss[i].Time != ss[j].Time {
			return ss[i].Time < ss[j].Time
		}
		return ss[i].Name < ss[j].Name
	})
	shoot := 0
	for i, s := range ss {
		if i == 0 || s.Body != ss[i-1].Body || s.Time == 0 || ss[i-1].Time == 0 ||
			s.Time-ss[i-1].Time > gap {
			shoot++
		}
		s.Shoot = shoot
	}
}

func countBodies93(ss []*s93) int {
	m := map[string]bool{}
	for _, s := range ss {
		m[s.Body] = true
	}
	return len(m)
}

func countShoots93(ss []*s93) int {
	m := map[string]bool{}
	for _, s := range ss {
		m[fmt.Sprintf("%s/%d", s.Body, s.Shoot)] = true
	}
	return len(m)
}

func recOf93(s *s93) *rec93 {
	return &rec93{
		Name: s.Name, Path: s.Path, Export: s.Export, Folder: s.Folder, Body: s.Body,
		Model: s.Model, Camera: s.Camera, Shoot: s.Shoot, ISO: s.ISO, Time: s.Time, Rot: s.Rot,
		PrevW: s.PrevW, PrevH: s.PrevH, WB: s.WB, LightSrc: s.LightSrc,
		ExpComp: s.ExpComp, ExpNet: s.ExpNet, HasExpNet: s.HasExpNet, Aperture: s.Aperture,
		Shutter: s.Shutter, TempC: s.TempC, AutoGain: s.AutoGain, SunGain: s.SunGain,
		CustGain: s.CustGain, TempGain: s.TempGain, AutoNeutral: s.AutoNeutral,
		SensorT: s.SensorT, BoardT: s.BoardT, CalT: s.CalT, CapExpComp: s.CapExpComp,
		R: s.R, F: s.F,
	}
}

func sampleOf93(r *rec93) *s93 {
	ph := &Photo{
		Name: r.Name, Folder: r.Folder, path: r.Path, Kind: "x3f", Camera: r.Camera,
		Rotation: r.Rot, previewW: r.PrevW, previewH: r.PrevH,
		props: map[string]string{"CAMMODEL": r.Model, "ISO": fmt.Sprintf("%.0f", r.ISO)},
	}
	return &s93{
		ph: ph, Name: r.Name, Path: r.Path, Export: r.Export, Folder: r.Folder,
		Body: r.Body, Model: r.Model, Camera: r.Camera, Shoot: r.Shoot, ISO: r.ISO,
		Time: r.Time, Rot: r.Rot, PrevW: r.PrevW, PrevH: r.PrevH, WB: r.WB,
		LightSrc: r.LightSrc, ExpComp: r.ExpComp, ExpNet: r.ExpNet, HasExpNet: r.HasExpNet,
		Aperture: r.Aperture, Shutter: r.Shutter, TempC: r.TempC, AutoGain: r.AutoGain,
		SunGain: r.SunGain, CustGain: r.CustGain, TempGain: r.TempGain,
		AutoNeutral: r.AutoNeutral, SensorT: r.SensorT, BoardT: r.BoardT, CalT: r.CalT,
		CapExpComp: r.CapExpComp, R: r.R, F: r.F,
	}
}

// rebuildSamples93 keeps the freshly scanned Photo (for its header fields)
// where the name matches, else builds a stand-in from the record.
func rebuildSamples93(recs []*rec93, scanned []*s93) []*s93 {
	byName := map[string]*s93{}
	for _, s := range scanned {
		byName[s.Name] = s
	}
	out := make([]*s93, 0, len(recs))
	for _, r := range recs {
		if s := byName[r.Name]; s != nil {
			s.Shoot, s.R, s.F = r.Shoot, r.R, r.F
			out = append(out, s)
		} else {
			out = append(out, sampleOf93(r))
		}
	}
	return out
}

func loadMeasure93(path string) ([]*rec93, error) {
	var m measureFile93
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	return m.Photos, nil
}

func loadFolds93(path string) ([]fold93, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var f []fold93
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, err
	}
	return f, nil
}

func saveJSON93(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}

// ---------- decoding ----------

func loadRaw93(s *s93, cache string) error {
	if cache != "" {
		if l, ok := loadCache93(cache, s); ok {
			s.Raw = l
			return nil
		}
	}
	maxW := t93TopW
	if s.Rot == 90 || s.Rot == 270 {
		maxW = max(t93TopW, s.SPP.H)
	}
	l, err := goLinear(s.ph, maxW, t93NR)
	if err != nil {
		return err
	}
	if s.Rot != 0 {
		l = l.Rotate(s.Rot)
	}
	l = fitAspect(l.Downscale(s.SPP.W), s.SPP.W, s.SPP.H)
	s.Raw = l
	if cache != "" {
		saveCache93(cache, s)
	}
	return nil
}

func loadJPEG93(s *s93) {
	img, err := stillPreview(s.ph)
	if err != nil || img == nil {
		return
	}
	b := img.Bounds()
	if max(b.Dx(), b.Dy()) < 1000 {
		return // SD9/SD10 have only a small preview, not a witness
	}
	l := render.FromImage(img, calib.AnalysisW, 0)
	if (l.W > l.H) != (s.SPP.W > s.SPP.H) && (s.Rot == 90 || s.Rot == 270) {
		l = l.Rotate(s.Rot)
	}
	l = fitAspect(l, s.SPP.W, s.SPP.H)
	s.JPEG = l
}

func cachePath93(dir string, s *s93) string {
	st, err := os.Stat(s.Path)
	key := s.Name
	if err == nil {
		key = fmt.Sprintf("%d_%d_%x", st.Size(), st.ModTime().Unix(), fnv93(s.Path))
	}
	return filepath.Join(dir, "t93_"+s.Body+"_"+key+".f32")
}

func fnv93(str string) uint32 {
	var h uint32 = 2166136261
	for i := 0; i < len(str); i++ {
		h ^= uint32(str[i])
		h *= 16777619
	}
	return h
}

func loadCache93(dir string, s *s93) (*render.Linear, bool) {
	b, err := os.ReadFile(cachePath93(dir, s))
	if err != nil || len(b) < 20 || string(b[:4]) != "T93L" {
		return nil, false
	}
	bo := binary.LittleEndian
	w, h := int(bo.Uint32(b[4:])), int(bo.Uint32(b[8:]))
	n := w * h * 3
	if n <= 0 || 20+n*4 != len(b) {
		return nil, false
	}
	pix := make([]float32, n)
	for i := range pix {
		pix[i] = math.Float32frombits(bo.Uint32(b[20+i*4:]))
	}
	return &render.Linear{W: w, H: h, Pix: pix}, true
}

func saveCache93(dir string, s *s93) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	l := s.Raw
	b := make([]byte, 20+len(l.Pix)*4)
	copy(b, "T93L")
	bo := binary.LittleEndian
	bo.PutUint32(b[4:], uint32(l.W))
	bo.PutUint32(b[8:], uint32(l.H))
	for i, v := range l.Pix {
		bo.PutUint32(b[20+i*4:], math.Float32bits(v))
	}
	tmp := cachePath93(dir, s) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err == nil {
		os.Rename(tmp, cachePath93(dir, s))
	}
}

// ---------- the held-out folds ----------

func measureAll93(samples []*s93, out, cache string, logf func(string, ...any)) ([]*rec93, []fold93, error) {
	var recs []*rec93
	var folds []fold93
	for _, body := range bodiesInOrder93(samples) {
		var sub []*s93
		for _, s := range samples {
			if s.Body == body {
				sub = append(sub, s)
			}
		}
		logf("%s: %d photos, loading raw…", body, len(sub))
		for _, s := range sub {
			spp, err := calib.LoadLinear(s.Export)
			if err != nil {
				return nil, nil, fmt.Errorf("%s: %w", s.Name, err)
			}
			s.SPP = spp
			if err := loadRaw93(s, cache); err != nil {
				return nil, nil, fmt.Errorf("%s: %w", s.Name, err)
			}
			loadJPEG93(s)
		}
		// Folds: one fit per shoot on the other shoots of this body.
		shoots := shootsOf93(sub)
		baseOf := map[int]render.RawCorrection{}
		inSample := len(shoots) < 2
		if inSample {
			baseOf[shoots[0]] = calib.FitMapping(pairs93(sub))
			logf("  %s: one shoot; base is in-sample, no held-out number", body)
		} else {
			for i, sh := range shoots {
				var train []calib.RawPair
				for _, s := range sub {
					if s.Shoot != sh {
						train = append(train, rawPair93(s))
					}
				}
				baseOf[sh] = calib.FitMapping(train)
				if (i+1)%5 == 0 || i+1 == len(shoots) {
					logf("  %s: base %d/%d", body, i+1, len(shoots))
				}
			}
		}
		for _, sh := range shoots {
			f := fold93{Body: body, Shoot: sh, Base: baseOf[sh], Photos: 0}
			for _, s := range sub {
				if s.Shoot == sh {
					f.Photos++
				}
			}
			folds = append(folds, f)
		}
		for i, s := range sub {
			base := baseOf[s.Shoot]
			r, err := ladder93(s, base)
			if err != nil {
				return nil, nil, fmt.Errorf("%s: %w", s.Name, err)
			}
			s.R = r
			pred := applyCorrection93(&base, s.Raw)
			s.F = features93(s, pred)
			rec := recOf93(s)
			rec.InSampleBase = inSample
			recs = append(recs, rec)
			logf("  %s %d/%d %s base %.2f gains %.2f own %.2f", body, i+1, len(sub), s.Name, r.E0, r.EGains, r.EOwn)
		}
		// Free the body's pixels before the next body.
		for _, s := range sub {
			s.Raw, s.SPP, s.JPEG = nil, nil, nil
		}
		runtime.GC()
	}
	// Keep the records in a stable order for the tables.
	sort.Slice(recs, func(i, j int) bool {
		if recs[i].Body != recs[j].Body {
			return recs[i].Body < recs[j].Body
		}
		if recs[i].Time != recs[j].Time {
			return recs[i].Time < recs[j].Time
		}
		return recs[i].Name < recs[j].Name
	})
	return recs, folds, nil
}

func bodiesInOrder93(ss []*s93) []string {
	m := map[string]bool{}
	var out []string
	for _, s := range ss {
		if !m[s.Body] {
			m[s.Body] = true
			out = append(out, s.Body)
		}
	}
	sort.Strings(out)
	return out
}

func shootsOf93(ss []*s93) []int {
	m := map[int]bool{}
	var out []int
	for _, s := range ss {
		if !m[s.Shoot] {
			m[s.Shoot] = true
			out = append(out, s.Shoot)
		}
	}
	sort.Ints(out)
	return out
}

func pairs93(ss []*s93) []calib.RawPair {
	out := make([]calib.RawPair, 0, len(ss))
	for _, s := range ss {
		out = append(out, rawPair93(s))
	}
	return out
}

func rawPair93(s *s93) calib.RawPair {
	return calib.RawPair{Name: s.Name, Raw: s.Raw, SPP: s.SPP}
}

// ---------- pictures ----------

func pictures93(res *evalResult93, samples []*s93, folds []fold93, out, cache string, logf func(string, ...any)) error {
	// Choose four photos from different shoots: two SD14 (one sky), one SD10,
	// one SD9, each near its body's median base error.
	byBody := map[string][]*rec93{}
	for _, r := range res.Recs {
		byBody[r.Body] = append(byBody[r.Body], r)
	}
	picks := []*rec93{}
	if sd14 := byBody["SD14"]; len(sd14) > 0 {
		var sky []*rec93
		for _, r := range sd14 {
			if r.F["sky"] > 0.08 {
				sky = append(sky, r)
			}
		}
		if len(sky) > 0 {
			sort.Slice(sky, func(i, j int) bool { return sky[i].F["sky"] > sky[j].F["sky"] })
			picks = append(picks, sky[0])
		}
		picks = append(picks, medianPick93(sd14, picks))
	}
	for _, b := range []string{"SD10", "SD9"} {
		if xs := byBody[b]; len(xs) > 0 {
			picks = append(picks, medianPick93(xs, nil))
		}
	}
	byName := map[string]*s93{}
	for _, s := range samples {
		byName[s.Name] = s
	}
	foldOf := map[string]fold93{}
	for _, f := range folds {
		foldOf[fmt.Sprintf("%s/%d", f.Body, f.Shoot)] = f
	}
	for i, r := range picks {
		s := byName[r.Name]
		if s == nil {
			continue
		}
		if err := loadPixels93(s, cache); err != nil {
			logf("picture %s: %v", r.Name, err)
			continue
		}
		f := foldOf[fmt.Sprintf("%s/%d", r.Body, r.Shoot)]
		pred := applyCorrection93(&f.Base, s.Raw)
		lg := res.BestLG[r.Name]
		best := applyLGains93(pred, lg)
		em := errorMap93(best, s.SPP)
		x0, y0 := worstWindow93(em, s.SPP.W, s.SPP.H, 300, 220, 20)
		if r.F["sky"] > 0.10 {
			x0, y0 = skyWindow93(s.SPP, 300, 220, 20)
		}
		name := fmt.Sprintf("sbs_%d_%s_%s.png", i+1, strings.ToLower(r.Body), r.Name)
		if err := writePanels93(filepath.Join(out, name), s.SPP, pred, best, em, s.SPP.W, x0, y0, 300, 220, 2); err != nil {
			return err
		}
		logf("  picture %s", name)
	}
	return nil
}

func medianPick93(xs []*rec93, exclude []*rec93) *rec93 {
	skip := map[string]bool{}
	for _, e := range exclude {
		skip[e.Name] = true
	}
	var ys []*rec93
	for _, r := range xs {
		if !skip[r.Name] {
			ys = append(ys, r)
		}
	}
	sort.Slice(ys, func(i, j int) bool { return ys[i].R.E0 < ys[j].R.E0 })
	if len(ys) == 0 {
		return xs[0]
	}
	return ys[len(ys)/2]
}

func loadPixels93(s *s93, cache string) error {
	if s.SPP == nil {
		spp, err := calib.LoadLinear(s.Export)
		if err != nil {
			return err
		}
		s.SPP = spp
	}
	if s.Raw == nil {
		if err := loadRaw93(s, cache); err != nil {
			return err
		}
	}
	loadJPEG93(s)
	return nil
}

func worstWindow93(em []float64, w, h, ww, wh, step int) (int, int) {
	maxW, maxH := min(ww, w), min(wh, h)
	bestX, bestY, best := 0, 0, -1.0
	iw := w + 1
	ii := make([]float64, iw*(h+1))
	for y := 0; y < h; y++ {
		var row float64
		for x := 0; x < w; x++ {
			row += em[y*w+x]
			ii[(y+1)*iw+x+1] = ii[y*iw+x+1] + row
		}
	}
	for y := 0; y+maxH <= h; y += step {
		for x := 0; x+maxW <= w; x += step {
			s := ii[(y+maxH)*iw+x+maxW] - ii[y*iw+x+maxW] - ii[(y+maxH)*iw+x] + ii[y*iw+x]
			if s > best {
				best, bestX, bestY = s, x, y
			}
		}
	}
	return bestX, bestY
}

func writePanels93(path string, spp, base, best *render.Linear, em []float64, stride, x0, y0, w, h, scale int) error {
	pw, ph := w*scale, h*scale
	const gap = 4
	img := image.NewRGBA(image.Rect(0, 0, 3*pw+2*gap, ph))
	for i := range img.Pix {
		img.Pix[i] = 0xff
	}
	for py := 0; py < ph; py++ {
		for px := 0; px < pw; px++ {
			sx, sy := x0+px/scale, y0+py/scale
			if sx >= stride || sy >= len(em)/stride {
				continue
			}
			i := (sy*stride + sx) * 3
			set := func(panel int, c color.RGBA) {
				x := panel * (pw + gap)
				img.SetRGBA(x+px, py, c)
			}
			set(0, color.RGBA{to8_93(spp.Pix[i]), to8_93(spp.Pix[i+1]), to8_93(spp.Pix[i+2]), 0xff})
			set(1, color.RGBA{to8_93(base.Pix[i]), to8_93(base.Pix[i+1]), to8_93(base.Pix[i+2]), 0xff})
			set(2, color.RGBA{to8_93(best.Pix[i]), to8_93(best.Pix[i+1]), to8_93(best.Pix[i+2]), 0xff})
		}
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return png.Encode(f, img)
}

func to8_93(v float32) uint8 {
	return uint8(math.Max(0, math.Min(255, float64(render.ToSRGB(v))*255+0.5)))
}

// ---------- CSV ----------

func writePhotosCSV93(path string, recs []*rec93) {
	f, err := os.Create(path)
	if err != nil {
		return
	}
	defer f.Close()
	cw := csv.NewWriter(f)
	defer cw.Flush()
	hdr := []string{"photo", "body", "shoot", "folder", "iso", "wb", "time", "held", "insample",
		"G", "R-G", "B-G", "exp_gain", "e0", "eexp", "egains", "ematrix", "ecurves", "eown", "eown_calib",
		"low0", "detail0", "lowg", "detailg", "lowown", "detailown"}
	cw.Write(hdr)
	for _, r := range recs {
		row := []string{r.Name, r.Body, fmt.Sprintf("%d", r.Shoot), r.Folder, fmt.Sprintf("%.0f", r.ISO), r.WB,
			fmt.Sprintf("%d", r.Time), fmt.Sprintf("%t", !r.InSampleBase), fmt.Sprintf("%t", r.InSampleBase),
			fmt.Sprintf("%.4f", r.R.LG[0]), fmt.Sprintf("%.4f", r.R.LG[1]), fmt.Sprintf("%.4f", r.R.LG[2]),
			fmt.Sprintf("%.4f", r.R.ExpLG), fmt.Sprintf("%.3f", r.R.E0), fmt.Sprintf("%.3f", r.R.EExp),
			fmt.Sprintf("%.3f", r.R.EGains), fmt.Sprintf("%.3f", r.R.EMatrix), fmt.Sprintf("%.3f", r.R.ECurves),
			fmt.Sprintf("%.3f", r.R.EOwn), fmt.Sprintf("%.3f", r.R.EOwnCalib),
			fmt.Sprintf("%.3f", r.R.Low0), fmt.Sprintf("%.3f", r.R.Detail0),
			fmt.Sprintf("%.3f", r.R.LowGains), fmt.Sprintf("%.3f", r.R.DetailGains),
			fmt.Sprintf("%.3f", r.R.LowOwn), fmt.Sprintf("%.3f", r.R.DetailOwn)}
		cw.Write(row)
	}
}
