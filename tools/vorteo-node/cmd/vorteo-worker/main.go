// Command vorteo-worker runs the cross-platform Vorteo Worker daemon and CLI.
package main

import (
	"os"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/cli"
)

func main() {
	os.Exit(cli.Main(os.Args[1:]))
}
