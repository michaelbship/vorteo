### Fixes

- Publish the `memoryPool` setting in the configuration schema, which the shared Claude memory pool added to the daemon's settings without regenerating the published file.

## Maintenance review

Regenerated `packages/website/public/schemas/paseo.config.v1.json` with `npm run generate:config-schema --workspace=@getpaseo/server` and the repository's formatter; the only difference is the `memoryPool` property. The test "the published schema stays current with the daemon's configuration schema" passes again. No runtime change. README overview and onboarding are unchanged.
