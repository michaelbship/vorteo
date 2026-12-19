### Fixes

- On web, a connection offer for a new or changed host always shows its confirmation: the sheet is part of the startup bundle again, so a slow download can no longer leave the request with nothing to answer or decline.
- Choosing a language and then switching back before it downloads keeps the latest choice instead of the earlier language.
- A Command Center opened just before entering Settings closes when Settings opens, even if its code was still downloading.

## Maintenance review

Scope is `packages/app/src/components/root-overlays/hosts.web.tsx` (the host confirmation sheet is exported directly; the Command Center host applies the Settings-entry close rule while its code loads) and `packages/app/src/i18n/sync-language.ts` (a change pending in i18next is compared with the new choice first). Found by an edge-case review; the host and language cases failed in focused tests before the change. Native is unchanged. The inventory gains one review line; README overview and onboarding are unchanged.
