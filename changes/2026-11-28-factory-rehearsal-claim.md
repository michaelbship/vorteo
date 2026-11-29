### Maintenance

- During review rehearsal, Factory may create only the assigned issue branch at the base commit recorded in its pending claim.

## Maintenance review

The issue-bound GitHub port checks the saved claim before forwarding the request. The regression test also verifies refusal for an unscoped client, another issue, a tag, a changed base and a claim already held.
