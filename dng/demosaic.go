package dng

// Demosaic: two-pass directional edge-aware Bayer interpolation
// (Hamilton-Adams directional green reconstruction + colour-difference R/B
// interpolation). Preserves sharp high-contrast horizontal, vertical and
// diagonal edges with far less zippering and colour moire than isotropic
// linear kernels, while remaining exact on flat and linear fields.

import (
	"math"
	"runtime"
	"sync"
)

func sym(i, n int) int {
	if n <= 1 {
		return 0
	}
	for i < 0 || i >= n {
		if i < 0 {
			i = -i - 1
		} else {
			i = 2*n - i - 1
		}
	}
	return i
}

// Demosaic turns a one-channel CFA image into interleaved linear RGB. The
// pattern starts at (offX, offY), the ActiveArea origin; outside it the
// modulo wraps so the discarded border does not index negatively.
func Demosaic(raw []float32, w, h int, pattern []byte, pw, ph, offX, offY int) []float32 {
	out := make([]float32, w*h*3)
	gPlane := make([]float32, w*h)

	at := func(x, y int) float64 {
		return float64(raw[sym(y, h)*w+sym(x, w)])
	}
	cfa := func(x, y int) int {
		return int(pattern[posMod(y-offY, ph)*pw+posMod(x-offX, pw)])
	}

	rows := runtime.GOMAXPROCS(0)
	if rows > h {
		rows = h
	}
	step := (h + rows - 1) / rows

	// Pass 1: directional edge-aware Green reconstruction at R and B sites.
	var wg sync.WaitGroup
	for y0 := 0; y0 < h; y0 += step {
		y1 := min(y0+step, h)
		wg.Add(1)
		go func(y0, y1 int) {
			defer wg.Done()
			for y := y0; y < y1; y++ {
				for x := 0; x < w; x++ {
					c := cfa(x, y)
					v := float64(raw[y*w+x])
					if c != 0 && c != 2 {
						gPlane[y*w+x] = float32(v)
						continue
					}
					gL, gR := at(x-1, y), at(x+1, y)
					gU, gD := at(x, y-1), at(x, y+1)
					cL2, cR2 := at(x-2, y), at(x+2, y)
					cU2, cD2 := at(x, y-2), at(x, y+2)

					lapH := 2*v - cL2 - cR2
					lapV := 2*v - cU2 - cD2
					dH := math.Abs(gL-gR) + math.Abs(lapH)
					dV := math.Abs(gU-gD) + math.Abs(lapV)

					gH := 0.5*(gL+gR) + 0.25*lapH
					gV := 0.5*(gU+gD) + 0.25*lapV

					const eps = 1e-6
					wH := 1.0 / (dH*dH + eps)
					wV := 1.0 / (dV*dV + eps)
					gPlane[y*w+x] = float32((wH*gH + wV*gV) / (wH + wV))
				}
			}
		}(y0, y1)
	}
	wg.Wait()

	gAt := func(x, y int) float64 {
		return float64(gPlane[sym(y, h)*w+sym(x, w)])
	}

	// Pass 2: colour-difference (R-G, B-G) interpolation for missing R and B.
	for y0 := 0; y0 < h; y0 += step {
		y1 := min(y0+step, h)
		wg.Add(1)
		go func(y0, y1 int) {
			defer wg.Done()
			for y := y0; y < y1; y++ {
				for x := 0; x < w; x++ {
					c := cfa(x, y)
					i := (y*w + x) * 3
					g := float64(gPlane[y*w+x])
					v := float64(raw[y*w+x])
					switch c {
					case 0, 2: // R or B site: interpolate opposite channel along smoother diagonal
						dNW := at(x-1, y-1) - gAt(x-1, y-1)
						dNE := at(x+1, y-1) - gAt(x+1, y-1)
						dSW := at(x-1, y+1) - gAt(x-1, y+1)
						dSE := at(x+1, y+1) - gAt(x+1, y+1)
						gD1 := math.Abs(dNW-dSE) + math.Abs(gAt(x-1, y-1)-gAt(x+1, y+1))
						gD2 := math.Abs(dNE-dSW) + math.Abs(gAt(x+1, y-1)-gAt(x-1, y+1))
						const eps = 1e-6
						w1 := 1.0 / (gD1*gD1 + eps)
						w2 := 1.0 / (gD2*gD2 + eps)
						opp := g + (w1*0.5*(dNW+dSE)+w2*0.5*(dNE+dSW))/(w1+w2)
						if c == 0 {
							out[i], out[i+1], out[i+2] = float32(v), float32(g), float32(opp)
						} else {
							out[i], out[i+1], out[i+2] = float32(opp), float32(g), float32(v)
						}
					default: // G site: interpolate horizontal and vertical colour differences
						dh := 0.5 * ((at(x-1, y) - gAt(x-1, y)) + (at(x+1, y) - gAt(x+1, y)))
						dv := 0.5 * ((at(x, y-1) - gAt(x, y-1)) + (at(x, y+1) - gAt(x, y+1)))
						if cfa(x-1, y) == 0 {
							out[i], out[i+1], out[i+2] = float32(g+dh), float32(g), float32(g+dv)
						} else {
							out[i], out[i+1], out[i+2] = float32(g+dv), float32(g), float32(g+dh)
						}
					}
				}
			}
		}(y0, y1)
	}
	wg.Wait()
	return out
}
