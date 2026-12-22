### Maintenance

- Let the browser test for installation profiles in Settings load again now that Settings holds the folder settings.

## Maintenance review

Test only. The test replaces the toast context, and its stand-in lacked `useOptionalToast`. Settings now reaches that name through the folder settings, their folder menu and the sidebar's pin hook, and a browser module that imports a missing name does not load. The stand-in returns no toast, as the hook does outside a provider. README overview and onboarding are unchanged.
