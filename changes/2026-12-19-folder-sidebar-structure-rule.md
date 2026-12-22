### Features

- Add the one rule that decides which sidebar a device draws: the folder sidebar when the Host that keeps the sidebar says it can file threads, the existing sidebar for an older Host, and the Host's last answer while a reload waits for it. A Host that cannot be reached and was never asked gets the existing sidebar, drawn from what the device has cached, so loading always ends. A remembered answer that is not a plain yes or no counts as nothing remembered. It is a check of the Host's capability, never a setting. Nothing draws from it yet.

## Maintenance review

Added the "Folder sidebar" inventory entry, marked as model only. One test file covers the rule's cases, each named for its case; the two for a Host that cannot be reached were shown failing first. Nothing stores or reads the remembered answer yet; `readRememberedStructure` is the strict reader for the code that will. No stored data or wire shape changes. README overview and onboarding are unchanged.
