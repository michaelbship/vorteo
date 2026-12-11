### Fixes

- A hold beside a gateway whose catalog is still loading now says what is true. Before, it said "no account offers it" when the subscriptions lacked the model and the gateway had not been checked yet. Now it reads, for example, "Opus: Work and Home don't offer it. Studio is still loading and is pay-per-use; pick it yourself to use it." The launch still waits, and the gateway is never used unchosen.

### Known limitations

- None new.

### Tests

- Session test for that exact state (subscriptions ready without the model, the gateway still loading): it failed on 56760f1fc with "no account offers it". The two earlier loading-gateway tests now expect the new sentence.

## Maintenance review

Launch path only: the hold text and the resolver's list of accounts that lack a model beside a loading gateway. Nothing new is stored; no protocol change.
