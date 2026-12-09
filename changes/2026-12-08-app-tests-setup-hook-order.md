### Maintenance

- The app test setup file now undoes a file's stubs before it empties the shared page, and skips the page step when no real document with a body exists. Two test files that install a minimal fake `document` were marked failed by the hook.

## Maintenance review

Test setup only; no shipped behavior changes and no assertion changed. The inventory's "Shared-module app unit tests" bullet already covers this.
