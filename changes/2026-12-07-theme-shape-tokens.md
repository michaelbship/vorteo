### Maintenance

- Moved the fixed corner, toolbar and tab sizes into theme shape tokens and seven quiet status marks into signal tokens. Every built-in theme resolves them to its previous values, so nothing looks different.

## Maintenance review

Interface refactor only; no visible change and no protocol, daemon or storage change. A serialized comparison shows the six built-in themes and both plugin slots resolve to the same values as before. Each `ThemeShape` field names exactly what it moves: panel and control radii, sidebar control, header, split-button and tab heights, tab padding and the gap inside a tab. The tab-width measurement now reads the theme's tab content gap instead of a separate constant, and the sidebar toolbar fit takes an object argument. The design and Unistyles guides describe the tokens. The inventory is unchanged: nothing a user sees changed. README overview and onboarding are unchanged. Source only; not published or installed.
