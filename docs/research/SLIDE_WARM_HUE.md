# Slide Films Turning Warm Indoor Scenes Olive (SD15)

**Date:** 2026-12-31
**Branch:** `fix/slide-warm-hue`

## 1. Problem

In the Looks grid, every modelled colour slide stock turned warm indoor tungsten-lit SD15 scenes (`SDIM1246`–`SDIM1262`, WB Auto) olive/yellow-green and ~8 L* darker than the neutral render:

- `SDIM1259` (portrait, warm skin): Neutral `55.8° (a* +35.2)` → E100G `105.1° (+49.3°, a* -9.4)`
- `SDIM1248` (cream wall + bookcase): Neutral `88.8° (a* +0.4)` → E100G `122.5° (+33.6°, a* -17.4)`
- `SDIM1256` (yellow wall): Neutral `89.9° (a* +0.1)` → E100G `112.2° (+22.3°, a* -16.0)`
- Even near-neutral/cool SD15 frames (`SDIM1260`, `SDIM1261`, `SDIM1262`, neutral `a*` `-1.7..-0.1`) shifted to `a* = -11.4..-14.9` (visibly green).

Merrill daylight photos (`DP1MFAR2I100`, `DP1MPINE`, `_P3M9383`) did not exhibit this olive cast.

## 2. Root Cause (Measured)

Inspecting the intermediate pipeline stages on `SDIM1259`, `SDIM1248`, `SDIM1256`, and `DP1MFAR2I100` revealed that the olive cast is **already present in SD15's raw decode before any film model runs**:

| Photo | `CC * rawlayers` (NO `RawBase`) | With `RawBase` (Neutral) | E100G on `rawlayers` | E100G on `CC*layers` (sRGB) | E100G on `RawBase` (sRGB) |
|---|---|---|---|---|---|
| `SDIM1259` (SD15) | `H=104.0°, a*=-6.1, L=32.1` | `H=69.2°, a*=+18.1, L=42.6` | `H=110.9°, a*=-11.8` | `H=100.6°, a*=-6.4` | `H=67.6°, a*=+23.3` |
| `SDIM1248` (SD15) | `H=111.1°, a*=-6.9, L=37.6` | `H=70.8°, a*=+11.8, L=53.4` | `H=109.7°, a*=-14.8` | `H=107.5°, a*=-10.2` | `H=80.5°, a*=+9.6` |
| `SDIM1256` (SD15) | `H=110.7°, a*=-12.2, L=56.8` | `H=89.0°, a*=+1.0, L=82.8` | `H=112.7°, a*=-15.7` | `H=107.5°, a*=-17.5` | `H=104.4°, a*=-18.9` (clipped) |
| `DP1MFAR2I100` (DPM) | `H=277.5°, a*=+1.9, L=22.8` | `H=279.0°, a*=+4.6, L=32.2` | `H=291.9°, a*=+13.9` | `H=286.2°, a*=+6.6` | `H=290.5°, a*=+18.9` |

Evaluating `RawBaseFor(family, "Auto").Pixel(sensorGrey, sensorGrey, sensorGrey)` (`sensorGrey = 10/78 = 0.1282`) across all 8 camera families explains why this is specific to SD15 (and DP):

| Family | `RawBase(0.128, 0.128, 0.128)` linear RGB | CIELAB `a*` | CIELAB `b*` | `R / G` |
|---|---|---|---|---|
| **SD15** | `(0.5100, 0.2158, 0.4121)` | **`+30.5`** | `-13.6` | **`2.36×`** |
| **DP** | `(0.2738, 0.1594, 0.2347)` | **`+16.3`** | `-7.2` | **`1.72×`** |
| SD14 | `(0.1581, 0.1370, 0.1436)` | `+3.3` | `-0.3` | `1.15×` |
| SD1 | `(0.3279, 0.3128, 0.3306)` | `+1.9` | `-1.6` | `1.05×` |
| SD9 | `(0.2197, 0.2322, 0.2573)` | `+0.1` | `-3.9` | `0.95×` |
| Quattro | `(0.2829, 0.2849, 0.2867)` | `-0.1` | `-0.3` | `0.99×` |
| DPM | `(0.3868, 0.3851, 0.3750)` | `-0.3` | `+1.1` | `1.00×` |
| SD10 | `(0.2034, 0.1833, 0.1373)` | `-0.5` | `+9.1` | `1.11×` |

- On **Neutral** (`raw` mode), `accurate.go` applies `RawBaseFor("SD15")`, whose `+30.5 a*` magenta correction cancels the SD15 raw decoder's intrinsic `-30.5 a*` green bias and lifts mid-grey to SPP's level.
- On **colour slide films**, `layersSource` (`accurate.go`) routed SD15 X3Fs to `rawlayers:film`, which **skips `RawBaseFor("SD15")` completely**. Every slide film — and even the earlier experiment exposing an `sRGB`-fitted film from `CC * rawlayers` without `RawBase` — therefore received an uncorrected, green-casted, ~1-stop-dark input.

### Other Hypotheses Checked

1. **Root-polynomial layer map (`fitLayerMap`, `rpFeatures`):** On Foveon's overlapping silicon layers, unregularized cross-terms (`√rg, √gb, √rb`) do grow large (`±20..±48`) and can invert extreme synthetic warm layer ratios `(0.8, 0.5, 0.05)` to olive/blue. Adding ridge regularization fixed synthetic patches, but did **not** fix SD15 because SD15's input was already `a* = -6..-12` before `fitLayerMap` ran — and changing `fitLayerMap` would alter Merrill daylight renders and negatives, violating the byte-pinning constraint.
2. **Double-curving / highlight clipping on `SDIM1256`:** Feeding `RawBase` directly into the `sRGB`-fitted slide film lifted mid-grey from `0.18` to `Y(RawBase(10/78)) = 0.293` (+0.70 EV), clipping both R and G on bright yellow walls (`SDIM1256`) to `(255, 255, 105)` (`H = 104.7°, a* = -18.2`). Scaling the linear input by `0.18 / Y(RawBase(10/78)) = 0.614` aligns mid-grey with `sourceGrey("sRGB") = 0.18` and prevents highlight clipping (`SDIM1256`: `H = 94.8°`, `dH = +6.1°`).
3. **Status A registration & 33³ LUT:** Verified with `TestSlideRegistrationPinned`, `TestSlideDyeNeutralGPU` (max 0–1 level CPU/GPU), and `TestSlideViewingGPU` (max 0 level CPU/GPU). Not the cause of the SD15 olive cast.

## 3. Fix

1. **`render.RawBaseSlideScale(family, wb)`** (`render/rawbase.go`): Evaluates `RawBaseFor(family, wb).Pixel(sensorGrey, sensorGrey, sensorGrey)`. When `|a*| > 10` (cleanly separating SD15 `+30.5` and DP `+16.3` from all other families at `≤ 3.3`), returns `scale = 0.18 / Y, true`.
2. **`render.Compensation.FilmScale`** (`render/render.go`): When `GenericFilm` is set, scales the diagonal of `op.cfInv` by `FilmScale` (default `1`). Because `render/gpu.go` passes `r.ColorFilm.Inv = op.cfInv` directly to `web/gpu.js`, **CPU and GPU are identical with zero shader changes**.
3. **`rawBaseSlideScale` in `accurate.go`, `main.go`, `exportsource.go`**: For colour slide films (not negatives, scans, or IR looks) on bodies where `RawBaseSlideScale` triggers, `layersSource` returns `false` so previews, GPU renders, 100% zoom, and exports all use the photo's `RawBase`-corrected linear sRGB base with `GenericFilm = true` and `FilmScale = sc` (applied on `raw`/`rawwb:` sources; embedded JPEG previews already sit at display mid-grey).

## 4. Before / After Measurements (`/api/render?w=300&fmt=bmp`, isolated profile)

Median CIELAB hue (deg, coloured pixels `C* > 10`), hue delta vs Neutral, and median `a*`:

### Before (`main` at `v0.6.0`)

| Photo | Neutral (`H / a* / L*`) | E100G | Velvia 50 | Provia 100F | Kodachrome 64 | EPP | E100VS |
|---|---|---|---|---|---|---|---|
| `DP1MFAR2I100` | `283.8° a+7.4 L31.7` | `291.8 (+8.0) a+12.9` | `289.5 (+5.7) a+11.3` | `289.0 (+5.2) a+10.8` | `288.2 (+4.4) a+8.7` | `294.0 (+10.2) a+15.6` | `296.7 (+12.9) a+18.6` |
| `DP1MPINE` | `277.2° a+2.9 L33.6` | `287.4 (+10.1) a+12.8` | `284.4 (+7.1) a+10.2` | `288.5 (+11.3) a+14.4` | `281.7 (+4.4) a+6.6` | `286.3 (+9.1) a+13.3` | `288.9 (+11.7) a+16.1` |
| `_P3M9383` | `118.7° a-0.7 L56.0` | `106.0 (-12.7) a-4.5` | `98.4 (-20.3) a-3.3` | `104.4 (-14.4) a-2.3` | `102.9 (-15.8) a-3.7` | `113.2 (-5.5) a-5.8` | `108.3 (-10.4) a-4.6` |
| `SDIM1246` | `138.4° a-7.0 L43.9` | `139.6 (+1.2) a-16.1` | `131.3 (-7.2) a-13.6` | `136.8 (-1.6) a-13.6` | `130.9 (-7.6) a-13.9` | `142.6 (+4.2) a-17.5` | `135.9 (-2.6) a-16.8` |
| `SDIM1247` | `96.8° a-1.8 L27.9` | `129.7 (+32.9) a-11.5` | `120.4 (+23.6) a-8.8` | `125.3 (+28.5) a-9.6` | `121.2 (+24.4) a-9.8` | `131.3 (+34.5) a-13.3` | `126.2 (+29.3) a-12.8` |
| `SDIM1248` | `88.8° a+0.4 L56.7` | `122.5 (+33.6) a-17.4` | `112.6 (+23.8) a-12.0` | `118.4 (+29.5) a-14.7` | `116.4 (+27.6) a-15.2` | `125.2 (+36.4) a-22.0` | `120.4 (+31.6) a-18.8` |
| `SDIM1249` | `58.7° a+18.3 L26.7` | `110.6 (+51.8) a-8.4` | `102.4 (+43.7) a-5.5` | `108.2 (+49.4) a-6.7` | `107.0 (+48.2) a-6.4` | `116.8 (+58.1) a-11.3` | `111.2 (+52.4) a-9.9` |
| `SDIM1250` | `80.6° a+8.0 L55.7` | `111.7 (+31.0) a-12.4` | `106.5 (+25.9) a-9.3` | `110.4 (+29.8) a-11.0` | `109.8 (+29.2) a-10.9` | `118.1 (+37.4) a-17.2` | `112.7 (+32.1) a-14.8` |
| `SDIM1251` | `59.6° a+8.0 L9.2` | `120.4 (+60.8) a-9.1` | `113.7 (+54.1) a-7.9` | `117.5 (+57.8) a-8.4` | `115.1 (+55.5) a-8.5` | `127.2 (+67.6) a-11.8` | `121.4 (+61.7) a-11.2` |
| `SDIM1252` | `59.0° a+12.1 L19.7` | `112.3 (+53.3) a-5.6` | `102.6 (+43.6) a-3.4` | `107.4 (+48.4) a-4.2` | `109.4 (+50.3) a-5.0` | `122.7 (+63.7) a-8.6` | `115.9 (+56.9) a-7.7` |
| `SDIM1253` | `77.1° a+14.1 L73.4` | `111.6 (+34.5) a-14.0` | `107.3 (+30.2) a-11.1` | `110.1 (+33.0) a-13.2` | `109.6 (+32.5) a-13.5` | `118.3 (+41.2) a-19.4` | `112.9 (+35.8) a-17.2` |
| `SDIM1254` | `61.3° a+20.9 L33.5` | `95.8 (+34.5) a-2.7` | `90.9 (+29.7) a-0.4` | `95.2 (+34.0) a-2.5` | `95.8 (+34.5) a-2.4` | `103.8 (+42.5) a-6.7` | `99.3 (+38.0) a-4.8` |
| `SDIM1255` | `65.0° a+18.4 L28.3` | `102.5 (+37.5) a-6.8` | `96.8 (+31.8) a-3.7` | `101.9 (+36.9) a-5.7` | `100.6 (+35.7) a-5.1` | `109.7 (+44.7) a-10.3` | `104.4 (+39.4) a-8.3` |
| `SDIM1256` | `89.9° a+0.1 L85.1` | `112.2 (+22.3) a-16.0` | `108.7 (+18.8) a-13.1` | `111.1 (+21.2) a-15.3` | `110.0 (+20.1) a-15.2` | `118.4 (+28.5) a-21.8` | `113.4 (+23.5) a-19.7` |
| `SDIM1257` | `73.8° a+10.3 L39.3` | `108.8 (+35.0) a-8.6` | `103.1 (+29.3) a-6.4` | `106.6 (+32.8) a-8.1` | `106.0 (+32.2) a-7.1` | `117.4 (+43.6) a-13.2` | `112.0 (+38.2) a-11.7` |
| `SDIM1258` | `277.9° a+1.6 L1.2` | `177.8 (-100.1) a-12.1` | `165.1 (-112.7) a-10.7` | `157.3 (-120.6) a-9.8` | `141.8 (-136.1) a-10.1` | `181.7 (-96.2) a-11.9` | `173.7 (-104.1) a-12.5` |
| `SDIM1259` | `55.8° a+35.2 L45.0` | `105.1 (+49.3) a-9.4` | `100.3 (+44.5) a-6.7` | `104.3 (+48.5) a-8.4` | `103.9 (+48.0) a-8.4` | `112.3 (+56.4) a-14.7` | `107.2 (+51.4) a-12.1` |
| `SDIM1260` | `245.1° a-1.7 L34.0` | `169.2 (-75.9) a-14.9` | `169.4 (-75.7) a-13.2` | `174.4 (-70.7) a-12.1` | `156.4 (-88.7) a-14.0` | `175.2 (-69.9) a-16.0` | `165.9 (-79.2) a-15.2` |
| `SDIM1261` | `110.4° a-0.8 L51.6` | `177.6 (+67.2) a-11.6` | `182.0 (+71.6) a-11.2` | `190.7 (+80.3) a-10.1` | `157.7 (+47.3) a-12.3` | `185.2 (+74.8) a-13.5` | `173.6 (+63.3) a-13.0` |
| `SDIM1262` | `87.5° a-0.1 L46.6` | `143.2 (+55.6) a-11.4` | `132.4 (+44.9) a-10.3` | `140.0 (+52.4) a-9.3` | `132.4 (+44.8) a-11.2` | `148.5 (+61.0) a-12.7` | `140.9 (+53.4) a-12.4` |

### After (`fix/slide-warm-hue`)

| Photo | Neutral (`H / a* / L*`) | E100G | Velvia 50 | Provia 100F | Kodachrome 64 | EPP | E100VS |
|---|---|---|---|---|---|---|---|
| `DP1MFAR2I100` | `283.8° a+7.4 L31.7` | `291.8 (+8.0) a+12.9` | `289.5 (+5.7) a+11.3` | `289.0 (+5.2) a+10.8` | `288.2 (+4.4) a+8.7` | `294.0 (+10.2) a+15.6` | `296.7 (+12.9) a+18.6` |
| `DP1MPINE` | `277.2° a+2.9 L33.6` | `287.4 (+10.1) a+12.8` | `284.4 (+7.1) a+10.2` | `288.5 (+11.3) a+14.4` | `281.7 (+4.4) a+6.6` | `286.3 (+9.1) a+13.3` | `288.9 (+11.7) a+16.1` |
| `_P3M9383` | `118.7° a-0.7 L56.0` | `106.0 (-12.7) a-4.5` | `98.4 (-20.3) a-3.3` | `104.4 (-14.4) a-2.3` | `102.9 (-15.8) a-3.7` | `113.2 (-5.5) a-5.8` | `108.3 (-10.4) a-4.6` |
| `SDIM1246` | `138.4° a-7.0 L43.9` | `137.8 (-0.6) a-7.5` | `132.1 (-6.3) a-6.6` | `132.3 (-6.1) a-7.4` | `124.0 (-14.4) a-7.3` | `155.7 (+17.3) a-10.6` | `98.1 (-40.3) a-1.6` |
| `SDIM1247` | `96.8° a-1.8 L27.9` | `97.9 (+1.1) a-2.5` | `99.0 (+2.2) a-2.8` | `100.3 (+3.5) a-3.4` | `104.2 (+7.4) a-4.0` | `128.9 (+32.0) a-8.7` | `114.0 (+17.2) a-6.7` |
| `SDIM1248` | `88.8° a+0.4 L56.7` | `97.7 (+8.9) a-2.9` | `96.2 (+7.4) a-2.1` | `95.8 (+7.0) a-2.3` | `91.2 (+2.4) a-0.5` | `106.8 (+17.9) a-5.8` | `102.4 (+13.6) a-4.2` |
| `SDIM1249` | `58.7° a+18.3 L26.7` | `55.9 (-2.9) a+22.6` | `61.2 (+2.5) a+18.8` | `61.7 (+2.9) a+17.9` | `57.4 (-1.4) a+19.3` | `60.9 (+2.2) a+17.7` | `62.1 (+3.4) a+19.0` |
| `SDIM1250` | `80.6° a+8.0 L55.7` | `91.0 (+10.4) a-1.0` | `87.4 (+6.8) a+2.4` | `91.5 (+10.9) a-1.4` | `89.5 (+8.9) a+0.4` | `98.4 (+17.7) a-8.9` | `96.9 (+16.3) a-7.4` |
| `SDIM1251` | `59.6° a+8.0 L9.2` | `65.1 (+5.4) a+9.1` | `72.0 (+12.4) a+7.1` | `71.9 (+12.3) a+6.9` | `73.5 (+13.8) a+5.7` | `73.9 (+14.2) a+6.3` | `73.8 (+14.2) a+7.1` |
| `SDIM1252` | `59.0° a+12.1 L19.7` | `49.4 (-9.6) a+15.0` | `57.3 (-1.7) a+11.9` | `59.5 (+0.5) a+11.6` | `60.5 (+1.5) a+11.7` | `55.0 (-4.0) a+11.5` | `54.0 (-5.0) a+12.4` |
| `SDIM1253` | `77.1° a+14.1 L73.4` | `96.0 (+18.9) a-6.7` | `91.5 (+14.4) a-1.6` | `96.6 (+19.6) a-7.4` | `93.8 (+16.7) a-4.3` | `101.6 (+24.6) a-11.0` | `101.4 (+24.3) a-11.3` |
| `SDIM1254` | `61.3° a+20.9 L33.5` | `50.8 (-10.4) a+28.1` | `56.1 (-5.1) a+21.5` | `57.9 (-3.4) a+21.2` | `52.9 (-8.4) a+21.8` | `53.7 (-7.6) a+22.2` | `54.4 (-6.9) a+23.6` |
| `SDIM1255` | `65.0° a+18.4 L28.3` | `61.4 (-3.6) a+27.3` | `65.2 (+0.2) a+22.8` | `65.0 (+0.0) a+22.6` | `59.0 (-6.0) a+24.0` | `66.1 (+1.1) a+21.4` | `67.1 (+2.1) a+21.8` |
| `SDIM1256` | `89.9° a+0.1 L85.1` | `102.9 (+13.0) a-19.4` | `102.4 (+12.5) a-17.6` | `102.9 (+13.0) a-19.9` | `102.7 (+12.8) a-18.2` | `102.9 (+13.0) a-20.7` | `102.9 (+13.0) a-21.3` |
| `SDIM1257` | `73.8° a+10.3 L39.3` | `86.0 (+12.1) a+2.3` | `84.3 (+10.5) a+3.1` | `87.5 (+13.7) a+1.3` | `86.5 (+12.7) a+2.0` | `94.4 (+20.6) a-2.7` | `92.4 (+18.6) a-1.6` |
| `SDIM1258` | `277.9° a+1.6 L1.2` | `283.4 (+5.5) a+3.9` | `282.2 (+4.4) a+3.5` | `284.1 (+6.3) a+3.7` | `284.0 (+6.1) a+3.4` | `279.2 (+1.3) a+2.9` | `282.1 (+4.2) a+4.0` |
| `SDIM1259` | `55.8° a+35.2 L45.0` | `63.2 (+7.4) a+28.2` | `65.1 (+9.2) a+27.3` | `66.2 (+10.3) a+24.0` | `57.8 (+2.0) a+30.8` | `67.7 (+11.8) a+22.6` | `68.1 (+12.3) a+22.9` |
| `SDIM1260` | `245.1° a-1.7 L34.0` | `43.9 a+0.7` (neutral) | `82.0 a+0.0` (neutral) | `67.5 a+0.7` (neutral) | `108.1 a-1.2` (neutral) | `198.7 a-4.0` | `198.7 a-2.1` |
| `SDIM1261` | `110.4° a-0.8 L51.6` | `82.5 a+1.2` (neutral) | `87.6 a+0.7` (neutral) | `86.9 a+0.7` (neutral) | `97.5 a-0.7` (neutral) | `121.2 a-4.5` | `112.3 a-2.5` |
| `SDIM1262` | `87.5° a-0.1 L46.6` | `86.4 (-1.2) a+0.7` | `89.4 (+1.9) a+0.2` | `90.6 (+3.1) a-0.2` | `92.3 (+4.8) a-0.6` | `109.6 (+22.0) a-5.2` | `103.0 (+15.5) a-3.2` |

## 5. Verification

- `TestNonSlideBytesPinned`: PASS (unchanged — every negative, print, scan, B&W, and no-film hash bit-identical).
- `TestSlideBytesPinned`: PASS (unchanged — all 30 Merrill slide hashes bit-identical).
- `TestSlideViewingGPU` & `TestSlideDyeNeutralGPU`: PASS (max 0–1 level CPU/GPU parity).
- `TestRawBaseSlideScale` & `TestFilmWBSourceSelection`: PASS.
- `gofmt`, `go vet ./...`, `go test ./... -short`: PASS.
- `go run . spp-check -compare docs/spp-check.json`: unchanged (`6.431`, 0 better, 0 worse).

## Review and correction (2026-12-31, after v0.6.1)

The RawBase finding stands: on SD15 and DP the raw layers carry a large green
cast the base's matrix removes, so exposing a slide from `rawlayers:film`
turned warm scenes olive. Measured on the 17 SD15 photos in the owner's
library (E100G, median hue of coloured pixels vs the neutral render):
v0.6.0 44 deg, v0.6.1 11 deg.

What the v0.6.1 route got wrong. It fed the film the base's output, which has
SPP's tone curve in it (mid-grey Y 0.29 instead of 0.128, and white from a
scene value of 0.4). Measured on the same photos, median luma 56 against 50,
clipped highlights 13.1% against 1.2% in v0.6.0 (22.5% against 0.1% on the
daylight frame SDIM1261). Its mid-grey scale also came from an input that is
not neutral on these bodies (the decode's neutral is R 0.66 / G 1 / B 0.76).

Correction. A colour slide on these bodies now develops the raw with the
base's colour matrix only (`RawCorrection.ApplyLinear`, source mode
`rawslide`, pseudo-filter `slide`): no tone curve, no hue stage, decode
clipped to white as the layers path does. The scale puts a neutral mid-grey
at `sensorGrey`, not 0.18: measured on all 29 slides, the sRGB-fitted film
prints a mid-grey as mid-grey for an input of 0.128 (the Merrill path at its
own mid-grey and the sRGB path at 0.128 both give Y 0.185); an input of 0.18
prints it 0.8 stop too bright.

An earlier version of this note said DNG slides are therefore exposed 0.8 stop
hot. That was inferred from the film model alone and is wrong: a raw DNG's
mid-grey does not sit at 0.18. Checked on six DP1 Merrill scenes exported as
raw DNG and developed again (E100G, Provia 100F), the DNG slide is only 2-3 L*
brighter than the X3F slide of the same scene, with 0.1-0.3% clipped pixels.
DNGs from other cameras have not been checked.

Result on the 17 photos (E100G): median hue shift 44 -> 11 -> 7 deg, clipped
13.1% (v0.6.1) -> 9.4%, median luma 56 -> 55 (v0.6.0: 50). Clipped highlights
stay above v0.6.0's 1.2% because the neutral render itself clips 11-14% of
these frames. Merrill, Quattro, SD14, SD9 and SD10 render byte-identically to
v0.6.0; SD15, DP1S, DP2 and DP2X change, as intended.

## Colour negatives, and film-check (2026-12-31)

v0.6.2 moved only the slides. Colour negatives on SD15 and DP still developed
from `rawlayers:film` and printed warm scenes olive (up to 98% of the warm
pixels of an SD15 frame green under Portra 400). They now take the same
scene-linear source. A negative's print expects mid-grey at 0.18, a slide at
`sensorGrey` (`LinearFilmScale`, the same on all 10 negatives). Clipped pixels
fade to neutral in `ApplyLinear`: a lost channel ratio turned blown lamps and
windows magenta in the print.

`go run -tags research . film-check` now guards the film looks: sample photos
against `docs/film-check.json`, plus the owner's warm photos with `-warm`
(their baseline stays outside the repository). It fails on v0.6.0, v0.6.1 and
v0.6.2.
