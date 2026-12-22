### Fixes

- Avoid module-scope `styles.*` reads in `LabPageStatus` so Unistyles module-scope checks pass without materializing style proxies before theme load.

## Maintenance review

Internal style constant refactor in `packages/app/src/execution-installation/lab-page-status.web.tsx`; no docs or README changes required.
