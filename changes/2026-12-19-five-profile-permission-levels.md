### Features

- Saved profiles offer Read only, Ask first, Accept edits, Auto and No guardrails for their models. Each model shows its actual provider mode. When the chosen level is unavailable, the profile uses the nearest stricter mode the provider offers.
- No guardrails is marked in the chooser. A model whose permissions its provider decides is marked on the model line. A model with no compatible mode prevents saving the profile.

## Maintenance review

- Each model's resolved mode is saved for older readers. The optional string field and the thread-to-thread access ceiling keep their existing contracts.
- A Claude account without Auto steps down when the profile is edited and saved. If the account changes transport later, Claude reports its own launch error when that transport does not support the saved mode.
- Extended the existing resolver, access-table drift guard, draft save and editor browser cases. The README overview and onboarding still apply.
- The profile editor browser test chooses a level at desktop and tablet width. At phone width the list opens as a bottom sheet, which the browser test stubs out, so the phone sheet is checked in the Demo pictures.
- A chosen level's description shows once, below the Permissions field (the select gets only the label), so No guardrails keeps its red wording.
