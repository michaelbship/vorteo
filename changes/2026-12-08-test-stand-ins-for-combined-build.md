### Fixes

- Two app test files load again on the combined build: their stand-ins now include the Build queue card's icon and the two newer dialog footer parts.

## Maintenance review

Test support only. `attachment-summary.test.tsx` mocks the icon library by hand and lacked ChartGantt, which the Build queue card imports; `factory-project-actions.test.tsx` mocks the action footer by hand and lacked ActionFooterLeading and ActionFooterTrailing, which dialogs on its import path now use. No shipped behaviour changes and no inventory entry changes.
