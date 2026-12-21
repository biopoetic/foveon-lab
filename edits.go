package main

// Per-photo non-destructive edits and named snapshots, kept in a folder-local
// JSON sidecar (FoveonLab_Edits.json) keyed by file name so edits survive
// restarts, browsers and moving folders — matching FoveonLab_Cull.json.

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/biopoetic/foveon-lab/preset"
)

const (
	editSidecarFile = "FoveonLab_Edits.json"
	maxSnapshots    = 32
)

type editSnapshot struct {
	Name    string        `json:"name"`
	Preset  string        `json:"preset,omitempty"`
	Params  preset.Params `json:"params"`
	SavedAt string        `json:"savedAt,omitempty"`
}

type photoEdit struct {
	HasEdit   bool           `json:"hasEdit,omitempty"`
	Preset    string         `json:"preset,omitempty"`
	Params    preset.Params  `json:"params"`
	Snapshots []editSnapshot `json:"snapshots,omitempty"`
	UpdatedAt string         `json:"updatedAt,omitempty"`
}

type editSidecar struct {
	Version int                  `json:"version"`
	Photos  map[string]photoEdit `json:"photos"`
}

var editMu sync.Mutex

func editSidecarPath(dir string) string { return filepath.Join(dir, editSidecarFile) }

func readEditSidecar(dir string) editSidecar {
	sc := editSidecar{Version: 1, Photos: map[string]photoEdit{}}
	p := editSidecarPath(dir)
	b, err := os.ReadFile(p)
	if err != nil {
		return sc
	}
	if err := json.Unmarshal(b, &sc); err != nil {
		backupCorruptJSON("edit sidecar", p, b, 0o644)
		return editSidecar{Version: 1, Photos: map[string]photoEdit{}}
	}
	if sc.Photos == nil {
		sc.Photos = map[string]photoEdit{}
	}
	if sc.Version == 0 {
		sc.Version = 1
	}
	return sc
}

func writeEditSidecar(dir string, sc editSidecar) error {
	sc.Version = 1
	if sc.Photos == nil {
		sc.Photos = map[string]photoEdit{}
	}
	b, err := json.MarshalIndent(sc, "", " ")
	if err != nil {
		return err
	}
	return writeFileAtomic(editSidecarPath(dir), append(b, '\n'), 0o644)
}

func lookupEditInMap(m map[string]photoEdit, name string) (string, photoEdit, bool) {
	if e, ok := m[name]; ok {
		return name, e, true
	}
	for k, v := range m {
		if strings.EqualFold(k, name) {
			return k, v, true
		}
	}
	return name, photoEdit{}, false
}

// loadAllEdits reads each unique folder's edit sidecar once and returns a map
// keyed by photo ID for photos that have a saved edit or at least one snapshot.
func (s *server) loadAllEdits() map[string]photoEdit {
	s.photoMu.RLock()
	photos := make([]*Photo, len(s.photos))
	copy(photos, s.photos)
	s.photoMu.RUnlock()

	editMu.Lock()
	defer editMu.Unlock()

	byDir := map[string]map[string]photoEdit{}
	out := map[string]photoEdit{}
	for _, ph := range photos {
		dir := filepath.Dir(ph.path)
		m, ok := byDir[dir]
		if !ok {
			m = readEditSidecar(dir).Photos
			byDir[dir] = m
		}
		if _, e, found := lookupEditInMap(m, ph.Name); found && (e.HasEdit || len(e.Snapshots) > 0) {
			out[ph.ID] = e
		}
	}
	return out
}

func (s *server) handleEdits(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		if id := r.URL.Query().Get("id"); id != "" {
			ph := s.lookup(id)
			if ph == nil {
				httpErr(w, 404, fmt.Errorf("unknown photo"))
				return
			}
			editMu.Lock()
			sc := readEditSidecar(filepath.Dir(ph.path))
			_, e, _ := lookupEditInMap(sc.Photos, ph.Name)
			editMu.Unlock()
			writeJSON(w, e)
			return
		}
		writeJSON(w, s.loadAllEdits())
		return
	}
	if r.Method != http.MethodPost {
		httpErr(w, 405, fmt.Errorf("method not allowed"))
		return
	}
	var req struct {
		ID     string        `json:"id"`
		Action string        `json:"action"` // save (default), clear, snapshot_add, snapshot_del
		Preset string        `json:"preset"`
		Params preset.Params `json:"params"`
		Name   string        `json:"name"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		httpErr(w, 400, err)
		return
	}
	ph := s.lookup(req.ID)
	if ph == nil {
		httpErr(w, 404, fmt.Errorf("unknown photo"))
		return
	}
	dir := filepath.Dir(ph.path)
	now := time.Now().UTC().Format(time.RFC3339)

	editMu.Lock()
	defer editMu.Unlock()

	sc := readEditSidecar(dir)
	key, cur, _ := lookupEditInMap(sc.Photos, ph.Name)

	switch req.Action {
	case "", "save":
		cur.HasEdit = true
		cur.Preset = req.Preset
		cur.Params = req.Params
		cur.UpdatedAt = now
		sc.Photos[key] = cur
	case "clear":
		cur.HasEdit = false
		cur.Preset = ""
		cur.Params = preset.Params{}
		cur.UpdatedAt = ""
		if len(cur.Snapshots) == 0 {
			delete(sc.Photos, key)
		} else {
			sc.Photos[key] = cur
		}
	case "snapshot_add":
		name := strings.TrimSpace(req.Name)
		if name == "" {
			httpErr(w, 400, fmt.Errorf("snapshot name is required"))
			return
		}
		if len(name) > 80 {
			name = name[:80]
		}
		snap := editSnapshot{Name: name, Preset: req.Preset, Params: req.Params, SavedAt: now}
		replaced := false
		for i := range cur.Snapshots {
			if strings.EqualFold(cur.Snapshots[i].Name, name) {
				cur.Snapshots[i] = snap
				replaced = true
				break
			}
		}
		if !replaced {
			if len(cur.Snapshots) >= maxSnapshots {
				httpErr(w, 400, fmt.Errorf("at most %d snapshots per photo", maxSnapshots))
				return
			}
			cur.Snapshots = append(cur.Snapshots, snap)
		}
		sc.Photos[key] = cur
	case "snapshot_del":
		name := strings.TrimSpace(req.Name)
		kept := cur.Snapshots[:0]
		for _, sn := range cur.Snapshots {
			if !strings.EqualFold(sn.Name, name) {
				kept = append(kept, sn)
			}
		}
		cur.Snapshots = kept
		if !cur.HasEdit && len(cur.Snapshots) == 0 {
			delete(sc.Photos, key)
		} else {
			sc.Photos[key] = cur
		}
	default:
		httpErr(w, 400, fmt.Errorf("unknown action %q", req.Action))
		return
	}

	if err := writeEditSidecar(dir, sc); err != nil {
		httpErr(w, 500, err)
		return
	}
	writeJSON(w, cur)
}
