package main

// Per-photo straighten + crop, kept in geometry.json next to config.json
// (keyed by the photo's path) and applied to previews and exports.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"github.com/biopoetic/foveon-lab/render"
)

var geo = struct {
	sync.Mutex
	m map[string]render.Geometry
}{m: map[string]render.Geometry{}}

func geometryPath() string { return filepath.Join(filepath.Dir(configPath()), "geometry.json") }

func loadGeometry() {
	p := geometryPath()
	data, err := os.ReadFile(p)
	if err != nil {
		return
	}
	var m map[string]render.Geometry
	if json.Unmarshal(data, &m) != nil {
		backupCorruptJSON("geometry", p, data, 0o644)
		return
	}
	if m == nil {
		return
	}
	geo.Lock()
	geo.m = m
	geo.Unlock()
}

func saveGeometryLocked() error {
	data, err := json.MarshalIndent(geo.m, "", " ")
	if err != nil {
		return err
	}
	return writeFileAtomic(geometryPath(), data, 0o644)
}

// geometryOf is ph's straighten + crop (zero = none).
func geometryOf(ph *Photo) render.Geometry {
	geo.Lock()
	defer geo.Unlock()
	return geo.m[ph.path]
}

// geoKey is a cache-key fragment that changes with the geometry.
func geoKey(g render.Geometry) string {
	if g.IsZero() {
		return ""
	}
	fh, fv := 0, 0
	if g.FlipH {
		fh = 1
	}
	if g.FlipV {
		fv = 1
	}
	return fmt.Sprintf("|g%d,%.3f,%.4f,%.4f,%.4f,%.4f,%d%d,%.3f,%.3f", g.Turn, g.Angle, g.X, g.Y, g.W, g.H, fh, fv, g.PerspV, g.PerspH)
}

// handleGeometry: GET ?id= → the photo's geometry; POST {"id", "angle",
// "x", "y", "w", "h"} sets it (all zero = reset).
func (s *server) handleGeometry(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		ph := s.lookup(r.URL.Query().Get("id"))
		if ph == nil {
			httpErr(w, 404, fmt.Errorf("unknown photo"))
			return
		}
		writeJSON(w, geometryOf(ph))
		return
	}
	var req struct {
		ID string `json:"id"`
		render.Geometry
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpErr(w, 400, err)
		return
	}
	ph := s.lookup(req.ID)
	if ph == nil {
		httpErr(w, 404, fmt.Errorf("unknown photo"))
		return
	}
	g := req.Geometry
	if g.Turn < 0 || g.Turn > 3 || g.Angle < -45 || g.Angle > 45 || g.PerspV < -0.5 || g.PerspV > 0.5 || g.PerspH < -0.5 || g.PerspH > 0.5 || g.X < 0 || g.Y < 0 || g.W < 0 || g.H < 0 || g.X+g.W > 1.0001 || g.Y+g.H > 1.0001 {
		httpErr(w, 400, fmt.Errorf("geometry out of range"))
		return
	}
	geo.Lock()
	if g.IsZero() {
		delete(geo.m, ph.path)
	} else {
		geo.m[ph.path] = g
	}
	err := saveGeometryLocked()
	geo.Unlock()
	if err != nil {
		httpErr(w, 500, err)
		return
	}
	writeJSON(w, g)
}
