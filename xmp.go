package main

// XMP sidecar export (<photo-stem>.xmp) for Lightroom, Capture One, darktable
// and Adobe Bridge interoperability. Carries cull ratings (-1 = rejected,
// 1..5 = stars) plus basic look metadata without ever modifying the raw file.

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/biopoetic/foveon-lab/preset"
)

func xmlEscapeAttr(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// buildXMP formats a standards-compliant XMP packet for ph and its optional look.
func buildXMP(ph *Photo, p preset.Params, presetName string) []byte {
	rating := ph.Rating
	if ph.Reject {
		rating = -1
	}
	var b strings.Builder
	b.WriteString(`<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>` + "\n")
	b.WriteString(`<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Foveon Lab">` + "\n")
	b.WriteString(` <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` + "\n")
	b.WriteString(`  <rdf:Description rdf:about=""` + "\n")
	b.WriteString(`    xmlns:xmp="http://ns.adobe.com/xap/1.0/"` + "\n")
	b.WriteString(`    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"` + "\n")
	b.WriteString(`    xmlns:fl="https://github.com/biopoetic/foveon-lab/ns/1.0/"` + "\n")
	fmt.Fprintf(&b, "    xmp:CreatorTool=\"Foveon Lab %s\"\n", xmlEscapeAttr(version))
	fmt.Fprintf(&b, "    xmp:Rating=\"%d\"\n", rating)
	if p.Exposure != 0 {
		fmt.Fprintf(&b, "    crs:Exposure2012=\"%+.2f\"\n", p.Exposure)
	}
	if p.Contrast != 0 {
		fmt.Fprintf(&b, "    crs:Contrast2012=\"%d\"\n", int(p.Contrast*50))
	}
	if p.Saturation != 0 {
		fmt.Fprintf(&b, "    crs:Saturation=\"%d\"\n", int(p.Saturation*50))
	}
	if presetName != "" {
		fmt.Fprintf(&b, "    fl:Preset=\"%s\"\n", xmlEscapeAttr(presetName))
	}
	if p.Film != "" {
		fmt.Fprintf(&b, "    fl:Film=\"%s\"\n", xmlEscapeAttr(p.Film))
	}
	if p.Paper != "" {
		fmt.Fprintf(&b, "    fl:Paper=\"%s\"\n", xmlEscapeAttr(p.Paper))
	}
	b.WriteString("  />\n")
	b.WriteString(" </rdf:RDF>\n")
	b.WriteString("</x:xmpmeta>\n")
	b.WriteString(`<?xpacket end="w"?>` + "\n")
	return []byte(b.String())
}

func xmpSidecarPath(photoPath string) string {
	ext := filepath.Ext(photoPath)
	return strings.TrimSuffix(photoPath, ext) + ".xmp"
}

// readXMPRating reads xmp:Rating from <photo-stem>.xmp if present (Lightroom,
// Capture One, darktable, Adobe Bridge). -1 maps to reject, 1..5 to stars.
func readXMPRating(photoPath string) (rating int, reject bool, ok bool) {
	f, err := os.Open(xmpSidecarPath(photoPath))
	if err != nil {
		return 0, false, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil || len(data) == 0 {
		return 0, false, false
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, isStart := tok.(xml.StartElement)
		if !isStart {
			continue
		}
		for _, a := range se.Attr {
			if a.Name.Local == "Rating" {
				if v, err := strconv.Atoi(strings.TrimSpace(a.Value)); err == nil {
					if v == -1 {
						return 0, true, true
					}
					if v >= 1 && v <= 5 {
						return v, false, true
					}
				}
			}
		}
		if se.Name.Local == "Rating" {
			var txt string
			if err := dec.DecodeElement(&txt, &se); err == nil {
				if v, err := strconv.Atoi(strings.TrimSpace(txt)); err == nil {
					if v == -1 {
						return 0, true, true
					}
					if v >= 1 && v <= 5 {
						return v, false, true
					}
				}
			}
		}
	}
	return 0, false, false
}

func (s *server) handleXMP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpErr(w, 405, fmt.Errorf("method not allowed"))
		return
	}
	var req struct {
		IDs    []string        `json:"ids"`
		Preset string          `json:"preset"`
		Params json.RawMessage `json:"params"`
		Look   string          `json:"look"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, bulkBodyLimit)).Decode(&req); err != nil {
		httpErr(w, 400, err)
		return
	}
	if len(req.IDs) == 0 {
		httpErr(w, 400, fmt.Errorf("no photos selected"))
		return
	}
	pj := ""
	if len(req.Params) > 0 && string(req.Params) != "null" {
		pj = string(req.Params)
	}
	p, label, err := s.params(req.Preset, pj)
	if err != nil {
		httpErr(w, 400, err)
		return
	}
	if strings.TrimSpace(req.Look) != "" {
		label = strings.TrimSpace(req.Look)
	}
	var okCount, failed int
	var lastPath string
	for _, id := range req.IDs {
		ph := s.lookup(id)
		if ph == nil {
			failed++
			continue
		}
		dst := xmpSidecarPath(ph.path)
		if err := writeFileAtomic(dst, buildXMP(ph, p, label), 0o644); err != nil {
			failed++
			continue
		}
		okCount++
		lastPath = dst
	}
	writeJSON(w, map[string]any{"ok": okCount, "failed": failed, "path": lastPath})
}
