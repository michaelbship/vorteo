### Performance

- Reuse private Metro transforms when a protected Host source build retries the same approved snapshot with matching build inputs.
- Hash up to four web artifact files concurrently while preserving manifest order during build and publication.

## Maintenance review

Reviewed protected source builds and web publication. The coordinator retains one completed Metro cache for a matching retry. Tagged installation builds keep their existing export path. The same files and digests bind the export to its manifest.
