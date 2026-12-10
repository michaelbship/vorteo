### Maintenance

- Prepared the managed gateway form adapter to negotiate support, save settings and key delivery separately, and report status for each environment.

### Test notes

- The browser walkthrough of Add, Test, Save and the model picker runs from a fixture and test stubs kept outside the release source, against a simulated coordinator and gateway.

## Maintenance review

The adapter has fixture coverage for the owner flow and revision-safe retries. Managed Settings wiring remains part of the installation integration work.
