### Improvements

- Remove remaining legacy Dev container references from Settings (`Providers -> Primary connection`, `Providers -> Add provider` / connection details, `Agents -> Browser tools`, `General -> Installation`, `General -> Workspace defaults`, and `Plugins`) so the only place a legacy Dev container appears in Settings is the migration assistant when one is still present.

## Maintenance review

App-only Settings cleanup filtering deprecated `container` environments out of non-migration Settings sections while preserving the System -> Workers legacy Dev container migration assistant and System attention prompt. Updates `automatic-primary.browser.test.tsx` to verify the deprecated Dev container is omitted from Primary connection.
