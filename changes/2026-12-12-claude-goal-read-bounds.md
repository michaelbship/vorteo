### Maintenance

- Reading a Claude thread's goal now has one time limit from finding the transcript to the end of the read, and counts only attachment records, as Claude Code does.

## Maintenance review

Review follow-up to the Claude goal reader, before release. The ten-second limit now covers finding the transcript as well as reading it, because finding it may walk every project of the account; a read whose time ran out is an error, never "no goal". The reader counts a `goal_status` only in an attachment record, as Claude Code does, so another record that nests one cannot clear an active goal. The transcript reader test gains one case for each. The inventory entry is unchanged and still accurate. Daemon only; not installed.
