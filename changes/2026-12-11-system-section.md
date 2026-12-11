### Changes

- "System needs attention" is now its own foldable section in the sidebar, above Open questions. A waiting Vorteo update sits inside it as a compact card: the title, one summary line, one muted line (what restarts, about how long, safety snapshot first), and Details for the full text. Install now, Install after current work, Skip this release, Release notes and View status work as before.
- With the section open, each other thing the installation needs is one line that leads to its Settings card, followed by "Open System health ›".
- Folded, the section shows an "Update ready" tag beside its count when an update waits. Folding never skips or decides a release, and a new release does not open the section by itself. The device remembers the choice like the other sections.
- The narrow rail keeps its icon and tooltip.

### Known limitations

- The provider, primary connection and update rows of the System health list are counted in the badge but have no line of their own in the section; "Open System health ›" reaches them. (`system-section-extras-not-listed`)
- With no Settings page open, a line whose fix is a card on the health page opens the System health list rather than the card itself. (`system-section-card-route`)

### Rollback

- The only new stored value is the section's open or folded state on the device (`globalSystem` in the sidebar panel state). An older build drops the key it does not know and shows the update below Open questions as before.

## Maintenance review

App only. components/sidebar/global-system-card.tsx is the new section; GlobalCard gains a `foldedTag` prop and the kind "globalSystem". The update card leaves the Open questions section (open-questions/global-card.tsx) and gains a compact form (open-questions/installation-update.tsx). The sidebar's "System needs attention" button (InstallationRestartBanner) now renders only in the rail; its count rules are shared with the section through useSystemAttention in execution-installation/panel.tsx, and the update's own health line is left out while the update card shows, so nothing is counted twice. No protocol, server or stored setting changes beyond the panel state key.
