### Maintenance

- The failed-update browser test stubs only the upgrade hooks its card imports, so it loads and runs in the browser runner.

## Maintenance review

Test only: the failed-update browser test stubs exactly the upgrade hooks its card imports instead of loading the Settings panel, which stalled the browser runner. Behavior is unchanged. README overview and onboarding are unchanged.
