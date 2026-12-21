### Fixes

- `vorteo-artifact:` links now open from Open questions, checklist task details and journal entries, not only from the conversation.
- Artifacts cards and Live previews update as soon as any thread publishes, rates or removes an artifact.
- Antigravity's Paseo tool names are recognised, so its artifact tiles appear like the other providers'.

### Fixes

- An Artifacts card or Live previews list catches up to a change even when its first load started before the change and finished after it.
- A failed rating no longer brings back an artifact removed, or hides one published, while the rating was being saved.
- A bare `vorteo-artifact:` link followed by punctuation of any script, such as a Japanese full stop, opens.

## Maintenance review

Built on this repository's conversation link handling (#1101) and viewer: `LinkedText` routes artifact links to the nearest `ArtifactLinkProvider`, which now covers the whole agent panel, is carried through pane portals and modal sheets, and has a `lazy` mode that keeps the gallery query, review read and change subscription off until the first link is opened. A separate stale-gallery lookup for conversation links is not added, because this repository's link opener already fetches the current gallery. Protocol: `previews.changed` as a session event, optional `subscriptionId` on the notice and the `previewsChangedEvents` capability, under `COMPAT(previewsChangedEvents)`; the client subscribes only when the capability is present; the app shares one subscription per client across mounted galleries. Tests: link parsing, preview change following, client capability gate and tool-name normalisation. Protocol compatibility guide, preview gallery guide and inventory updated; README overview unchanged.

Review fixes. After a `previews.changed` notice the follower checks the cached revision again once each refetch settles and refetches at most twice more while it is still behind. A failed rating restores the earlier gallery only while its revision is still current, otherwise it refetches (`ratingRollback`). A bare artifact link matches only the version id alphabet. Each fix has a test written to fail first. Inventory and README unchanged.
