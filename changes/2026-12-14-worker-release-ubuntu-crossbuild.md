### Fixes

- Run `Vorteo Worker Release` tests and Darwin cross-builds on `ubuntu-latest` with `CGO_ENABLED=0` so Worker releases do not fail waiting on congested `macos-15` runners.

## Maintenance review

- Scope is limited to `.github/workflows/vorteo-node-release.yml`; all job names, artifact names, checksum generation, manifest signing, and `--latest=false` release flags remain unchanged.
- Verified locally on Apple Silicon: `CGO_ENABLED=0` passes all 11 Go test packages, `go vet` passes for `linux/amd64`, `darwin/arm64`, and `darwin/amd64`, and the cross-built `darwin/arm64` Mach-O binary carries an embedded linker ad-hoc signature and runs cleanly.
