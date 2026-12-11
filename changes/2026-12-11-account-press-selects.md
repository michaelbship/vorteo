### Fixes

- Pressing an account in a new thread's profile menu now always selects it. An account none of whose saved profiles fits its models (a model gateway, say) used to be highlighted while the thread stayed on the previous account; it now starts on that account's default model and settings as the owner's pick, and the menu says so and offers "Use account defaults".
- A new thread's start rule no longer replaces an account the owner chose: it used to apply the account type's default profile afterwards, even one the account cannot run, and drop the owner's pick.

### Known limitations

- A workspace default account whose type's default profile does not fit its own models still starts on that profile. (`workspace-default-profile-catalog-fit`)

### Test notes

- The mounted new-thread test presses a gateway account whose catalog fits no saved Claude profile: the draft is on the gateway, on its defaults, with the owner's pick, and the create request carries both. It fails on the previous commit.

## Maintenance review

Two app files for the press (the menu's inline account press falls back to the account's defaults for any account a draft may start on, and the empty profile column says so on a draft), and one rule in the draft controls (the second start effect stands aside when the owner chose the account, as the first-session rule already does). The owner's flag reaches the draft controls through buildDraftAgentControls. No server, protocol or stored-format change.
