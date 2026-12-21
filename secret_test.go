package main

import (
	"runtime"
	"strings"
	"testing"
)

func TestSecretProtectionRoundTrip(t *testing.T) {
	const key = "sk-test-1234567890-abcdef"
	enc := protectSecret(key)
	if runtime.GOOS == "windows" {
		if !strings.HasPrefix(enc, "dpapi:") {
			t.Fatalf("expected dpapi: prefix on Windows, got %q", enc)
		}
		if strings.Contains(enc, key) {
			t.Fatal("encrypted secret must not contain plaintext key")
		}
	}
	if got := unprotectSecret(enc); got != key {
		t.Fatalf("unprotectSecret = %q, want %q", got, key)
	}
	// Legacy plaintext keys must still read transparently.
	if got := unprotectSecret(key); got != key {
		t.Fatalf("legacy plaintext unprotectSecret = %q, want %q", got, key)
	}
}
