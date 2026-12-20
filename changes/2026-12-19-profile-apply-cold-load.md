### Fixes

- Report a conflict if a stored thread starts opening while a saved profile change is being applied. The owner can retry once it opens.

## Maintenance review

- Profile apply checks for a live thread or an in-flight cold load immediately before saving the stored update. A live thread is updated through its lifecycle lane. A cold load already underway can finish without the apply reporting an update that the load would overwrite.
- Verified that a stored thread opening with a wider permission mode cannot make a concurrent narrowing report success.
