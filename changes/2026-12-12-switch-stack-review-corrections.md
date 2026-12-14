### Maintenance

- Regenerate the published configuration schema so it lists the Claude `memoryPool` setting.
- The Claude rollback test now injects its rename failure when the temporary folder sits behind a symbolic link, as on macOS.
- The profile-switch sheet browser test checks a sentence the current warning still contains.
- The temporary provider home now explains that its synthetic API keys stand for the host's environment and must stay hidden from provider environments.

## Maintenance review

Reviewed the Claude project memory pool entry, which now notes that the published schema lists the field. Its production code and the rollback code are unchanged. The other three changes touch tests only. README overview and onboarding are unchanged.
