package render

import (
	"math"
	"testing"
)

// The scene-linear slide source (ApplyLinear) must keep the scene linear: no
// SPP tone curve, so a neutral three times brighter than mid-grey comes out
// three times brighter, where Apply compresses it and clips above ~0.4.
func TestApplyLinearKeepsSceneLinear(t *testing.T) {
	for _, fam := range []string{"SD15", "DP"} {
		rb := RawBaseFor(fam, "Auto")
		if rb == nil {
			t.Fatalf("%s: no raw base", fam)
		}
		// The decode of a neutral on these bodies is not equal-channel (R and B
		// sit at about 0.66 and 0.76 of G); the matrix is what makes it neutral.
		pix := func(g float64) float64 {
			l := &Linear{W: 1, H: 1, Pix: []float32{float32(0.66 * g), float32(g), float32(0.76 * g)}}
			rb.ApplyLinear(l)
			return 0.2126*float64(l.Pix[0]) + 0.7152*float64(l.Pix[1]) + 0.0722*float64(l.Pix[2])
		}
		mid := pix(sensorGrey)
		if math.Abs(mid-sensorGrey)/sensorGrey > 0.12 {
			t.Errorf("%s: mid-grey maps to Y %.4f, want about %.4f", fam, mid, sensorGrey)
		}
		for _, k := range []float64{0.25, 0.5, 2, 3} {
			got := pix(sensorGrey*k) / mid
			if math.Abs(got-k)/k > 0.15 {
				t.Errorf("%s: %.2fx the mid-grey maps to %.2fx, want it linear", fam, k, got)
			}
		}
	}
}

// Only the bodies whose raw layers carry a large green cast get the
// scene-linear source; Merrill, Quattro and the older bodies do not.
func TestRawBaseSlideScaleBodies(t *testing.T) {
	for fam, want := range map[string]bool{"SD15": true, "DP": true, "SD1": false, "Quattro": false, "SD14": false, "SD9": false, "SD10": false} {
		_, ok := RawBaseSlideScale(fam, "Auto")
		if ok != want {
			t.Errorf("%s: RawBaseSlideScale ok=%v, want %v", fam, ok, want)
		}
	}
}

// A blown white keeps no channel ratios; it must come out neutral, not magenta.
func TestApplyLinearBlownWhiteIsNeutral(t *testing.T) {
	rb := RawBaseFor("SD15", "Auto")
	l := &Linear{W: 1, H: 1, Pix: []float32{1.2, 1.4, 1.3}}
	rb.ApplyLinear(l)
	if l.Pix[0] != l.Pix[1] || l.Pix[1] != l.Pix[2] || l.Pix[0] <= 0 {
		t.Errorf("blown white = %v, want neutral", l.Pix)
	}
}
