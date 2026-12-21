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
}
