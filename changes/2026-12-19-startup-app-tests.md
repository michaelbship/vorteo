### Maintenance

- Check that provider snapshot updates refresh active command lists once and give the attachment summary's storage fake the synchronous settings read used at startup.

## Maintenance review

The provider snapshot tests now wait for the refresh started by the push instead of issuing a manual refresh. The attachment summary test still starts with no saved settings. This updates existing tests only. The inventory and README need no changes.
