### Improvements

- Installation journal steps on a macOS Host no longer start a Python process to take their lock. The daemon takes the same kernel lock itself while opening the lock file, which cuts the lock step from about 50 ms to under 0.2 ms and stops pausing the daemon for it. Linux is unchanged.

### Upgrade notes

- On macOS, if the installation state folder is on a file system that grants file locks without enforcing them, journal steps are now refused with "Bootstrap storage lock is not enforced" instead of running without protection. Keep installation state on a local disk.

## Maintenance review

macOS only; no protocol or stored-data change. `journal-kernel.ts` takes the journal's `flock` through `open` with `O_EXLOCK|O_NONBLOCK` on macOS, waits on the helper's schedule without yielding, and confirms on every acquisition that a second locked open is refused; off macOS it runs the Python helper as before. The lock file, lock type and owning descriptor are unchanged, so earlier releases and this one exclude each other. `coordinator-bootstrap-journal.ts` now receives an already locked descriptor from `openLock` and no longer locks it a second time, which also removes one redundant helper start from the first transaction in a new state folder on Linux. An unenforced lock is refused with its own message and one line in the daemon's error output; every other lock failure still reports "storage is busy". Drive flushes are untouched. `coordinator-bootstrap-journal-lock.test.ts` adds real-lock cases for both directions against the previous helper, a killed holder with a surviving child, the platform gate, a new folder, foreign lock content, a two-process race from an empty folder and the refusal. Installation reference updated; README overview and onboarding are unchanged.
