### Maintenance

- Withdraw this branch's lower workspace retention limits before release. Web keeps up to ten mounted workspaces for ten minutes, as on `main`. Workspaces with unsaved panel changes still stay mounted beyond those limits.

## Maintenance review

Restored the upstream retention constants and upstream's retention test cases unchanged. The unsaved-work unit case and the browser eviction case now exceed the restored count limit, and the group-member pane case checks the ten-minute deadline. The Explorer retention guide, the earlier change fragment and the interface inventory state the restored limits. The overview and onboarding are unchanged.
