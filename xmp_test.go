package main

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

func TestXMPSidecarExport(t *testing.T) {
	dir := t.TempDir()
	img1 := filepath.Join(dir, "SDIM0010.X3F")
	img2 := filepath.Join(dir, "SDIM0011.X3F")
	_ = os.WriteFile(img1, []byte("x"), 0o644)
	_ = os.WriteFile(img2, []byte("x"), 0o644)

	p1 := &Photo{ID: "p1", Name: "SDIM0010.X3F", path: img1, Rating: 5}
	p2 := &Photo{ID: "p2", Name: "SDIM0011.X3F", path: img2, Reject: true}
	s := &server{photos: []*Photo{p1, p2}, byID: map[string]*Photo{"p1": p1, "p2": p2}}

	body, _ := json.Marshal(map[string]any{
		"ids":    []string{"p1", "p2"},
		"look":   `Warm & "Gold"`,
		"params": preset.Params{Exposure: 0.5, Film: "Kodak Portra 400"},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/xmp", bytes.NewReader(body))
	w := httptest.NewRecorder()
	s.handleXMP(w, req)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}

	b1, err := os.ReadFile(filepath.Join(dir, "SDIM0010.xmp"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b1), `xmp:Rating="5"`) || !strings.Contains(string(b1), `fl:Film="Kodak Portra 400"`) {
		t.Fatalf("unexpected XMP1:\n%s", b1)
	}
	// Must parse as valid XML.
	var v any
	if err := xml.Unmarshal(b1, &v); err != nil {
		t.Fatalf("XMP1 invalid XML: %v", err)
	}

	b2, err := os.ReadFile(filepath.Join(dir, "SDIM0011.xmp"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b2), `xmp:Rating="-1"`) {
		t.Fatalf("expected rejected rating -1 in XMP2:\n%s", b2)
	}

	// Reading back XMP sidecars via applyCullSidecars (no FoveonLab_Cull.json yet).
	q1 := &Photo{ID: "p1", Name: "SDIM0010.X3F", path: img1}
	q2 := &Photo{ID: "p2", Name: "SDIM0011.X3F", path: img2}
	applyCullSidecars([]*Photo{q1, q2}, nil)
	if q1.Rating != 5 || q1.Reject || !q1.Favorite {
		t.Fatalf("q1 from XMP: rating=%d reject=%v fav=%v", q1.Rating, q1.Reject, q1.Favorite)
	}
	if !q2.Reject || q2.Rating != 0 {
		t.Fatalf("q2 from XMP: rating=%d reject=%v", q2.Rating, q2.Reject)
	}

	// Element-form <xmp:Rating>3</xmp:Rating> also supported.
	img3 := filepath.Join(dir, "SDIM0012.X3F")
	_ = os.WriteFile(img3, []byte("x"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "SDIM0012.xmp"), []byte(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:Rating>3</xmp:Rating></rdf:Description></rdf:RDF></x:xmpmeta>`), 0o644)
	if r, rej, ok := readXMPRating(img3); !ok || rej || r != 3 {
		t.Fatalf("element XMP rating: r=%d rej=%v ok=%v", r, rej, ok)
	}
}
