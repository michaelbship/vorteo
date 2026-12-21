### Fixes

- Publish the generated settings schema with profile Node access and the optional permission level.
- Use the sanitized Git environment when syncing private skills through a Forge tool.

## Maintenance review

- Generated the public schema from the server's persisted settings schema and kept its existing wire fields optional.
- Updated the saved subscription routing test to exercise account order. The saved line still names its original provider and model.
- Verified that private-skills Git invocations use the same sanitized process environment as the daemon's other Git calls.
- Updated the attachment summary icon stub for Layers and the shared session storage stub to read through its existing record fixture.
