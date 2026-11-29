### Fixes

- Recognize private Factory runner paths on Windows after a restart when a saved path uses different letter case.

## Maintenance review

Windows retains the portable delivery checks. Tests that require POSIX filenames, FIFOs or the native Git fixture run in the POSIX suite.
