### Interface

- Edit project has a colour picker on hosts that save project colours. The project's lettered badge uses its saved colour; built-in themes still draw project icons in grey, and a theme that asks for colour project icons shows it.
- Project colours survive reloads: cached rows written before colours existed are fetched again once, and cached threads stay.

## Maintenance review

Scope: `styles/project-colors.ts` (resolution of saved and automatic colours, the 20-colour ring), `project-icon-view.tsx`, the edit form and sheet (gated on `projectColors`), project settings, the session store and replica cache (colour carried, one-time refetch of colourless cached rows), and three strings in nine languages. An owner-chosen colour does not bypass a theme's grey filter, so built-in themes paint as before. Tests: the reload migration in the replica cache, colour resolution and ring order, and the edit form. No colour-value assertions; fixtures use neutral project names and paths. Added the "Project colours" inventory entry.
