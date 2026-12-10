### Maintenance

- The daemon can create an isolated Claude Code binding for a model gateway without accepting a key. Identical retries keep the original binding, while conflicting addresses or plain HTTP settings are refused.

## Maintenance review

The model gateway entry in Accounts and reusable workflows now records daemon binding creation. Managed definitions, key delivery, and app setup are still incomplete.
