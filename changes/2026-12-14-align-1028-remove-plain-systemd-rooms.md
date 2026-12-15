### Removed

- Removed the deprecated plain-systemd "room" environment runtime, container runtime verification, network-mode helper, fail-closed no-chats Host mode, privileged systemd system service option, and the two unshipped server-info runtime/no-chats protocol fields introduced in PR #1028.
- Retained `agent-principal.ts` for consolidated Host and legacy-Dev coordinator credential resolution, and restored legacy Docker Dev host-link compatibility without requiring a reported runtime field.

### Changed

- Re-pointed standing `Vorteo :: Builds` charter, `system-project/manifest.ts`, `docs/system-project.md`, `docs/vorteo-customizations.md`, and `skills/paseo/references/plans-and-delivery.md` toward Home Host + Workers execution.

## Maintenance review

Aligns PR #1028 with Vorteo's rootless Workers architecture while keeping all seven independent PR #1028 feature areas (compact MCP/skills and Open Questions, Build Queue canonical keys, standing Builds role, argv-secret and strict git isolation, foldable System needs attention card, polling/label performance, and non-room review hardening) intact.
