### Maintenance

- On macOS, a cached dependency install is cloned into a checkout or a Host release with one call for each dependency folder instead of one call per file. For an install of 165,000 entries the step took 3 seconds instead of 51 on the same Mac. The resulting tree has the same files, links, permissions and bytes. Where the call is refused, the file-by-file clone runs as before.

## Maintenance review

Revised "Shared dependency installs" in the customizations inventory. `scripts/lib/dependency-cache.mjs` gains `cloneDirectory`: one `clonefileat(2)` for the whole folder through the system Perl, since Node cannot clone a folder, then `cp -c -R` when that fails. No new stored copy, key or check; the existing completeness check after a clone is unchanged. Measured on one Mac under load: 50.9 s before, 3.0 s after, back to back; the two trees compared entry by entry (146,880 files, 17,670 folders, 233 links) differ only in folder and link modification times, which the one call keeps from the cached install. Not tried on Intel Macs or on a volume that is not APFS; both take the fallback. README overview and onboarding are unchanged.
