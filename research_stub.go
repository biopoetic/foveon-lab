//go:build !research

package main

import (
	"fmt"
	"os"
)

// researchCommand reports a clear error if an offline research subcommand is
// invoked on a default build without `-tags research`.
func researchCommand(string) bool {
	if len(os.Args) < 2 {
		return false
	}
	switch os.Args[1] {
	case "mfilm-compare", "showcase", "nr-score", "spp-decomp", "field-study", "pixmap-study", "sharpen-study", "sharpen-radius", "oldbody-gap", "film-check":
		fmt.Fprintf(os.Stderr, "%q is an offline research command; rebuild with: go build -tags research .\n", os.Args[1])
		os.Exit(2)
	}
	return false
}
