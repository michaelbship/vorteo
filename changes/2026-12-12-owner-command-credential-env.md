### Security

- Owner commands no longer inherit credentials from the daemon's environment. Variables whose names mark a key, token, personal access token, secret, password, credential or cookie, such as the daemon password, provider API keys and OAuth tokens, the Copilot `GITHUB_PAT` and the speech keys, are removed before the command starts, so `! env` cannot hand them to the agent or write them into the thread. The login shell still loads the owner's own profile.

### Documentation

- Record owner commands as the one accepted exception to the rule that the daemon password check is not proof of the owner, with the residual risk, until #525 lands.

### Tests

- Owner command tests run with an empty home and a plain shell, so a host's login profile no longer adds output or start-up delay.

## Maintenance review

Updated the owner commands entry in the inventory for the credential filter and the recorded #525 exception. The test isolation changes no product behaviour.
