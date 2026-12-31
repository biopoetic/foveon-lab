//go:build research

package main

import "os"

// researchCommand dispatches offline research and study subcommands that are
// excluded from the default release binary. Build with `-tags research` to run.
func researchCommand(desk string) bool {
	if len(os.Args) < 2 {
		return false
	}
	switch os.Args[1] {
	case "mfilm-compare":
		mfilmCompareCommand(desk)
		return true
	case "showcase":
		return showcaseCommand()
	case "nr-score":
		nrScoreCommand(desk)
		return true
	case "spp-decomp":
		sppDecompCommand(desk)
		return true
	case "field-study":
		fieldStudyCommand(desk)
		return true
	case "pixmap-study":
		pixmapStudyCommand(desk)
		return true
	case "sharpen-study":
		sharpenStudyCommand(desk)
		return true
	case "sharpen-radius":
		sharpenRadiusCommand(desk)
		return true
	case "film-check":
		filmCheckCommand(desk)
		return true
	case "oldbody-gap":
		oldBodyGap93Command(desk)
		return true
	}
	return false
}
