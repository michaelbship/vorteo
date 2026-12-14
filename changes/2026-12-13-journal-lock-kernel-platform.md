### Fixes

- Select the Darwin `O_EXLOCK` journal lock from the real host kernel (`os.type() === "Darwin"`) rather than a spoofable `process.platform` property, preventing cross-platform tests on Linux from issuing macOS-only `O_EXLOCK` flags to the Linux kernel.

## Maintenance review

Keeps `lockDuringOpen` unchanged on macOS kernels and `lockWithHelper` on Linux/non-Darwin kernels while honoring explicit `platform` arguments in `platformJournalLock(platform)`. No protocol or documentation changes.
