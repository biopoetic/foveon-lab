package main

// HTTP security middleware for the local server: loopback-only Host checks
// (DNS rebinding defence), request body limits, and same-origin CSRF checks.

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// requestBodyLimit caps every ordinary JSON command. Bulk endpoints carry one
// settings block per selected photo (well below 16 MiB), and /api/look/import
// owns its own lookMaxBytes limit.
const (
	requestBodyLimit = 1 << 20  // every ordinary JSON command
	bulkBodyLimit    = 16 << 20 // /api/export/batch and /api/publish: one block per photo
)

// bodyLimitFor is the body limit of one non-GET endpoint. A path not listed
// gets the ordinary command limit.
func bodyLimitFor(path string) int64 {
	switch path {
	case "/api/look/import":
		// The handler owns this limit (lookMaxBytes) and reads one byte past
		// it to tell "at the limit" from "over it"; do not cut it short.
		return lookMaxBytes + 1
	case "/api/export/batch", "/api/publish":
		return bulkBodyLimit
	}
	return requestBodyLimit
}

// sameOrigin rejects state-changing requests from other web sites: a page
// elsewhere could otherwise POST to this local server (e.g. swap in its own
// AI endpoint and receive your photos).
func sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The server listens on 127.0.0.1 only, but a web page can still
		// reach it under its own name by pointing that name at 127.0.0.1
		// (DNS rebinding); its requests then look same-origin. Only a
		// loopback Host is this app.
		if !loopbackHost(r.Host) {
			http.Error(w, "unknown host", http.StatusForbidden)
			return
		}
		// One size limit for every request that can carry a body; the few
		// endpoints that need more say so in bodyLimitFor. MaxBytesReader
		// makes the handler's first read return *http.MaxBytesError, which
		// httpErr turns into a 413.
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			r.Body = http.MaxBytesReader(w, r.Body, bodyLimitFor(r.URL.Path))
		}
		// Browsers label every request with where it came from.
		if sf := r.Header.Get("Sec-Fetch-Site"); sf != "" && sf != "same-origin" && sf != "none" && strings.HasPrefix(r.URL.Path, "/api/") {
			http.Error(w, "cross-site request refused", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if o := r.Header.Get("Origin"); o != "" {
				if u, err := url.Parse(o); err != nil || u.Host != r.Host {
					http.Error(w, "cross-site request refused", http.StatusForbidden)
					return
				}
			}
			if ct := r.Header.Get("Content-Type"); r.ContentLength != 0 && !strings.HasPrefix(ct, "application/json") {
				http.Error(w, "JSON only", http.StatusUnsupportedMediaType)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// loopbackHost reports whether a request's Host names this machine's
// loopback address (with or without the port).
func loopbackHost(host string) bool {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	return host == "127.0.0.1" || host == "localhost" || host == "::1"
}
