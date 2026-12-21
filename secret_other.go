//go:build !windows

package main

// On macOS and Linux, config.json is written with mode 0600 (owner-only).
func protectSecret(plain string) string    { return plain }
func unprotectSecret(stored string) string { return stored }
