//go:build windows

package main

// Pure-Go Windows DPAPI (CryptProtectData / CryptUnprotectData) so the user's
// AI API key in config.json is encrypted to the current Windows user account
// instead of stored in plaintext. Zero cgo, zero external dependencies.

import (
	"encoding/base64"
	"strings"
	"syscall"
	"unsafe"
)

const dpapiPrefix = "dpapi:"

var (
	crypt32              = syscall.NewLazyDLL("crypt32.dll")
	procCryptProtect     = crypt32.NewProc("CryptProtectData")
	procCryptUnprotect   = crypt32.NewProc("CryptUnprotectData")
	kernel32LocalFree    = syscall.NewLazyDLL("kernel32.dll").NewProc("LocalFree")
)

type dataBlob struct {
	cbData uint32
	pbData *byte
}

func protectSecret(plain string) string {
	if plain == "" || strings.HasPrefix(plain, dpapiPrefix) {
		return plain
	}
	b := []byte(plain)
	in := dataBlob{cbData: uint32(len(b)), pbData: &b[0]}
	var out dataBlob
	// CRYPTPROTECT_UI_FORBIDDEN = 0x1
	r1, _, _ := procCryptProtect.Call(
		uintptr(unsafe.Pointer(&in)),
		0, 0, 0, 0, 0x1,
		uintptr(unsafe.Pointer(&out)),
	)
	if r1 == 0 || out.pbData == nil {
		return plain
	}
	defer kernel32LocalFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	enc := unsafe.Slice(out.pbData, out.cbData)
	return dpapiPrefix + base64.StdEncoding.EncodeToString(enc)
}

func unprotectSecret(stored string) string {
	if !strings.HasPrefix(stored, dpapiPrefix) {
		return stored // backwards-compatible with legacy plaintext config.json
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, dpapiPrefix))
	if err != nil || len(raw) == 0 {
		return ""
	}
	in := dataBlob{cbData: uint32(len(raw)), pbData: &raw[0]}
	var out dataBlob
	r1, _, _ := procCryptUnprotect.Call(
		uintptr(unsafe.Pointer(&in)),
		0, 0, 0, 0, 0x1,
		uintptr(unsafe.Pointer(&out)),
	)
	if r1 == 0 || out.pbData == nil {
		return ""
	}
	defer kernel32LocalFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	dec := unsafe.Slice(out.pbData, out.cbData)
	return string(dec)
}
