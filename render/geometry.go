package render

import "math"

// Geometry is a photo's rotation, straighten and crop. Turn is a number of
// quarter turns clockwise (0-3) applied first, so the frame can become
// portrait; then Angle is in degrees
// (counter-clockwise positive, as a horizon tilted down to the right is
// fixed by a positive angle); the crop is a rectangle in [0,1] coordinates
// of the rotated canvas (same size as the image, rotated about its centre).
// The zero value means "uncropped, not rotated".
type Geometry struct {
	Turn   int     `json:"turn,omitempty"`
	Angle  float64 `json:"angle"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	W      float64 `json:"w"`
	H      float64 `json:"h"`
	FlipH  bool    `json:"flipH,omitempty"`
	FlipV  bool    `json:"flipV,omitempty"`
	PerspV float64 `json:"perspV,omitempty"`
	PerspH float64 `json:"perspH,omitempty"`
}

// IsZero reports whether g changes nothing.
func (g Geometry) IsZero() bool {
	return g.Turn%4 == 0 && !g.FlipH && !g.FlipV &&
		math.Abs(g.Angle) < 1e-6 && math.Abs(g.PerspV) < 1e-6 && math.Abs(g.PerspH) < 1e-6 &&
		(g.W == 0 || g.H == 0 || (g.X == 0 && g.Y == 0 && g.W == 1 && g.H == 1))
}

// InscribedScale is the largest s such that a centred s·w × s·h rectangle
// fits inside a w × h image rotated by angle degrees: the area a crop must
// stay inside to have no empty corners.
func InscribedScale(angle float64, w, h int) float64 {
	t := math.Abs(angle) * math.Pi / 180
	c, s := math.Cos(t), math.Sin(t)
	W, H := float64(w), float64(h)
	return math.Min(W/(W*c+H*s), H/(W*s+H*c))
}

// Clamp returns g with its crop moved/shrunk inside the valid (inscribed)
// area for its angle; an empty crop becomes the whole valid area.
func (g Geometry) Clamp(w, h int) Geometry {
	s := InscribedScale(g.Angle, w, h)
	lo, hi := (1-s)/2, (1+s)/2
	if g.W <= 0 || g.H <= 0 {
		g.X, g.Y, g.W, g.H = 0, 0, 1, 1
	}
	g.W, g.H = math.Min(g.W, s), math.Min(g.H, s)
	g.X = math.Max(lo, math.Min(g.X, hi-g.W))
	g.Y = math.Max(lo, math.Min(g.Y, hi-g.H))
	return g
}

// catmullRomWeights returns the 4-tap Catmull-Rom cubic weights for t in [0,1].
func catmullRomWeights(t float32) [4]float32 {
	t2 := t * t
	t3 := t2 * t
	return [4]float32{
		-0.5*t + t2 - 0.5*t3,
		1.0 - 2.5*t2 + 1.5*t3,
		0.5*t + 2.0*t2 - 1.5*t3,
		-0.5*t2 + 0.5*t3,
	}
}

func sampleBicubic(pix []float32, w, h int, sx, sy float64, dst []float32) {
	ix, iy := int(math.Floor(sx)), int(math.Floor(sy))
	wx := catmullRomWeights(float32(sx - float64(ix)))
	wy := catmullRomWeights(float32(sy - float64(iy)))
	var xs, ys [4]int
	for i := 0; i < 4; i++ {
		x := ix - 1 + i
		if x < 0 {
			x = 0
		} else if x >= w {
			x = w - 1
		}
		xs[i] = x * 3
		y := iy - 1 + i
		if y < 0 {
			y = 0
		} else if y >= h {
			y = h - 1
		}
		ys[i] = y * w * 3
	}
	var r, g, b float32
	for j := 0; j < 4; j++ {
		ry := ys[j]
		wyj := wy[j]
		var rr, gg, bb float32
		for i := 0; i < 4; i++ {
			o := ry + xs[i]
			wxi := wx[i]
			rr += pix[o] * wxi
			gg += pix[o+1] * wxi
			bb += pix[o+2] * wxi
		}
		r += rr * wyj
		g += gg * wyj
		b += bb * wyj
	}
	dst[0], dst[1], dst[2] = r, g, b
}

// ApplyGeometry straightens and crops l (Catmull-Rom bicubic sampling on
// rotation, exact fast copy on axis-aligned crops); the result keeps l's Scale
// so sharpening still matches the view size.
func ApplyGeometry(l *Linear, g Geometry) *Linear {
	if g.IsZero() {
		return l
	}
	if t := ((g.Turn % 4) + 4) % 4; t != 0 {
		l = l.Rotate(90 * t)
		g.Turn = 0
		if g.IsZero() {
			return l
		}
	}
	g = g.Clamp(l.W, l.H)
	W, H := float64(l.W), float64(l.H)
	ow := max(1, int(math.Round(g.W*W)))
	oh := max(1, int(math.Round(g.H*H)))
	out := &Linear{W: ow, H: oh, Pix: make([]float32, ow*oh*3), Scale: l.Scale, Frame: int(math.Round(l.frame())), NativeFrame: l.NativeFrame, Raw: l.Raw, ISO: l.ISO, Sensor: l.Sensor, FillMean: l.frameMean()}
	if l.MonoLayers != nil {
		out.MonoLayers = make([]float32, ow*oh*3)
	}
	hasPersp := math.Abs(g.PerspV) > 1e-6 || math.Abs(g.PerspH) > 1e-6
	if g.Angle == 0 && !g.FlipH && !g.FlipV && !hasPersp {
		out.OriginX, out.OriginY = l.OriginX+int(math.Round(g.X*W)), l.OriginY+int(math.Round(g.Y*H))
		fw, fh := l.fullSize()
		out.FullW, out.FullH = int(math.Round(fw)), int(math.Round(fh))
	}
	t := g.Angle * math.Pi / 180
	c, s := math.Cos(t), math.Sin(t)
	cx, cy := W/2, H/2
	x0, y0 := g.X*W, g.Y*H
	useBicubic := math.Abs(g.Angle) > 1e-6 || hasPersp
	perspScale := 1.0 / (1.0 + math.Abs(g.PerspV) + math.Abs(g.PerspH))
	parallelRows(oh, func(r0, r1 int) {
		for v := r0; v < r1; v++ {
			for u := 0; u < ow; u++ {
				// Canvas point → source point (flip, keystone, then rotate back about the centre).
				px, py := x0+float64(u)+0.5-cx, y0+float64(v)+0.5-cy
				if g.FlipH {
					px = -px
				}
				if g.FlipV {
					py = -py
				}
				if hasPersp {
					nx := (px / cx) * perspScale
					ny := (py / cy) * perspScale
					denom := 1.0 + g.PerspV*ny + g.PerspH*nx
					if denom < 0.2 {
						denom = 0.2
					}
					px = (nx / denom) * cx
					py = (ny / denom) * cy
				}
				sx := c*px - s*py + cx - 0.5
				sy := s*px + c*py + cy - 0.5
				sx = math.Max(0, math.Min(W-1, sx))
				sy = math.Max(0, math.Min(H-1, sy))
				o := (v*ow + u) * 3
				if useBicubic {
					sampleBicubic(l.Pix, l.W, l.H, sx, sy, out.Pix[o:o+3])
					if out.MonoLayers != nil {
						sampleBicubic(l.MonoLayers, l.W, l.H, sx, sy, out.MonoLayers[o:o+3])
					}
					continue
				}
				ix, iy := int(sx), int(sy)
				ix1, iy1 := min(ix+1, l.W-1), min(iy+1, l.H-1)
				fx, fy := float32(sx-float64(ix)), float32(sy-float64(iy))
				for k := 0; k < 3; k++ {
					a := l.Pix[(iy*l.W+ix)*3+k]
					b := l.Pix[(iy*l.W+ix1)*3+k]
					cc := l.Pix[(iy1*l.W+ix)*3+k]
					d := l.Pix[(iy1*l.W+ix1)*3+k]
					top := a + (b-a)*fx
					bot := cc + (d-cc)*fx
					out.Pix[o+k] = top + (bot-top)*fy
					if out.MonoLayers != nil {
						a = l.MonoLayers[(iy*l.W+ix)*3+k]
						b = l.MonoLayers[(iy*l.W+ix1)*3+k]
						cc = l.MonoLayers[(iy1*l.W+ix)*3+k]
						d = l.MonoLayers[(iy1*l.W+ix1)*3+k]
						top = a + (b-a)*fx
						bot = cc + (d-cc)*fx
						out.MonoLayers[o+k] = top + (bot-top)*fy
					}
				}
			}
		}
	})
	return out
}
