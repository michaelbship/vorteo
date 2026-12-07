### Fixes

- An artifact link in a conversation no longer says the artifact is missing when it was published moments earlier, and the tile appears where the agent published. Both now ask the computer running Vorteo again instead of trusting an old list.

## Maintenance review

The daemon announces artifact changes with a `previews.changed` broadcast that app windows using owned subscriptions refuse, so the app's copy of a thread's gallery stayed as it was when the thread opened. The conversation tile and the `vorteo-artifact:` link now look a missing version up on the daemon once before falling back or reporting it removed, and the browser tab for a link is opened during the click. The model test gains one case table for the lookup. The previews gallery guide notes the lookup and, under Limits, that the Artifacts card does not update when another thread publishes; the Open artifacts from the conversation inventory entry records the lookup. Delivering the notice itself needs a protocol change and is left for a separate change. README unaffected.
