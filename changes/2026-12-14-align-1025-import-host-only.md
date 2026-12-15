### Changed

- Filtered legacy `kind === "container"` environments out of Settings > Projects > Bring in conversations host selection and multi-host labeling so retired Dev containers are never offered as an import target.
- Trimmed the Dev daemon environment parenthetical from the `get_thread_history` limits note in `docs/vorteo-customizations.md`.

## Maintenance review

Aligns PR #1025 with the Home Host + Workers direction by keeping Settings conversation import off legacy Dev containers without changing any wire protocol or stored state.
