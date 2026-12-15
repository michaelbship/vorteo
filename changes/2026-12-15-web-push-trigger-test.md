### Maintenance

- Added a daemon-level test for question push delivery.

## Maintenance review

Maintenance review (2026-12-15): Test only, requested in review of the Web Push change. One case in the daemon smoke suite starts a password-protected daemon, subscribes two browser clients through the real requests, marks one as on screen, and asserts that a new question posts once to the other device's push endpoint and that a retried ask and an edit post nothing. It covers the path from the agent manager through the websocket server to the sender, which had no automated cover. No production change; the customizations inventory and README are unchanged.
