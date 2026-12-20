# Protocol validation

Zod defines the WebSocket schemas and their TypeScript types. The daemon validates requests with Zod. Clients run synchronous parsers generated from the same schemas before sending requests and when receiving messages. The compiled client and WebSocket validator entry points load neither Zod nor the message schema module.

## Runtime path

`packages/protocol/src/validation/ws-outbound.ts` checks the envelope and its session tag, then dispatches to the parser for that tag. Unknown tags fail validation. Nested issues include the complete path from the envelope, including issues in failed union branches. The error exposes issue details without logging the input.

The generator shares parsers for repeated subtrees. Each parser references its children by identifier. This keeps the generated code small and avoids a single hot function that caused V8 to allocate hundreds of megabytes during optimization. Node, browsers and Hermes use the same synchronous path, so a rarely used message cannot overtake another message during startup.

Ordinary inbound objects preserve unknown fields for newer daemon versions. Strict objects and typed catchalls still check extra fields. The pull request timeline payload keeps its previous Zod key policy, so a review normalized to a comment loses review-only fields. Client request and status parsers apply the schema's key policy, including stripping unknown fields. Provider model normalization stays in the consumers that need it.

## Generation

The protocol package runs `scripts/generate-validation-aot.mjs` before building, typechecking or testing. Run `npm run generate:validators --workspace=@getpaseo/protocol` to regenerate manually. The watcher checks both outputs for freshness at startup and watches schema sources. Published packages include the compiled output.

- `codegen/schemas.ts` loads the authoring schemas together so the compiler can identify compatibility effects by reference. The generator uses the pinned zod-aot loader and effect compiler.
- `src/generated/validation/ws-outbound.aot.ts` contains shared parser functions, session dispatch and typed client validators. `src/validation/compiled.ts` provides the runtime operations.
- `src/generated/validation/ws-outbound-schema-metadata.ts` contains client constants extracted at build time. Both generated files are ignored by Git.

## Schema rules

Use structural schemas. Prefer a discriminated union when the options share a literal tag. Keep normalization in explicit consumers. The compiler rejects unsupported schema kinds, checks and transforms. Review changes to Zod's definitions and the effect compiler when upgrading either dependency.

Use primitive leaf defaults for new fields. Existing wire messages also default missing lists and objects. Use only JSON literals for defaults and prefaults. The generator checks the source because Zod exposes a getter for both constants and factories. It emits a fresh expression at the point of use, including nested arrays and objects. A default supplies the output directly. A prefault supplies an input that must still pass validation.

The compatibility list covers existing checkout and workspace normalization, timeline items and errors, attachments, server information and browser capabilities. Browser URL and project service port predicates are shared by the generated validators and the original schemas. The compiler emits the browser wait constraint and the pull request timeline prefault. Recursive JSON fields use a forward reference to the same parser at each depth. New effects need an explicit compiler implementation and a parity case.

## Verification

`packages/protocol/tests/validation/ws-outbound.test.ts` compares generated files with fresh generation and checks the session tag list against Zod. It exercises defaults, malformed messages, nested issue paths, union dispatch and compatibility rules. The client tests trace both compiled entry points in a clean Node process and check production app imports. Build the client before running those tests.
