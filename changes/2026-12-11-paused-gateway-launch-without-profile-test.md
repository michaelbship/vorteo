### Test notes

- `session.profile-route.test.ts`, "paused gateway, a create with no profile: refused by provider admission, nothing launched", pins what the daemon already does (review N1). While the saved gateways are paused, the installation binds no gateway on this server. A create that carries no profile and names the gateway account is refused by the installation's provider admission ("The provider needs a unique shared catalog binding in this environment."), before anything launches. The gateway's kept key is not used.

## Maintenance review

Test only; no product code changes. The refusal text is technical; making it match the profile route's "isn't set up on this installation right now" is the loose end `gateway-paused-launch-without-profile`. README overview and onboarding are unchanged.
