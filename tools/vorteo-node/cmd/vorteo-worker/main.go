// Command vorteo-worker is a compatibility alias for vorteo-node.
package main

import (
	"os"

	"github.com/terran-labs/vorteo/tools/vorteo-node/internal/cli"
)

func main() {
	os.Exit(cli.Main(os.Args[1:]))
}
