### Fixes

- New threads no longer fail to start because a skill's description holds an unquoted colon, such as `NOTE: read-only`. Vorteo now reads skill frontmatter the way Claude does, so a skill Claude loads is no longer refused as unverifiable.
- When a new workspace's first thread fails to start, the draft keeps the reason under the chooser until the next send instead of showing it only in a toast that clears itself, including after the draft reopens.
- Sending again from that draft can now change the account, profile, prompt or attachments. Previously any change was refused as a request conflict until the page reloaded.
- A launch refused for an unverifiable skill now names the skill's folder and the reason.

## Maintenance review

Updated the Reusable launch profiles and Profile skill selection entries, and the skill library guide's launch failure paragraph. Creation receipts gain an optional `placement` digest of the workspace part of a request; receipts written before this change stay non-revisable, so they keep the old conflict behaviour. No wire or protocol change. README overview and onboarding are unchanged.
