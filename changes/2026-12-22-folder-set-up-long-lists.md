### Fixes

- Setting up the folder sidebar no longer holds the Host up when a Project has thousands of Spaces.

## Maintenance review

Placing each new folder scanned its whole list and the whole planned order again, so a set-up slowed with the square of the list. The lists and planned orders of one patch are now indexed once in `sidebar-tree.ts`, for set-ups, creates, restores and moves alike. The app's plan in `setup.ts` drops two repeated copies of the same kind. With 10,001 Spaces in one Project, applying the set-up went from 19 s to 0.09 s on one Linux machine. The resulting order is unchanged: random patches and plans gave the same result as the code before. The existing test with 10,001 Spaces, which ran close to its 5-second limit, covers the size. The inventory, README overview and onboarding are unchanged.
