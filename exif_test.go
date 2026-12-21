package main

import (
	"bytes"
	"image"
	"image/jpeg"
	"testing"
)

func TestBuildPhotoEXIFAndInjectJPEG(t *testing.T) {
	ph := &Photo{
		Kind:   "x3f",
		Camera: "SD1 Merrill",
		props: map[string]string{
			"CAMMANUF": "SIGMA",
			"CAMMODEL": "SIGMA SD1 Merrill",
			"LENS":     "35mm F1.4 DG HSM",
			"ISO":      "200",
			"SH_DESC":  "1/500",
			"AP_DESC":  "2.8",
			"FLENGTH":  "35",
		},
	}
	exif := buildPhotoEXIF(ph, "Foveon Lab test")
	if len(exif) < 64 || !bytes.HasPrefix(exif, []byte("Exif\x00\x00MM\x00\x2a")) {
		t.Fatalf("unexpected EXIF header: len=%d", len(exif))
	}
	if !bytes.Contains(exif, []byte("SIGMA SD1 Merrill")) || !bytes.Contains(exif, []byte("35mm F1.4 DG HSM")) {
		t.Fatalf("EXIF missing expected camera/lens strings")
	}

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	out := jpegWithEXIF(buf.Bytes(), exif)
	if len(out) <= buf.Len() || out[2] != 0xFF || out[3] != 0xE1 {
		t.Fatalf("APP1 EXIF segment not inserted after SOI")
	}
	if _, err := jpeg.Decode(bytes.NewReader(out)); err != nil {
		t.Fatalf("JPEG with EXIF failed to decode: %v", err)
	}
}
