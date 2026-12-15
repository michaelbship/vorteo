// Command vorteo-node runs the cross-platform Vorteo Node daemon and CLI.
package main

import (
	"os"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/cli"
)

func main() {
	os.Exit(cli.Main(os.Args[1:]))
}
