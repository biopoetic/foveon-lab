// Package preset reads and writes Sigma Photo Pro (SPP) custom-setting XML
// files (<Custom><Adj><Color><Setting>…).
package preset

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// MaxCurvePoints is the maximum number of control points per tone curve.
const MaxCurvePoints = 16

// CurvePt is one control point (x, y in [0, 1]) on a tone curve.
type CurvePt struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// CurvePoints is a comparable fixed-capacity tone-curve point list (so Params
// stays comparable with ==) that marshals/unmarshals as a JSON array.
type CurvePoints struct {
	N   int
	Pts [MaxCurvePoints]CurvePt
}

// CurvePointsFrom builds a CurvePoints value from pts (clamped to MaxCurvePoints).
func CurvePointsFrom(pts ...CurvePt) CurvePoints {
	var c CurvePoints
	if len(pts) > MaxCurvePoints {
		pts = pts[:MaxCurvePoints]
	}
	c.N = len(pts)
	copy(c.Pts[:], pts)
	return c
}

// Slice returns the active control points.
func (c CurvePoints) Slice() []CurvePt { return c.Pts[:c.N] }

func (c CurvePoints) MarshalJSON() ([]byte, error) {
	if c.N == 0 {
		return []byte("null"), nil
	}
	return json.Marshal(c.Pts[:c.N])
}

func (c *CurvePoints) UnmarshalJSON(b []byte) error {
	*c = CurvePoints{}
	if string(b) == "null" {
		return nil
	}
	var pts []CurvePt
	if err := json.Unmarshal(b, &pts); err != nil {
		return err
	}
	if len(pts) > MaxCurvePoints {
		return fmt.Errorf("curve has %d points, max %d", len(pts), MaxCurvePoints)
	}
	c.N = len(pts)
	copy(c.Pts[:], pts)
	return nil
}

// HSLAdjust holds 8-band per-hue Hue, Saturation and Luminance adjustments
// (Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta), each in [-1, 1].
// Fixed-size arrays keep Params comparable with ==.
type HSLAdjust struct {
	H [8]float64 `json:"h,omitzero"`
	S [8]float64 `json:"s,omitzero"`
	L [8]float64 `json:"l,omitzero"`
}

// IsZero reports whether all 24 HSL sliders are zero.
func (a HSLAdjust) IsZero() bool { return a == (HSLAdjust{}) }

// Params are the SPP adjustment values the preview emulates.
type Params struct {
	Exposure   float64 `json:"exposure"`
	Contrast   float64 `json:"contrast"`
	Blackness  float64 `json:"blackness"` // SPP "Shadow"
	Highlight  float64 `json:"highlight"`
	Saturation float64 `json:"saturation"`
	Sharpness  float64 `json:"sharpness"`
	FillLight  float64 `json:"fillLight"`
	R          float64 `json:"r"`
	G          float64 `json:"g"`
	B          float64 `json:"b"`
	// Stored and written back, but not emulated (meaning not documented).
	WhiteBalance int `json:"whiteBalance"`
	ColorTemp    int `json:"colorTemp"`
	ColorMode    int `json:"colorMode"`
	// Mono marks a black & white preset. SPP's XML has no such flag: preset
	// packs mark B&W with Saturation -1, which SPP actually renders as muted
	// colour; -2 is fully grey in SPP (checked by eye). So Mono is READ from
	// Saturation <= -1 and WRITTEN as -2. SPP's separate Monochrome mode
	// can't be used — SPP always opens photos in Color mode, whatever its
	// saved X3F_FilterMode says (tested).
	Mono bool `json:"mono"`
	// Monochrome (Foveon Lab only; not in SPP's XML): SPP's Monochrome tab.
	// These apply when Mono is on and no film is chosen; a film's own curve
	// and grain rule, so a film preset keeps the rendering it always had.
	//
	// MonoR/G/B are the Color Mixer: the share of the bottom (red), middle
	// (green) and top (blue) sensor layer that makes the grey, as SPP's
	// sliders do. They are normalised to sum 1, so SPP's Reset (.33/.33/.34)
	// and a pure B (.0/.0/1) both keep the white. MonoMixSet false means the
	// mixer is unset: the renderer uses the photo's own fresh-open mix from
	// its X3F header (task 55), never these three fields.
	MonoMixSet bool    `json:"monoMixSet,omitempty"`
	MonoR      float64 `json:"monoR,omitempty"`
	MonoG      float64 `json:"monoG,omitempty"`
	MonoB      float64 `json:"monoB,omitempty"`
	// MonoTone is one of SPP's nine toning presets ("" = B&W): "Red",
	// "Warm", "Sepia", "Green", "BlueGreen", "Blue", "Cold", "BluePurple",
	// "Purple". Each is a constant offset of the 8-bit sRGB channels,
	// measured from SPP's exports.
	MonoTone string `json:"monoTone,omitempty"`
	// MonoShadeRadius (0-1) and MonoShadeAmount (0 = off, 1 = full) are
	// SPP's Shading Effect: a radial darkening of the frame's edge.
	MonoShadeRadius float64 `json:"monoShadeRadius,omitempty"`
	MonoShadeAmount float64 `json:"monoShadeAmount,omitempty"`
	// MonoGrainSize and MonoGrainRough are SPP's Film Grain Size and
	// Roughness (0 = off). This is SPP's monochrome grain, kept apart from
	// the film library's grain below; a film turns this one off.
	MonoGrainSize  float64 `json:"monoGrainSize,omitempty"`
	MonoGrainRough float64 `json:"monoGrainRough,omitempty"`
	// Layer filter (Foveon Lab only; not in SPP's XML): a gain per sensor
	// layer in stops (0 = unchanged), applied to the camera's own layers
	// before its colour matrix, like a filter on the lens. In Monochrome
	// the grey is the layers' weighted sum (bottom heavy = a red filter;
	// top only = the cleanest layer).
	// Filter is a lens filter simulated on the sensor's modelled layer
	// sensitivities (render/layerfilters.json): "yellow", "deepyellow",
	// "orange", "red", "deepred", "yellowgreen", "green", "blue", "warm",
	// "cool"; "" = none.
	Filter      string  `json:"filter,omitempty"`
	LayerBottom float64 `json:"layerBottom"`
	LayerMiddle float64 `json:"layerMiddle"`
	LayerTop    float64 `json:"layerTop"`
	// Film (Foveon Lab only): Grain is a film's RMS granularity (the
	// published diffuse RMS density x 1000 through a 48 µm aperture; 0 =
	// none), FilmWidth the film frame's long side in mm (0 = 36, 35 mm
	// film), Halation 0-1 the light the film base reflects back into the
	// red-sensitive layer (0 = an anti-halation layer, 1 = none).
	Grain float64 `json:"grain,omitempty"`
	// GrainSet: Grain is a settled value (a film's own grain filled in, or
	// the slider's). A preset that names a film but has GrainSet false and
	// Grain 0 predates the grain model: the loader fills the film's grain
	// once and sets this. The renderer never fills it, so a slider at 0
	// really means no grain.
	GrainSet  bool    `json:"grainSet,omitempty"`
	FilmWidth float64 `json:"filmWidth,omitempty"`
	Halation  float64 `json:"halation,omitempty"`
	// NoGrain turns a named film's grain off for a render that isolates its
	// colour and tone (the Compare films tiles). It is not a user slider;
	// choosing a film otherwise turns its grain on.
	NoGrain bool `json:"noGrain,omitempty"`
	// Film names the library film: its grain, and for a black-and-white
	// film its spectral sensitivity and characteristic curve.
	Film string `json:"film,omitempty"`
	// Development of a film with a characteristic curve: Developer from
	// its data sheet ("" = the first), DevTime in minutes (0 = the
	// developer's standard time), Push in stops over the developer's EI
	// (for a colour negative: over its ISO, choosing the maker's published
	// push family).
	Developer string  `json:"developer,omitempty"`
	DevTime   float64 `json:"devTime,omitempty"`
	Push      float64 `json:"push,omitempty"`
	// Paper: a printing paper from the library, at Grade ("00", "0" … "5";
	// "" = 2). "" itself means a scan for a black-and-white film and the
	// first colour paper for a colour negative — the old behaviour, kept so
	// presets saved before the scan existed render as they did. "scan" asks
	// for a colour negative's scan explicitly.
	Paper string `json:"paper,omitempty"`
	Grade string `json:"grade,omitempty"`
	// CamMode (Foveon Lab only; not in SPP's XML): one of the camera's own
	// colour modes ("Vivid", "Neutral", "Portrait", "Landscape", "FCBlue";
	// "" or "Standard" = none), applied as Sigma's calibration defines it
	// (render/camf.go). SPP's preset ColorMode codes for these modes are not
	// known reliably, so an SPP copy of such a preset is Standard.
	CamMode string `json:"camMode,omitempty"`
	// The colour darkroom (a colour negative on colour paper): the
	// enlarger's colour head on top of the neutral filtration, Y/M/C in CC
	// units (density × 100), and the print exposure in stops.
	CCY      float64 `json:"ccY,omitempty"`
	CCM      float64 `json:"ccM,omitempty"`
	CCC      float64 `json:"ccC,omitempty"`
	PrintExp float64 `json:"printExp,omitempty"`
	// DIRCouplers (0-1) models chemical inter-image inhibition (Development
	// Inhibitor Releasing couplers) in colour negatives: a strongly exposed
	// layer restrains adjacent layers, deepening colour density and hue
	// separation while keeping neutral grey untouched. 0 = off.
	DIRCouplers float64 `json:"dirCouplers,omitempty"`
	// Density filters (Foveon Lab only; not in SPP's XML). ND names a
	// neutral-density filter from the library (render/brandfilters.json,
	// class "nd"): its stops are the product's density. A neutral filter
	// does not change colour — it costs exposure — so NDMetered chooses
	// which to show: false = the photographer opened up by the filter
	// factor (no pixel change), true = the same settings with the filter
	// on (darker by exactly its stops).
	ND        string `json:"nd,omitempty"`
	NDMetered bool   `json:"ndMetered,omitempty"`
	// GND names a graduated neutral-density filter (class "gnd"): the same
	// density, but across a gradient in the frame. GNDAngle rotates the
	// gradient (0° = dark at the top, the sky), GNDPos moves the transition
	// across the frame (-0.5 = the bottom edge, 0 = centred, +0.5 = the top
	// edge), GNDSoft is the transition's softness (0 = hard edge, 1 = the
	// whole frame).
	GND      string  `json:"gnd,omitempty"`
	GNDAngle float64 `json:"gndAngle,omitempty"`
	GNDPos   float64 `json:"gndPos,omitempty"`
	GNDSoft  float64 `json:"gndSoft,omitempty"`
	// MaxDetail (Foveon Lab only; not in SPP's XML): the [FL] Max Detail
	// preset is a raw-development mode, not a slider bundle. The server sets
	// this from the preset's name. The preset's own sliders are then the
	// user's adjustments ON TOP of the development and start at zero;
	// SPPFallback holds the SPP slider values the pack's entry carries, which
	// the mode's development already includes. The SPP hand-off writes the
	// fallback plus the user's adjustments, so a tuned mode still opens in
	// Sigma Photo Pro with a sensible approximation.
	MaxDetail bool `json:"maxDetail,omitempty"`
	// SPPDetail (Foveon Lab only; not in SPP's XML) scales the sharpening
	// Sigma Photo Pro applies to every raw development, which SPP gives no
	// control over: -1 = none, 0 = as SPP (the default), +1 = twice. SPP's
	// Merrill sharpening is strong (an unsharp mask of amount 2.7 at ISO 100)
	// and reads as harsh micro-contrast on portraits; this turns it down
	// without touching the Sharpness slider, which is a separate filter.
	SPPDetail float64 `json:"sppDetail,omitempty"`
	// ChromaSmooth (Foveon Lab only; not in SPP's XML) smooths the coarse
	// colour blotches of a high-ISO Foveon frame at render time, 0 (off, the
	// default) to 1. See render/chromasmooth.go.
	ChromaSmooth float64 `json:"chromaSmooth,omitempty"`
	// Creative grading & optical bloom (Foveon Lab only; not in SPP's XML).
	// All zero by default (exact no-op on existing presets and byte-pinned tests).
	WBTemp          float64 `json:"wbTemp,omitempty"`          // -1 (cool) .. +1 (warm)
	WBTint          float64 `json:"wbTint,omitempty"`          // -1 (green) .. +1 (magenta)
	Bloom           float64 `json:"bloom,omitempty"`           // 0..1 neutral optical highlight glow
	SplitShadowHue  float64 `json:"splitShadowHue,omitempty"`  // 0..360 deg
	SplitShadowSat  float64 `json:"splitShadowSat,omitempty"`  // 0..1
	SplitHighHue    float64 `json:"splitHighHue,omitempty"`    // 0..360 deg
	SplitHighSat    float64 `json:"splitHighSat,omitempty"`    // 0..1
	SplitBalance    float64 `json:"splitBalance,omitempty"`    // -1..+1
	VignetteAmount  float64 `json:"vignetteAmount,omitempty"`  // -1 (darken) .. +1 (brighten)
	VignetteMid     float64 `json:"vignetteMid,omitempty"`     // 0..1 (0 = default 0.5)
	// Interactive Tone Curves (master Luma + R, G, B), control points in [0, 1].
	CurveL CurvePoints `json:"curveL,omitzero"`
	CurveR CurvePoints `json:"curveR,omitzero"`
	CurveG CurvePoints `json:"curveG,omitzero"`
	CurveB CurvePoints `json:"curveB,omitzero"`
	// 8-band HSL Colour Editor (Red/Orange/Yellow/Green/Aqua/Blue/Purple/Magenta).
	HSL HSLAdjust `json:"hsl,omitzero"`
	// SPPFallback (Foveon Lab only; not in SPP's XML) is the mode's SPP
	// slider bundle, as above. Nil for an ordinary preset.
	SPPFallback *Params `json:"sppFallback,omitempty"`
}

const (
	// MonoSaturationRead: packs mark B&W presets with this saturation.
	MonoSaturationRead = -1
	// MonoSaturationWrite: fully desaturated in SPP's colour mode.
	MonoSaturationWrite = -2
)

// Neutral returns the do-nothing parameter set.
func Neutral() Params { return Params{R: 1, G: 1, B: 1, ColorMode: ModeStandard} }

// MonoToneNames are SPP's nine Monochrome toning presets, in SPP's order.
var MonoToneNames = []string{
	"Red", "Warm", "Sepia", "Green", "BlueGreen", "Blue", "Cold",
	"BluePurple", "Purple",
}

// monoToneOffset is each SPP toning preset's constant 8-bit sRGB offset,
// measured from the exports (task 50): the difference from the B&W base is
// the same at every tone band, so the preset is an offset, not a curve.
var monoToneOffset = map[string][3]float64{
	"Red":        {13, -6, -11},
	"Warm":       {7, -1, -17},
	"Sepia":      {11, -2, -22},
	"Green":      {-8, 6, -11},
	"BlueGreen":  {-11, 5, -1},
	"Blue":       {-12, 2, 18},
	"Cold":       {-7, 1, 12},
	"BluePurple": {4, -5, 9},
	"Purple":     {6, -5, 4},
}

// MonoToneOffset returns a toning preset's 8-bit sRGB offsets and whether
// name is one of SPP's presets.
func MonoToneOffset(name string) ([3]float64, bool) {
	v, ok := monoToneOffset[name]
	return v, ok
}

// SPP colour-mode codes as used in the preset files. The mapping was inferred
// from the pack's own documentation (Gold200 = Portrait = 6, Velvia =
// Landscape = 7, Provia/Ultramax = Standard = 4); other codes are unknown.
const (
	ModeStandard  = 4
	ModePortrait  = 6
	ModeLandscape = 7
)

// ModeName names a colour-mode code.
func ModeName(m int) string {
	switch m {
	case ModeStandard:
		return "Standard"
	case ModePortrait:
		return "Portrait"
	case ModeLandscape:
		return "Landscape"
	}
	return fmt.Sprintf("Unknown (%d)", m)
}

// Preset is one named SPP setting.
type Preset struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Group   string `json:"group"`  // first [TAG] of the name, e.g. SLIDE
	Camera  string `json:"camera"` // SD1, SD15 or "" (any)
	Source  string `json:"source"` // file path relative to the presets root
	Section string `json:"section"`
	Params  Params `json:"params"`
	Dupes   int    `json:"dupes"` // identical copies found in other files
	// Film: the library film the preset's name imitates with SPP settings
	// (render.FilmFor), "" if none.
	Film string `json:"film,omitempty"`
}

type xmlCustom struct {
	Adj struct {
		Color struct {
			Settings []xmlSetting `xml:"Setting"`
		} `xml:"Color"`
		BW struct {
			Settings []xmlSetting `xml:"Setting"`
		} `xml:"BW"`
	} `xml:"Adj"`
}

type xmlSetting struct {
	Fields []xmlField `xml:",any"`
}

type xmlField struct {
	XMLName xml.Name
	Value   string `xml:",chardata"`
}

// num parses SPP numbers, which use the Windows locale decimal separator
// (a comma on many European systems).
func num(s string) (float64, bool) {
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", "."))
	v, err := strconv.ParseFloat(s, 64)
	return v, err == nil
}

// ParseFile reads one SPP XML file.
func ParseFile(path string) ([]Preset, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(data)
}

// Parse decodes SPP XML bytes into presets (without ID/Source set).
func Parse(data []byte) ([]Preset, error) {
	if !utf8.Valid(data) {
		// Older tools wrote ANSI (Windows-1252); treat as Latin-1.
		r := make([]rune, len(data))
		for i, c := range data {
			r[i] = rune(c)
		}
		data = []byte(string(r))
	}
	var c xmlCustom
	if err := xml.Unmarshal(data, &c); err != nil {
		return nil, err
	}
	var out []Preset
	add := func(section string, ss []xmlSetting) {
		for _, s := range ss {
			p := Preset{Section: section, Params: Neutral()}
			for _, f := range s.Fields {
				v, ok := num(f.Value)
				switch f.XMLName.Local {
				case "Name":
					p.Name = strings.TrimSpace(f.Value)
					continue
				}
				if !ok {
					continue
				}
				pp := &p.Params
				switch f.XMLName.Local {
				case "Exposure":
					pp.Exposure = v
				case "Contrast":
					pp.Contrast = v
				case "Blackness":
					pp.Blackness = v
				case "Highlight":
					pp.Highlight = v
				case "Saturation":
					pp.Saturation = v
				case "Sharpness":
					pp.Sharpness = v
				case "FillLight":
					pp.FillLight = v
				case "ColorAdjustR":
					pp.R = v
				case "ColorAdjustG":
					pp.G = v
				case "ColorAdjustB":
					pp.B = v
				case "WhiteBalance":
					pp.WhiteBalance = int(v)
				case "ColorTemp":
					pp.ColorTemp = int(v)
				case "ColorMode":
					pp.ColorMode = int(v)
				}
			}
			p.Params.Mono = section == "BW" || p.Params.Saturation <= MonoSaturationRead
			if p.Name != "" {
				out = append(out, p)
			}
		}
	}
	add("Color", c.Adj.Color.Settings)
	add("BW", c.Adj.BW.Settings)
	return out, nil
}

var (
	reSD15  = regexp.MustCompile(`(?i)(^|[^a-z0-9])SD15([^0-9]|$)`)
	reSD1   = regexp.MustCompile(`(?i)(^|[^a-z0-9])SD1([^0-9]|$)`)
	reGroup = regexp.MustCompile(`\[([^\]]+)\]`)
)

// cameraOf tags a preset SD1 / SD15 from its name, else from its file name.
func cameraOf(name, file string) string {
	for _, s := range []string{name, filepath.Base(file)} {
		if reSD15.MatchString(s) {
			return "SD15"
		}
		if reSD1.MatchString(s) {
			return "SD1"
		}
	}
	return ""
}

func groupOf(name string) string {
	for _, m := range reGroup.FindAllStringSubmatch(name, -1) {
		g := strings.ToUpper(strings.TrimSpace(m[1]))
		if g != "SD1" && g != "SD15" {
			return g
		}
	}
	return "OTHER"
}

// Source is one place presets come from.
type Source struct {
	Label string // shown before the file name, e.g. "Built-in" or "SPP"
	FS    fs.FS
	// Match picks the files to read (default: every *.xml).
	Match func(path string) bool
	// Skip drops presets by name (e.g. ones Foveon Lab itself wrote).
	Skip func(name string) bool
	// Merge adds fields SPP's XML cannot carry, after the XML is parsed and
	// before presets are de-duplicated (so two looks that differ only in
	// such a field stay two presets). p.Source is already set.
	Merge func(*Preset)
}

// LoadDir loads every *.xml under root.
func LoadDir(root string) ([]Preset, []error) {
	return Load(Source{FS: os.DirFS(root)})
}

// Load reads the sources in order. A preset identical to one already loaded
// (same name and values) is kept once, with Dupes counting copies; one with
// the same values from an EARLIER source under another name is dropped too,
// so a renamed copy of the same pack doesn't show twice.
func Load(sources ...Source) ([]Preset, []error) {
	var out []Preset
	var errs []error
	seen := map[string]int{}       // name|params → index
	seenParams := map[string]int{} // params → source number
	for si, src := range sources {
		if src.FS == nil {
			continue
		}
		var files []string
		fs.WalkDir(src.FS, ".", func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != "." && strings.HasPrefix(d.Name(), ".") {
					return fs.SkipDir
				}
				return nil
			}
			ok := strings.EqualFold(path.Ext(p), ".xml")
			if src.Match != nil {
				ok = src.Match(p)
			}
			if ok {
				files = append(files, p)
			}
			return nil
		})
		sort.Strings(files)
		for _, f := range files {
			data, err := fs.ReadFile(src.FS, f)
			var ps []Preset
			if err == nil {
				ps, err = Parse(data)
			}
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: %w", path.Join(src.Label, f), err))
				continue
			}
			rel := path.Join(src.Label, f)
			for _, p := range ps {
				if src.Skip != nil && src.Skip(p.Name) {
					continue
				}
				// The camera is part of the identity: the same values in the
				// SD1 and the SD15 pack are two presets, not a renamed copy
				// (the [FL] Max Detail entry is deliberately identical in
				// both).
				p.Camera = cameraOf(p.Name, f)
				p.Source = rel
				if src.Merge != nil {
					src.Merge(&p)
				}
				pkey := fmt.Sprintf("%+v|%s", p.Params, p.Camera)
				key := p.Name + "|" + pkey
				if i, ok := seen[key]; ok {
					out[i].Dupes++
					continue
				}
				if s0, ok := seenParams[pkey]; ok && s0 < si {
					continue
				}
				p.Source = rel
				p.Group = groupOf(p.Name)
				h := sha1.Sum([]byte(p.Source + "\x00" + key))
				p.ID = hex.EncodeToString(h[:6])
				seen[key] = len(out)
				if _, ok := seenParams[pkey]; !ok {
					seenParams[pkey] = si
				}
				out = append(out, p)
			}
		}
	}
	return out, errs
}

// XMLSaturation is the saturation to give SPP: a Mono preset is written as
// MonoSaturationWrite, so it is truly black & white in SPP and still reads
// back as Mono.
func XMLSaturation(p Params) float64 {
	if p.Mono && p.Saturation > MonoSaturationWrite {
		return MonoSaturationWrite
	}
	return p.Saturation
}

// FormatNumber writes a value the way SPP does on a comma-decimal locale.
func FormatNumber(v float64) string { return fmtNum(v) }

func fmtNum(v float64) string {
	s := strconv.FormatFloat(v, 'f', 2, 64)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if s == "-0" || s == "" {
		s = "0"
	}
	return strings.ReplaceAll(s, ".", ",")
}

// SettingXML renders one <Setting> block with the core SPP fields.
func SettingXML(name string, p Params) string {
	var b strings.Builder
	var esc strings.Builder
	xml.EscapeText(&esc, []byte(name))
	fmt.Fprintf(&b, "      <Setting>\n        <Name>%s</Name>\n", esc.String())
	row := func(tag, v string) { fmt.Fprintf(&b, "        <%s>%s</%s>\n", tag, v, tag) }
	row("Blackness", fmtNum(p.Blackness))
	row("Contrast", fmtNum(p.Contrast))
	row("Exposure", fmtNum(p.Exposure))
	row("Highlight", fmtNum(p.Highlight))
	row("Saturation", fmtNum(XMLSaturation(p)))
	row("Sharpness", fmtNum(p.Sharpness))
	row("FillLight", fmtNum(p.FillLight))
	row("ColorAdjustR", fmtNum(p.R))
	row("ColorAdjustG", fmtNum(p.G))
	row("ColorAdjustB", fmtNum(p.B))
	row("WhiteBalance", strconv.Itoa(p.WhiteBalance))
	row("ColorTemp", strconv.Itoa(p.ColorTemp))
	row("ColorMode", strconv.Itoa(p.ColorMode))
	b.WriteString("      </Setting>\n")
	return b.String()
}

// FileXML renders a complete, importable SPP XML file.
func FileXML(settings ...string) string {
	return "<?xml version=\"1.0\"?>\n<Custom>\n  <Adj>\n    <Color>\n" +
		strings.Join(settings, "") + "    </Color>\n    <BW />\n  </Adj>\n</Custom>\n"
}

// Append adds a setting to an SPP XML file, creating the file if needed.
// A setting with the same name is replaced rather than duplicated.
func Append(path, name string, p Params) error {
	block := SettingXML(name, p)
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return os.WriteFile(path, []byte(FileXML(block)), 0o644)
	}
	if err != nil {
		return err
	}
	existing, err := Parse(data)
	if err != nil {
		return fmt.Errorf("%s is not valid SPP XML: %w", filepath.Base(path), err)
	}
	var blocks []string
	for _, e := range existing {
		if e.Section == "Color" && e.Name != name {
			blocks = append(blocks, SettingXML(e.Name, e.Params))
		}
	}
	blocks = append(blocks, block)
	return os.WriteFile(path, []byte(FileXML(blocks...)), 0o644)
}
