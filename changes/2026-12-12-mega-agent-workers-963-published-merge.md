### Maintenance

- Merge #963's published head, with #836's, into the agent and workers group, so the group stacks on exactly the heads under review there.

## Maintenance review

No inventory change. #963 now forwards its native session operations through one helper in the session host's client wrapper; the merge keeps that helper and adds the Claude goal members to it, in place of the group's own helper, so every member still forwards once.
