### Improvements

- When a Claude limit covers only one model family, the usage-limit card says so: "Work account has reached its Fable limit; its other models still work."

## Maintenance review

Revised "Automatic resume after usage limits" in the customizations inventory. Interface only; it reads the optional `UsageLimitHold.claudeModelFamily` and words "other models still work" only on hosts that advertise `claudeModelFamilyLimits`. README overview and onboarding are unchanged.
