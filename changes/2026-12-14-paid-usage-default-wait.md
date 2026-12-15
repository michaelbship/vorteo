### Changed

- Change the unset default of "When a plan runs out" (`UNSET_PAID_USAGE`) from `per-account` to `wait` and default unconfigured accounts in `per-account` mode (`defaultPaidUsageChoice`) to `pick` ("Only if I pick") for every provider, so OpenAI/Codex accounts behave like Claude and never spend prepaid credits past their plan limit unless the owner explicitly opts in (owner decision, 14 December).
- Preserve all existing wire/config values and explicit owner choices stored in `shared-settings/paid-usage.json`; installations without a saved coordinator choice automatically reconcile to `wait`.

## Maintenance review

None.
