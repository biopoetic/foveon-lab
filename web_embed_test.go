package main

import (
	"io/fs"
	"regexp"
	"strings"
	"testing"
)

// Guards that every local stylesheet and script referenced by web/index.html
// is present and non-empty in the embedded webFS.
// A failure means the UI would 404 a local asset at runtime.
// Change only if the asset loading scheme in web/index.html changes deliberately.
func TestWebEmbeddedAssetsExist(t *testing.T) {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		t.Fatal(err)
	}
	htmlBytes, err := fs.ReadFile(sub, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	re := regexp.MustCompile(`(?:src|href)="(/[^"]+)"`)
	matches := re.FindAllSubmatch(htmlBytes, -1)
	if len(matches) < 5 {
		t.Fatalf("expected at least 5 local assets in web/index.html, found %d", len(matches))
	}
	for _, m := range matches {
		name := strings.TrimPrefix(string(m[1]), "/")
		data, err := fs.ReadFile(sub, name)
		if err != nil {
			t.Errorf("web/index.html references %q, missing from webFS: %v", name, err)
			continue
		}
		if len(data) == 0 {
			t.Errorf("embedded asset %q is empty", name)
		}
	}
}
