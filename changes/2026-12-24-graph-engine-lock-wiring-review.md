### Maintenance

- A graph run that names a work item now begins and looks at steps only while this daemon knows it holds the lock, ends after two hours of not being able to read the lock, treats the same start call made twice as one, and always gives the lock back when it ends. No Host supplies locks yet, so none of this can run today.
- A run that names no work item is stored exactly as before, so an older daemon can still read it.

## Maintenance review

The second review of the shared lock ran 120,000 more operations through old, new and mixed-version Factory claim code and found them identical, and confirmed each earlier lock fix. It found five gaps in the run service's use of the lock, all fixed here, and two differences for runs without a work item that were reachable now: a repeated start call for a damaged record threw instead of answering "already", and planned files were stored without a work item. Both are back to the earlier behaviour, and the start tool says that planned files are kept only with a work item. Two faults in the unused job-claim repair are written into the guide as conditions before any Host supplies locks. The "Graph engine, first step" inventory entry is unchanged in scope. No wire message, setting or app change. This commit has not had its own review. README is unchanged because nothing a user can see changed.
