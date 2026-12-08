### Fixes

- Build queue thread colours are kept apart by hue, so neighbours such as red and orange no longer appear together while another colour is free.

## Maintenance review

The first near-twin rule used fixed pairs and still put red beside orange in the processor-budget picture. The rule now skips any colour within 30 degrees of hue of one in view, with hues read from the identity palette. The model test gains a red and orange case, which failed under the pair rule. The inventory's Build queue card entry is updated. README overview and onboarding are unchanged. Not installed.
