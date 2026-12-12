### Maintenance

- Reuse loaded modules across app unit test files. Files that replace or reset modules still run in fresh workers.

## Maintenance review

The app test configuration now isolates module mocks and restores shared test state across files. The testing guide and inventory describe the runner behavior. The README overview and onboarding remain accurate.
