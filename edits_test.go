package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/biopoetic/foveon-lab/preset"
)

func TestEditSidecarRoundTripAndSnapshots(t *testing.T) {
	dir := t.TempDir()
	img := filepath.Join(dir, "SDIM0001.X3F")
	if err := os.WriteFile(img, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	ph := &Photo{ID: "p1", Name: "SDIM0001.X3F", path: img}
	s := &server{photos: []*Photo{ph}, byID: map[string]*Photo{"p1": ph}}

	post := func(body any) *httptest.ResponseRecorder {
		t.Helper()
		b, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/edits", bytes.NewReader(b))
		w := httptest.NewRecorder()
		s.handleEdits(w, req)
		return w
	}

	// Save edit
	w := post(map[string]any{
		"id":     "p1",
		"action": "save",
		"preset": "p-warm",
		"params": preset.Params{Exposure: 0.5, Contrast: 0.3, Halation: 0.4},
	})
	if w.Code != 200 {
		t.Fatalf("save status=%d body=%s", w.Code, w.Body.String())
	}

	// Add snapshot
	w = post(map[string]any{
		"id":     "p1",
		"action": "snapshot_add",
		"name":   "Warm print",
		"preset": "p-warm",
		"params": preset.Params{Exposure: 0.5, Halation: 0.4},
	})
	if w.Code != 200 {
		t.Fatalf("snapshot_add status=%d body=%s", w.Code, w.Body.String())
	}

	// GET all edits
	req := httptest.NewRequest(http.MethodGet, "/api/edits", nil)
	gw := httptest.NewRecorder()
	s.handleEdits(gw, req)
	if gw.Code != 200 {
		t.Fatalf("get all status=%d", gw.Code)
	}
	var all map[string]photoEdit
	if err := json.Unmarshal(gw.Body.Bytes(), &all); err != nil {
		t.Fatal(err)
	}
	e, ok := all["p1"]
	if !ok || !e.HasEdit || e.Params.Exposure != 0.5 || e.Params.Halation != 0.4 || len(e.Snapshots) != 1 || e.Snapshots[0].Name != "Warm print" {
		t.Fatalf("unexpected edit: %+v", e)
	}

	// Clear main edit; snapshot must remain
	w = post(map[string]any{"id": "p1", "action": "clear"})
	if w.Code != 200 {
		t.Fatalf("clear status=%d", w.Code)
	}
	all = s.loadAllEdits()
	if all["p1"].HasEdit || len(all["p1"].Snapshots) != 1 {
		t.Fatalf("expected snapshot kept after clear: %+v", all["p1"])
	}

	// Delete snapshot; photo entry should be pruned
	w = post(map[string]any{"id": "p1", "action": "snapshot_del", "name": "warm print"})
	if w.Code != 200 {
		t.Fatalf("snapshot_del status=%d", w.Code)
	}
	all = s.loadAllEdits()
	if len(all) != 0 {
		t.Fatalf("expected empty edits after deleting last snapshot, got %+v", all)
	}
}
