### Performance

- Protected Host source builds can lease matching Metro transforms for a warm retry. A failed export using retained transforms retries once with fresh output and empty caches.
- Median source snapshot hashing on Linux fell from 1,431.6 ms to 872.4 ms. Peak resident memory roughly halved on a separate four file sparse fixture.

## Maintenance review

Retained directories must grant the owner read, write and traversal permissions. Cleanup refusal leaves failed scratch in its private job directory. The helper does not inspect guest mounts. Guest confidentiality requires the release root to be outside every guest-readable mount, including read-only mounts. Processes with the Host UID can modify cache entries. Structural checks do not authenticate their contents. The warm default and private lease had comparable timings. Issue #1009 remains open for native macOS APFS cloning, the dtrace-provider rebuild, full release sealing and post-restart activation.
