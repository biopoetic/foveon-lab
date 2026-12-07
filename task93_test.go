//go:build research

package main

// Tests for the TASK-93 measuring code. They use synthetic images and
// numbers, never the sample photographs, so they pin the measures rather than
// any one photo.

import (
	"math"
	"testing"

	"github.com/biopoetic/foveon-lab/calib"
	"github.com/biopoetic/foveon-lab/render"
)

func mkLinear93(w, h int, f func(x, y int) (float32, float32, float32)) *render.Linear {
	l := &render.Linear{W: w, H: h, Pix: make([]float32, w*h*3)}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			r, g, b := f(x, y)
			i := (y*w + x) * 3
			l.Pix[i], l.Pix[i+1], l.Pix[i+2] = r, g, b
		}
	}
	return l
}

func TestShootGrouping93(t *testing.T) {
	ss := []*s93{
		{Name: "a", Body: "SD14", Time: 1000},
		{Name: "b", Body: "SD14", Time: 1000 + 2*3600},
		{Name: "c", Body: "SD14", Time: 1000 + 2*3600 + 3*3600 + 1}, // gap > 3 h
		{Name: "d", Body: "SD9", Time: 1000},
		{Name: "e", Body: "SD9", Time: 0},
		{Name: "f", Body: "SD9", Time: 0},
	}
	assignShoots93(ss, 3*3600, "shoot")
	byName := map[string]*s93{}
	for _, s := range ss {
		byName[s.Name] = s
	}
	if byName["a"].Shoot != byName["b"].Shoot {
		t.Fatal("2 h apart must be one shoot")
	}
	if byName["c"].Shoot == byName["b"].Shoot {
		t.Fatal("more than 3 h apart must be a new shoot")
	}
	if byName["d"].Shoot == byName["e"].Shoot {
		t.Fatal("an unknown time must not be joined to a known one")
	}
	if byName["e"].Shoot == byName["f"].Shoot {
		t.Fatal("two unknown times must each be their own shoot")
	}
	assignShoots93(ss, 3*3600, "photo")
	for i, s := range ss {
		if s.Shoot != i {
			t.Fatalf("photo fold: %s shoot %d, want %d", s.Name, s.Shoot, i)
		}
	}
}

func TestGaussianSplit93(t *testing.T) {
	a := mkLinear93(32, 32, func(x, y int) (float32, float32, float32) { return 0.5, 0.5, 0.5 })
	b := mkLinear93(32, 32, func(x, y int) (float32, float32, float32) { return 0.4, 0.4, 0.4 })
	low, detail := lowDetail93(a, b, 4)
	if detail > 0.01 {
		t.Fatalf("a DC offset must be low-pass only: low %.3f detail %.3f", low, detail)
	}
	if low < 1 {
		t.Fatalf("a 0.1 linear DC offset should read many levels: low %.3f", low)
	}
	// A one-pixel checkerboard differs only at high frequency: its detail
	// term must be much larger than its low-pass term.
	checker := mkLinear93(32, 32, func(x, y int) (float32, float32, float32) {
		if (x+y)%2 == 0 {
			return 0.8, 0.8, 0.8
		}
		return 0.2, 0.2, 0.2
	})
	grey := mkLinear93(32, 32, func(x, y int) (float32, float32, float32) { return 0.5, 0.5, 0.5 })
	low, detail = lowDetail93(checker, grey, 4)
	if detail <= low {
		t.Fatalf("a checkerboard must be detail, not low-pass: low %.3f detail %.3f", low, detail)
	}
}

func TestLilacShare93(t *testing.T) {
	// Half a blue sky, a quarter lilac, a quarter grey.
	img := mkLinear93(20, 20, func(x, y int) (float32, float32, float32) {
		switch {
		case x < 10:
			return 0.2, 0.4, 0.9
		case x < 15:
			return 0.72, 0.52, 0.88
		default:
			return 0.5, 0.5, 0.5
		}
	})
	sky, lilac := skyLilac93(img)
	if sky < 0.6 || sky > 0.8 {
		t.Fatalf("sky share %.3f, want about 0.75", sky)
	}
	if lilac < 0.15 || lilac > 0.3 {
		t.Fatalf("lilac share %.3f, want about 0.25", lilac)
	}
	// A pure green frame has no sky.
	green := mkLinear93(8, 8, func(x, y int) (float32, float32, float32) { return 0.2, 0.7, 0.2 })
	if s, _ := skyLilac93(green); s != 0 {
		t.Fatalf("green counted as sky: %.3f", s)
	}
}

func TestRidge93(t *testing.T) {
	var X [][]float64
	var Y [][3]float64
	for i := 0; i < 30; i++ {
		x := float64(i)/10 - 1.5
		X = append(X, []float64{1, x, 5}) // the third column is constant
		Y = append(Y, [3]float64{2*x + 1, -x + 3, 0.5*x - 1})
	}
	train := make([]int, 24)
	for i := range train {
		train[i] = i
	}
	m := fitRidge93(X, Y, train, 0.5)
	if len(m.drop) < 3 || !m.drop[2] {
		t.Fatalf("a constant column must be dropped: %v", m.drop)
	}
	var sum [3]float64
	for i := 24; i < 30; i++ {
		p := m.predict(X[i])
		for k := 0; k < 3; k++ {
			d := p[k] - Y[i][k]
			sum[k] += d * d
		}
	}
	for k := 0; k < 3; k++ {
		rmse := math.Sqrt(sum[k] / 6)
		if rmse > 0.1 {
			t.Fatalf("target %d RMSE %.3f, want < 0.1 (ridge bias)", k, rmse)
		}
	}
}

func TestShuffle93(t *testing.T) {
	seed := uint64(7)
	for n := 2; n < 40; n++ {
		for d := 0; d < 50; d++ {
			p := derange93(shuffle93(n, &seed))
			seen := make([]bool, n)
			for i, v := range p {
				if v == i {
					t.Fatalf("n=%d: fixed point at %d", n, i)
				}
				if v < 0 || v >= n || seen[v] {
					t.Fatalf("n=%d: not a permutation: %v", n, p)
				}
				seen[v] = true
			}
		}
	}
}

func TestRecoveryControls93(t *testing.T) {
	// Four synthetic photos whose error falls from 8 to 4 when their own
	// gains are applied. The oracle must recover 100%, no change 0%, and a
	// different photo's gains less than the oracle.
	e0 := []float64{8, 8, 8, 8}
	e2 := []float64{4, 4, 4, 4}
	oracle := make([]float64, 4)
	shuf := make([]float64, 4)
	nochange := make([]float64, 4)
	for i := range oracle {
		oracle[i] = e2[i]
		nochange[i] = e0[i]
		shuf[i] = 9 // a different photo's gains make it worse
	}
	den := mean93(e0) - mean93(e2)
	rec := func(ep []float64) float64 { return (mean93(e0) - mean93(ep)) / den }
	if r := rec(oracle); math.Abs(r-1) > 1e-9 {
		t.Fatalf("oracle recovery %.3f, want 1", r)
	}
	if r := rec(nochange); math.Abs(r) > 1e-9 {
		t.Fatalf("no-change recovery %.3f, want 0", r)
	}
	if r := rec(shuf); r >= 0 {
		t.Fatalf("a different photo's gains must not recover: %.3f", r)
	}
}

func TestLeakControl93(t *testing.T) {
	// directLG93's own-gains control must return the photo's own gains; if
	// the code ever lost that path, the gate would have no positive control.
	f := map[string]float64{"ownG": 0.4, "ownRG": -0.1, "ownBG": 0.2}
	lg, ok := directLG93("leak: own gains", f)
	if !ok || lg != [3]float64{0.4, -0.1, 0.2} {
		t.Fatalf("own-gains control: %v %v", lg, ok)
	}
	if lg, ok := directLG93("direct:no change", nil); !ok || lg != [3]float64{} {
		t.Fatalf("no-change control: %v %v", lg, ok)
	}
}

func TestGainErrorMatchesMeanError93(t *testing.T) {
	a := mkLinear93(16, 16, func(x, y int) (float32, float32, float32) {
		v := float32(x) / 20
		return v, v * 0.8, v * 0.6
	})
	b := mkLinear93(16, 16, func(x, y int) (float32, float32, float32) {
		v := float32(x) / 20
		return v * 1.2, v * 0.9, v * 0.4
	})
	g := [3]float64{1.2, 0.9, 0.4}
	got := errWithGains93(a, b, g)
	want := calib.MeanError(scaleImage93(a, g), b)
	if math.Abs(got-want) > 1e-9 {
		t.Fatalf("gain error %.6f != MeanError(scale) %.6f", got, want)
	}
}
