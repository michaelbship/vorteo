### Fixes

- Tested at session level: the daemon's reply to the owner's new thread names the account and profile it ran on, both when it was routed and when it started unrouted after the routing deadline. The app remembers "last used" from that reply.
- Tested: when the app retries a launch the owner placed on an account (same message, the pick kept), the daemon judges the retry like the first try and never stores the pick.

### Known limitations

- None new. The app, storage and launch-path limitations are listed in their own notes.

### Tests

- `session.profile-route.test.ts`: the reply test fails with routing turned off; the retry test fails when the pick is not removed. The test client now registers its connection with an app version, as a connecting app does.

## Maintenance review

Merge of the app fixes into the launch path, plus session tests. No product code beyond the merged branch. Nothing new is stored in shared-settings state or the daemon config.
