### Fixes

- Keep the Factory recovery job visible while its marker holds the build slot.
- Make room for the Build queue heading in compact conversations.

## Maintenance review

The queue publishes recovery status when a reservation binds a container. The daemon checks whether the marker still holds the slot before returning that row. Compact headings keep the count badge and omit the separate count text. The build guide and inventory explain these changes. README overview and onboarding are unchanged.
