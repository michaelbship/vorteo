### Maintenance

- Test that repeated "Continue with recorded context" recoveries keep one bounded handoff record and that a later native carry keeps it.

## Maintenance review

Test-only change in the profile-switch suite. It covers a bounded handoff followed by two recoveries and a native carry, and fails if recovery stacks a second record or a carry drops the record. Account switching in the customizations inventory now states this behavior. Production code and the README overview are unchanged.
