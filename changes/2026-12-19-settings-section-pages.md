### Interface

- Each desktop Settings section opens on its own page. The section list folds away on narrow windows, and search still finds settings across every section.

## Maintenance review

Scope: `settings-screen.tsx` and `settings/settings-scroll-page.tsx` render the section the navigation request names; `settings/navigation-model.ts` and `use-settings-navigation.ts` open a search result or jump on its section's page and fold the section list on narrow windows (Back opens it); `settings-catalog/catalog.ts` supplies the targets. Tests: the navigation model's desktop jump (failed on the continuous page first). The README line changes "one scrolling page" to "its own page"; the Settings navigation inventory entry is updated. Section pages use the existing catalog, legacy addresses and pane targets. Optional: drop this commit to keep the continuous page.

The detail page provides its measured bounds to the Profiles editor for its list and editor layout.
