### Features

- Each layout setting in Appearance has its own Reset, which returns that one setting to not set and leaves the other layout choices and Content width alone.

## Maintenance review

App only. A row's Reset stores "not set" for its own key through the same save path as a pick, so the row shows the stock value again; the group's Reset still clears them all. A failed save says so on the row. The test renders the rows against the settings cache and storage, resets one setting, and checks that another setting and Content width keep their values. A second case in the same file renders the rows before the stored settings load and checks that a row shows this device's value from the startup copy, which guards the first-frame read added to the setting reader in the registry commit; it is the first test that renders a layout reader. Updated the "Layout settings" inventory entry. README overview and onboarding are unchanged. Source only; not published or installed.
