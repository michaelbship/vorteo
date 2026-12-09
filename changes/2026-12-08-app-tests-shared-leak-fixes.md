### Maintenance

- Closed three leaks between app unit test files that share a worker: three files now stub the globals they install (a browser database stand-in and React's act flag) so the setup file removes them, the setup file unmounts testing-library renders and empties the page after every file, and the rule that isolates files replacing modules also matches the typed form `vi.mock<...>(`.

## Maintenance review

Test files and test configuration only; no shipped behavior changes and no assertion changed. The inventory's "Shared-module app unit tests" bullet already covers this.
