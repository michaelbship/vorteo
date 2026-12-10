### Maintenance

- A model gateway account's model list comes from its gateway's own model list, with size, id and timing limits, no redirects, one request a minute at most, and a rejected key never sent again until a new one is saved. Plain http needs this machine or the owner's opt-in, for the list and for launches. A failed refresh keeps the last good list and sets the provider snapshot entry's new optional `errorCode`.

## Maintenance review

"Model gateway accounts" in Accounts and reusable workflows describes the model list, its limits and the plain-http rule; it stays incomplete because nothing creates such an account yet. Providers describes the same; Protocol compatibility gains Provider error codes. No other inventory entry changes.
