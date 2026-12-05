### Fixes

- Screen readers now hear a sidebar service mark's real label, such as "Service web running", where they heard an untranslated key.

## Maintenance review

The service mark's accessible label asked for a translation key that does not exist (`workspace.status.*`); the strings live under `sidebar.workspace.status.*`. The key is corrected, and a test now checks that it names a string in the English resources. Interface only. The customizations inventory and README need no updates.
