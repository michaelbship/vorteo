### Fixes

- A Host upgrade set to wait for current work now queues new turns before checking whether the Host is idle. New work can no longer keep a ready upgrade waiting indefinitely.

## Maintenance review

- The installer and source upgrade paths share the existing Host admission controls. The coordinator records the hold before requesting it and retries release after an interruption. The same deadline applies across changes in the number of running turns.
