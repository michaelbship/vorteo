### Maintenance

- Merge current `main` into PR #296 so packaged installation CI runs desktop and phone projects independently within 75-minute budgets with append-only results.

## Maintenance review

Merge only. Kept both the independent desktop/phone packaged CI budget documentation and `main`'s provider-family/reordering documentation in `docs/vorteo-customizations.md`, and preserved both `installation results survive termination before reporter finalization` and `dependency signature audit` tests in `scripts/ci-workflow.test.mjs`.
