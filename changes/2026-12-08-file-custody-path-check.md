### Maintenance

- Check that a retained installation file's path is canonical without walking every folder of the path again for each of its parents. Custody decisions are unchanged; the suites that exercise them most run about a third faster (the maintenance authorization suite from 77 s to 50 s on an M1).

## Maintenance review

`retainServiceFiles` identified each retained file and each of its ancestors with `realpathSync(file) !== file`, which stats every component of the path, on every capture and recheck: about 580,000 file-status calls in one test. A path is its own real path exactly when it is absolute and normalized and no component is a symbolic link; every ancestor is already identified and refused when it is a link, so `path.resolve(file) !== file` gives the same refusals. One added test pins them on both versions: a path that is not canonical, a link as the file, a link as a parent, and a parent replaced by a link after capture. No protocol, stored-data or behaviour change. README overview and onboarding are unchanged.
