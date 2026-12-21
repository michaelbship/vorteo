### Improvements

- The web interface downloads less on a cold load. Build and publication now keep Brotli quality 11 and zstd level 19 copies of every script, style and data file beside the gzip copy. Browsers that accept zstd get it, and the others get Brotli or gzip. The main bundle shrinks from 5.07 MB (Brotli 6) to 4.35 MB (Brotli 11) or 4.55 MB (zstd 19).
- The page template is kept in memory and checked against the file on every request, so a publication still shows at once. Each request's connection hint, installation name and indicator are added afterwards and are never shared between requests. Pages are sent as zstd when the browser accepts it.
- In Live dev mode the daemon compresses bundles itself, with zstd level 3 or gzip level 1, and Metro sends them uncompressed. Compressing a 29.7 MB bundle takes 155 ms of CPU instead of 878 ms, and the zstd copy is also 6% smaller than Metro's gzip.
- Added a cold hard-reload performance spec to `packages/app/perf`. It reports compressed script and style bytes, render-blocking stylesheets, main-thread blocking time, WebSocket messages sent during boot and the time until the composer is typable, each against a budget that can be set through environment variables.

## Maintenance review

- Scope: `scripts/compress-web-asset.mjs`, `scripts/publish-instance-web.mjs` and `scripts/build-daemon-web-ui.mjs` (zstd copies published and counted with the others), `packages/server/src/server/web-ui.ts`, `packages/server/src/server/execution-installation/live-dev/proxy.ts`, their tests, the new perf spec, and the `.oxlintrc.json` sync-IO exception for `web-ui.ts`, which drops `readFileSync` because the page is now read asynchronously.
- Wire compatibility: HTTP content negotiation only. Browsers that do not accept zstd keep Brotli, gzip or identity exactly as before. Node runtimes without zstd skip zstd copies and zstd responses.
- Cost: Brotli 11 takes about 52 s and zstd 19 about 10 s on the 29.7 MB bundle, so each build or interface publication spends roughly a minute more compressing. A valid older Brotli or gzip copy is kept; a stale or corrupt one is rewritten. Only verified sidecars for eligible text assets are installed.
- Inventory: Recorded the static compression, open-handle HTML template cache, Live dev streaming compression, and opt-in cold-reload perf spec in `docs/vorteo-customizations.md`.
