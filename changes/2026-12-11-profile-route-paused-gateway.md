### Fixes

- While saved gateways are paused (their settings file could not be read when Vorteo started), a new thread on a profile no longer runs on a gateway, and its refusal says what is true: "<gateway> isn't set up on this installation right now. Pick another account. If its gateway settings were just restored, restart Vorteo." Before, a pressed gateway was refused as "isn't available any more", and a profile with no model of its own suggested picking the gateway, which would then be refused. A gateway that was really removed still gets the removed-account message.

## Maintenance review

Daemon profile route only (`agent/create-agent/profile-route-launch.ts`): the refusal text for a gateway the installation does not bind right now, and the pay-per-use hint for it; no protocol or stored change. Launches that carry no profile are unchanged (loose end `gateway-paused-launch-without-profile`).
