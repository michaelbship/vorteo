### Maintenance

- Pin, on macOS, that file custody refuses a path reached through the `/var` symbolic link.

## Maintenance review

Test only. The custody path check now relies on the walk up a file's parents reaching a symbolic link near the root; one macOS-only test builds a path through the unresolved temporary folder and expects the refusal, and accepts the same file by its real path. No runtime change. README overview and onboarding are unchanged.
