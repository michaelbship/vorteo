### Features

- A conversation that runs on its own settings, such as an imported one, says so at the top of its profile menu and offers Save these settings as a profile, unless a saved profile already has the same settings. It opens the profile editor already filled with the conversation's provider, model, reasoning level and permissions, so they can be kept as a profile without retyping them.

## Maintenance review

Updated the Responsive profile selection entry under Projects, devices and interface in the customizations inventory. App only: the menu line and entry appear only when the profile button captions the conversation's own settings and no saved profile matches them. The editor's create-from-model seed now also carries reasoning and permission mode, covered by one form-model test that fails without it. README overview and onboarding are unchanged. Source only; not installed.
