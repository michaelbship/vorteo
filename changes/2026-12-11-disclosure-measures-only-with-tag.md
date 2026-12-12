### Changes

- Card headers measure their title only when they carry a tag (today only the folded System section's "Update ready"). Other cards, such as those in the agent stream, no longer render once more to store a width. Nothing visible changes.

## Maintenance review

App only, review N1 of the System section (d80f788a4): `CardDisclosure` (agent-stream/card-disclosure.tsx) attaches the title's `onLayout` only when `titleTag` is set. A unit test (card-disclosure-title-tag.test.tsx) checks that a disclosure without a tag gives its title no layout handler, and that one with a tag does.
