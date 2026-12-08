### Improvements

- The message bar's profile button leads with the model and reasoning level a conversation uses, such as "Opus 5.5 · High", then its permissions and account, or its profile's name when one is attached. A phone shows just the model and level. The provider's default model, a model an import was given as a default, and a level nothing recorded are marked "(default)", a model the catalog no longer lists is shortened from its ID, and a conversation never reads "Choose profile".

## Maintenance review

Updated the Responsive profile selection entry in the customizations inventory and the launch presets guide. App only: the caption order, default marks and ID shortening, gated on the daemon's `agentDefaultModel` capability for the model mark. The profile-attached order is one constant, `PROFILE_CAPTION`, for the owner's choice. Existing caption tests were updated to the new order and one browser assertion to the new spoken label. README overview and onboarding are unchanged. Source only; not installed.
