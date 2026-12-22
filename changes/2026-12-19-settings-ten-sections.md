### Interface

- Settings has ten sections in four groups: AI (Profiles, Accounts, Voice), Work (Projects, Nodes, Tools & Skills), This device (Appearance, Chat & Input, Host Connection) and System (Host & Updates). Account order and "New threads open on" sit under Accounts; installation identity and one Advanced group sit under Host & Updates; the retired Default environment row is gone, and its stored value is left untouched.

## Maintenance review

Optional and separable: this and the next Settings commits can be dropped without touching anything before them. Rebuilt on the existing catalog: the `browserOnly` field, Web Push entry, desktop-only notification entries, removed Dev container entry and terminal hooks in the metadata pane's Advanced group are all kept, and the existing words stay ("New workspace", "Workspaces", "Metadata generation", "Legacy container", "Home", "This device"). On a phone, choosing a search result shows that result's section, and Enter in search opens the same page as a tap, drill-ins included. Pane ids are unchanged, so every in-app jump target still resolves, and every retired section's address resolves through legacy slugs (catalog test). A large layout browser test is not included; the catalog test keeps the existing mapping for the legacy Dev row. Updated the "Unified settings navigation" inventory entry. The README's "Find any setting fast" line describes the ten sections and four groups.

The Accounts page keeps the existing rollover controls and grouped provider sheet beside Spending. Metadata and paid-usage links use the regrouped section IDs.

The workspace naming prompt links to Tools & Skills, and the English and Chinese Metadata generation help pages send readers there.

The Accounts page imports the existing rollover card once.
