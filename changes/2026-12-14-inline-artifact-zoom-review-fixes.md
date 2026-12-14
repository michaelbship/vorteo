### Fixes

- Clearing or removing an enlarged inline artifact now resets the zoom sheet cleanly instead of reopening later if another version is published under the same key.
- Switching versions or opening an artifact in the browser from the inline zoom sheet marks the viewed version seen so the workspace review dot clears consistently.

## Maintenance review

Keys `ThreadArtifactsProvider` by `${serverId}:${agentId}`, clears `zoom` when its lineage disappears from the loaded gallery, and passes a `markSeen`-wrapped `openInBrowser` plus `onViewVersion` into `PreviewZoom`.
