### Maintenance

- Move Claude retry/recovery checks out of generic server bootstrap into `model-windows.ts` so `claude.test.ts` stays clean, read private `--settings` files in `provider-runtime.test.ts`, and guard partial query mocks in `polling.ts` alongside updating `pollingInterval` assertions in app tests.

## Maintenance review

Fixes the four CI test failures identified on the combined mega-PR staging branch without rewriting contributor history. Product behavior, README overview and onboarding are unchanged.
