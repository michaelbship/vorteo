### Maintenance

- Bring Clear finished's one finished rule and result line up to date with `main`'s faster subagent lookups and shared state words.

## Maintenance review

`main` now indexes each host's managed children once per agents map and counts the sidebar's working children without building rows. Clear finished's child index, which also decides whether the workers below a row are finished, reads that cached index, so repeated lookups still do not walk an unchanged map. The sidebar count keeps `main`'s counting and checks pending archives by host and thread, the key the count compares. Row state words and the tooltip's status key read the shared group rule's bucket. The worker inventory entry keeps both sides' text.
