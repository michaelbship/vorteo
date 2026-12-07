### Fixes

- A failed Vorteo update stops asking for attention once the Host has been installed again at that release or newer, by any route, including the installer. The coordinator now reports the installed Host version its update check already uses.
- The newest failed update, shown as the installation status, now offers Dismiss where Fix lands; before, nothing could clear it except a later successful update.
- Failed updates name their release in plain words, say whether anything changed and what clears them.

## Maintenance review

Updated the System status and restart controls entry for failed updates that clear themselves and the Dismiss on the newest failure. Adds one optional field, `current.version`, to the upgrade status reply; older apps ignore it and older coordinators keep the earlier rule. Needs the updated coordinator, so a Host restart through the tracked installation workflow. README overview and onboarding are unchanged.
