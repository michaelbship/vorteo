### Fixes

- `install.sh --plan-only` works. The command line did not import the inspection it calls, so the look-only run stopped with "describeUpgradeInspection is not defined" on its first real use and printed nothing.

## Maintenance review

- Scope covers `scripts/installer/main.mjs` and one case in `scripts/installer/detect.test.mjs` that reaches the inspection through the command line. The engine function already had a test; the command path had none. Verified by running the inspection through the command line against a real installation, read only.
