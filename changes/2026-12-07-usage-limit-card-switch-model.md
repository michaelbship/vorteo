### Improvements

- When the usage-limit card names a model whose own limit ran out, its switch button reads "Switch model or account", since another model on the same account also works. Account-wide limits keep "Switch account".

## Maintenance review

Revised "Automatic resume after usage limits" in the customizations inventory. Interface only; the button opens the same profile picker and keeps its test id, and the new wording appears only where the card already names a model (hosts that advertise `claudeModelFamilyLimits`). README overview and onboarding are unchanged.
