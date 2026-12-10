### Fixes

- Claude Code gateway launches recheck credential isolation at the final process boundary when starting or resuming a thread.
- Gateway catalogs honor the gateway’s advertised models and apply the retry interval after failed requests.

### Known limitations

- `gateway-key-in-agent-env`: a gateway key sits in the Claude Code process environment, so tools the agent runs can read it, and an open session keeps it after the key is withdrawn.
- `gateway-no-session-host`: gateway threads run in the daemon process, not the session host, so they do not survive a daemon restart.

## Maintenance review

Updated the model gateway accounts inventory and provider documentation to describe launch credential isolation, advertised model overrides, and retry behavior.
