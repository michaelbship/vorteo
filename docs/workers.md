# Workers (`vorteo-worker` / `vorteo-node`)

Vorteo Workers decouple permanent conversational state from compute capacity. One Vorteo **Home Host** owns all conversations, journals, checklists, previews, artifacts, and LLM provider credentials. Any number of macOS or Linux machines — or converted containers — run a lightweight, zero-dependency Go daemon (`vorteo-worker`, compatibility alias `vorteo-node`) that exposes audited command execution, scoped filesystem operations, resumable multi-gigabyte file transfers, and live resource telemetry over pinned TLS 1.3 mutual TLS.

One Worker machine can serve multiple independent Vorteo Hosts simultaneously, sharing CPU, memory, and GPU headroom through Dominant Resource Fairness (DRF) with a 24-hour half-life usage ledger, a 4-rung pressure ladder, a decoupled local pressure socket for inference servers such as `oMLX`, and OS user-account isolation.

---

## 1. System Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients (Web / PWA / Desktop / CLI)"]
    UI["Settings -> System -> Workers\nStage 1 Multi-Select Workers Picker\n4-Step Legacy Dev Migration Wizard"]
    CLI["vorteo worker (alias: node)\nls | pair | register | refresh | audit | drain | resume | rm"]
  end

  subgraph Home["Vorteo Home Host (Permanent Conversations & Provider Credentials)"]
    WS["WebSocket RPC Server\nnodes.* (features.executionNodes)"]
    Tools["Agent Tools (Default-Deny)\nnode_status | node_exec\nnode_fs | node_transfer"]
    Reg["ExecutionNodeRegistry\nPinnedNodeAgent (TLS 1.3 mTLS)\nFingerprint-Scoped Audit Witness\nRoot-Bound POSIX dir_fd Transfer"]
    Mig["Legacy Dev Migration Engine\nInert Allowlist + Content SHA-256\nVersion-Pinned Payload Staging"]
    UI --> WS
    CLI --> WS
    WS --> Reg
    Tools --> Reg
    UI --> Mig
  end

  subgraph WorkerA["Worker Machine A (macOS / Linux)\nProfile: full-user | scoped-user | multi-tenant-system"]
    API["TLS 1.3 Pinned mTLS Server\n+ Reverse-Dial Tunnel Client"]
    Sched["DRF Fair-Share Scheduler\n24h Half-Life WAL Ledger\n4-Rung Pressure Ladder"]
    Hook["Local Unix Socket\npressure.sock (mode 0600)\n(oMLX / external inference)"]
    FS["Scoped FS & Chunked Transfer\nGo os.OpenRoot / _fs-helper"]
    Audit["Monotonic ECDSA P-256\nHash-Chain Audit Log"]
    Upd["Ed25519 Self-Updater\n60s Health-Checked Rollback"]
    API --> Sched
    Sched <--> Hook
    API --> FS
    API --> Audit
    Sched --> Audit
    FS --> Audit
  end

  subgraph WorkerB["Worker Machine B (Shared Mac Studio / Linux Box)"]
    API2["Independent Tenants\nHost 1 -> os-user alice\nHost 2 -> os-user bob"]
  end

  Reg <== "Tailscale / LAN\nPinned ECDSA P-256 mTLS (Wire v1)" ==> API
  Reg <== "Tailscale / LAN\nPinned ECDSA P-256 mTLS (Wire v1)" ==> API2
```

### Core Design Principles

1. **Permanent Home, Stateless Workers:** LLM credentials, provider CLIs (Claude Code, Codex, Antigravity, Pi), and permanent thread history live only on the Home Host. Remote Workers never need desktop AI tooling installed.
2. **Zero-Dependency Go Binary:** `tools/vorteo-node` builds solely on the Go 1.24 standard library (`go.mod` has zero third-party dependencies) for `darwin/{arm64,amd64}` and `linux/{arm64,amd64}`. OS primitives sit behind `internal/sys` so Windows support can be added without rewriting the daemon core.
3. **Docker-Free Host Default:** Fresh Vorteo Host installations (`install.sh`) default to Host-only (`devContainer: false`). Optional Dev containers remain available via `--dev-container=yes`, and existing legacy Dev installations can migrate conversations to Home and either delete Dev or replace its daemon with a supervised Worker.
4. **Local Policy Authority:** Execution profile (`full-user`, `scoped-user`, `multi-tenant-system`), allowed roots, OS user mapping, and granted capabilities are enforced locally by the Worker machine. A remote Host can never escalate past the local grant.
5. **Independent Release Lifecycle:** Workers negotiate `wireVersion` (`1`) independently of primary Vorteo releases, ship under non-`v*` `node-*` tags with Ed25519-signed channel manifests, and self-update with automatic 60-second rollback.

### Standard Tech We Build On vs. What Is Unique in Vorteo

`vorteo-worker` intentionally avoids reinventing networking, cryptography, or operating-system isolation. Everything underneath is standard infrastructure; the custom layer is the thin, auditable bridge that turns remote machines into safe, fair-share compute extensions of one Home Host.

| Layer                               | Standard Tech We Build On                                                                                                                                                                | What Is Unique in `vorteo-worker`                                                                                                                                                                                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Network & Transport**             | Tailscale WireGuard mesh or local LAN, TLS 1.3 mTLS, HTTP/2 + JSON, Go stdlib `net/http` (`go.mod` has zero external dependencies).                                                      | Dual-direction pinned mTLS: single-use `vnode1.` pairing tokens with atomic replay-nonce consumption, hot-reloaded `peers.json` revocation checked per request, and an outbound reverse-dial tunnel for firewalled machines.                                                       |
| **Cryptography & Keys**             | Standard X.509 ECDSA P-256 certificates, SHA-256 digests, and Ed25519 signatures (same public-key foundations as SSH and TLS).                                                           | Exact SHA-256 DER fingerprint pinning with no CA chain or bearer passwords, plus a domain-separated canonical audit signature (`vorteo-node-audit-v1\x00` + raw UTF-8 record) verified live by a fingerprint-scoped Host witness.                                                  |
| **OS Isolation & Files**            | POSIX user accounts (`setuid`/`setgid`/`initgroups`), file modes (`0600`), kernel descriptor calls (`openat`, `O_NOFOLLOW`, `linkat`), and Go 1.24 `os.OpenRoot`.                        | Three locally locked, non-escalatable execution profiles (`full-user`, `scoped-user` with `exec` closed at HTTP 403, `multi-tenant-system` dropping privileges per tenant via `_fs-helper`), paired with grant-bound Host `dir_fd` transfer confinement.                           |
| **Scheduling & Process Control**    | POSIX process groups (`setpgid`), `SIGSTOP`/`SIGCONT` job pause/resume, OS priority (`taskpolicy`/`nice`), rusage/`/proc` telemetry, and standard Dominant Resource Fairness (DRF) math. | A multi-Host 24-hour half-life WAL usage ledger, a 4-rung pressure ladder that pauses background/borrowed jobs before throttling interactive work, and a decoupled local `pressure.sock` (`0600`) hook so inference servers like `oMLX` can reserve GPU/unified memory on the fly. |
| **Service Supervision & Packaging** | Native OS service managers (`launchd` on macOS, `systemd` on Linux, `supervisord` in containers) and static Go binaries.                                                                 | Independent `node-*` Ed25519-signed release channels, an atomic symlink self-updater with 60-second health-checked rollback, and a 4-step guided migration engine that moves legacy Dev container conversations into Home without copying executable state.                        |
| **Agent Architecture**              | Standard MCP/JSON tool calling and WebSocket RPCs.                                                                                                                                       | Permanent Home Host ("brain") vs. stateless multi-machine Workers: zero LLM credentials or desktop coding CLIs on remote boxes, default-deny per-thread Worker attachment, and parent-to-child attachment intersection.                                                            |

### Package & Module Map

| Layer                             | Location                                                                                             | Responsibility                                                                                                                                  |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Worker CLI & Entrypoint**       | `tools/vorteo-node/cmd/vorteo-node/`                                                                 | Subcommands (`init`, `link`, `unlink`, `peers`, `serve`, `status`, `doctor`, `service`, `audit`, `manifest`, `update`, `version`, `_fs-helper`) |
| **Wire Types & Pairing Tokens**   | `tools/vorteo-node/internal/protocol/`                                                               | Wire v1 structs, `vnode1.` pairing token encode/decode, capability & priority constants                                                         |
| **Identity & Pinned mTLS**        | `tools/vorteo-node/internal/identity/`                                                               | ECDSA P-256 keypair (`0600`), `ServerTLSConfig` / `ClientTLSConfig`, `peers.json` hot-reload, nonce replay protection                           |
| **Execution Profiles**            | `tools/vorteo-node/internal/profile/`                                                                | Local policy enforcement for `full-user`, `scoped-user`, `multi-tenant-system`, macOS TCC checks                                                |
| **DRF Scheduler & Pressure**      | `tools/vorteo-node/internal/sched/`, `internal/ledger/`                                              | Multi-tenant DRF queue, 24h half-life WAL ledger, memory admission, 5s process-tree accounting, 4-rung ladder, `pressure.sock`                  |
| **Scoped FS & Transfers**         | `tools/vorteo-node/internal/fsops/`, `internal/transfer/`                                            | Go 1.24 `os.OpenRoot` jails, dropped-privilege `_fs-helper`, 4 MiB resumable SHA-256 chunked transfers                                          |
| **Tamper-Evident Audit**          | `tools/vorteo-node/internal/audit/`                                                                  | Monotonic ECDSA P-256 hash-chained `events.jsonl`, canonical UTF-8 wire serialization, live peer witness forwarding                             |
| **HTTP Server & Reverse Dial**    | `tools/vorteo-node/internal/daemon/`                                                                 | Inbound TLS 1.3 HTTP/2 server, self-cert-only `/v1/health`, outbound reverse-dial tunnel loop                                                   |
| **OS Primitives**                 | `tools/vorteo-node/internal/sys/`                                                                    | `darwin` & `linux` telemetry, process groups (`setpgid`), `SIGSTOP`/`SIGCONT`, rusage/`/proc`, `launchd`/`systemd` units                        |
| **Self-Updater**                  | `tools/vorteo-node/internal/updater/`                                                                | Ed25519 manifest signing/verification, channel downgrade guard, atomic symlink swap, 60s rollback                                               |
| **Host Protocol Schemas**         | `packages/protocol/src/nodes.ts`, `dev-environment.ts`                                               | Zod schemas for `nodes.*` WebSocket RPCs, telemetry, audit entries, and legacy Dev migration                                                    |
| **Host Registry, Client & Tools** | `packages/server/src/server/nodes/`                                                                  | Host identity, `PinnedNodeAgent`, `ExecutionNodeRegistry`, fingerprint-scoped `NodeAuditWitness`, `root-transfer-fs.ts`, 4 agent tools          |
| **Legacy Dev Migration Engine**   | `packages/server/src/server/execution-installation/dev-migration.ts`, `dev-environment-lifecycle.ts` | Inert-only `dir_fd` migration, content-SHA-256 receipts, pinned payload staging, supervised `convert-to-node`                                   |
| **Host CLI**                      | `packages/cli/src/commands/node/index.ts`                                                            | `vorteo worker` (alias `vorteo node`) management subcommands                                                                                    |
| **App UI**                        | `packages/app/src/screens/settings/`, `packages/app/src/task-environments/`                          | Settings -> System -> **Workers**, 4-step Dev migration wizard, Stage 1 multi-select **Workers** picker                                         |
| **Bootstrap & Release CI**        | `scripts/vorteo-node/install-node.sh`, `.github/workflows/vorteo-node-release.yml`                   | Checksummed multi-source installer and independent `node-*` build/sign pipeline                                                                 |

---

## 2. Trust Model, Pairing and Transport (Wire v1)

### Mutual TLS 1.3 Pinning

Both the Vorteo Host and each Worker generate an independent self-signed ECDSA P-256 certificate (`SAN = DNS:vorteo-node`, validity 5 years, private key mode `0600`). Trust never relies on public certificate authorities or bearer passwords:

- **Worker `ServerTLSConfig` (`internal/identity/identity.go`):** Enforces `MinVersion: tls.VersionTLS13`, `ClientAuth: tls.RequireAnyClientCert`, `NextProtos: ["h2", "http/1.1"]`, certificate validity window (`NotBefore`/`NotAfter`), and exact SHA-256 DER fingerprint matching against active (non-revoked) entries in `peers.json` — or the Worker's own certificate fingerprint `s.FP` strictly for local `GET /v1/health` probes.
- **Host `PinnedNodeAgent` (`packages/server/src/server/nodes/client.ts`):** Presents the Host's client certificate and verifies the Worker's exact pinned SHA-256 DER certificate fingerprint before transmitting any HTTP request body.
- **Dual-Direction Transport:**
  - **Inbound mTLS (default):** The Host dials the Worker's Tailscale IP/MagicDNS or LAN endpoint (default `:9443`).
  - **Outbound Reverse-Dial Tunnel (`internal/daemon/reverse.go`):** When a Worker sits behind NAT or a restrictive firewall (`direction: "outbound"` or `"both"`), it initiates a pinned TLS 1.3 connection outbound to the Host. Peer revocation in `peers.json` is re-checked on every HTTP request even over an existing tunnel.

### Pairing Flow & Replay Protection

```mermaid
sequenceDiagram
  participant Owner
  participant Host as Vorteo Home Host
  participant Worker as Worker Machine (vorteo-worker)

  Owner->>Host: Click "Add worker" or run `vorteo worker pair`
  Host->>Host: Generate single-use nonce + TTL (1-120 min)
  Host-->>Owner: `vnode1.<base64url>` pairing token (contains hostId, hostCertPem, hostFingerprint, nonce, expiresAt)

  Owner->>Worker: `vorteo-worker link vnode1.<token> [--tenant ... --os-user ... --roots ...]`
  Worker->>Worker: Decode & validate TTL + SHA-256 fingerprint
  Worker->>Worker: Validate grant against local profile (`profile.Resolve`)
  Worker->>Worker: Consume nonce atomically in `consumed-nonces.json` (rejects replays)
  Worker->>Worker: Persist peer grant to `peers.json` (mode 0600, hot-reloaded)
  Worker-->>Owner: JSON `{ nodeId, nodeFingerprint, nodeCertPem }`

  Owner->>Host: Paste Worker JSON + endpoint into Settings (or `vorteo worker register`)
  Host->>Worker: Pinned TLS 1.3 mTLS `GET /v1/status`
  Worker-->>Host: Live `NodeInfo` (telemetry, toolchains, fair-share, audit head)
  Host-->>Owner: Worker appears ONLINE with verified audit badge
```

### Pairing Token Wire Format (`vnode1.`)

Serialized as `vnode1.` + unpadded base64url (`base64.RawURLEncoding`) of JSON:

```json
{
  "v": 1,
  "hostId": "srv_example_host",
  "hostLabel": "Home Host",
  "hostEndpoint": "home-host.tailnet.ts.net:6767",
  "hostFingerprint": "<64-char-lowercase-hex-sha256>",
  "hostCertPem": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n",
  "nonce": "<random-hex-nonce>",
  "expiresAt": 1797240000,
  "direction": "inbound"
}
```

### Revocation & Hot Reload

Running `vorteo-worker unlink <hostId>` marks every peer entry matching `hostId` as `revoked: true` in `peers.json`. The running daemon tracks `peers.json` `(dev, ino, size, mtime)` and reloads automatically on the next request without restarting. Revoked peers immediately receive HTTP `403` and TLS handshake rejection.

---

## 3. Worker Daemon HTTP/JSON API Specification (Wire v1)

All endpoints run over HTTPS (TLS 1.3 mTLS, HTTP/2 or HTTP/1.1) with `Content-Type: application/json` except binary transfer chunks (`application/octet-stream`). Error responses return `{"error": "<message>"}` with an appropriate HTTP status (`400`, `403`, `404`, `500`).

Every mutating request accepts an optional `attribution` object stored in the cryptographic audit log:

```json
{
  "hostId": "srv_example_host",
  "workspaceId": "ws_123",
  "agentId": "agt_456",
  "threadId": "agt_456",
  "requestId": "req_789"
}
```

### Endpoint Summary

| Method & Path                     | Auth                     | Required Capability     | Request Limit | Purpose                                                            |
| --------------------------------- | ------------------------ | ----------------------- | ------------- | ------------------------------------------------------------------ | -------- |
| `GET /v1/health`                  | Self-cert or active peer | None                    | —             | Live serving identity probe (`doctor --live`)                      |
| `GET /v1/status`                  | Active peer              | `telemetry`             | —             | Full telemetry, toolchains, fair-share view, audit head            |
| `POST /v1/exec/start`             | Active peer              | `exec`                  | 1 MiB         | Submit managed command/job (refused `403` under `scoped-user`)     |
| `POST /v1/exec/wait`              | Active peer              | `exec`                  | 64 KiB        | Long-poll job progress (`<=50s`) + incremental logs                |
| `GET /v1/exec/list`               | Active peer              | `exec`                  | —             | List calling tenant's queued/running/recent jobs                   |
| `POST /v1/exec/cancel`            | Active peer              | `exec`                  | 8 KiB         | Cancel queued job or signal process group (`-pgid`)                |
| `POST /v1/fs`                     | Active peer              | `fs:read` or `fs:write` | 8 MiB         | Scoped filesystem operations (9 actions)                           |
| `POST /v1/transfer/init`          | Active peer              | `transfer`              | 64 KiB        | Start or resume a push/pull transfer (up to 256 GiB)               |
| `PUT /v1/transfer/{id}/chunk`     | Active peer              | `transfer`              | Chunk cap     | Upload a byte range at `?offset=<bytes>`                           |
| `POST /v1/transfer/{id}/complete` | Active peer              | `transfer`              | —             | Verify byte count + SHA-256 and atomically commit push             |
| `GET /v1/transfer/{id}/status`    | Active peer              | `transfer`              | —             | Query transfer progress, state, and digest                         |
| `GET /v1/transfer/{id}/chunk`     | Active peer              | `transfer`              | —             | Download a byte range (`?offset=<n>&length=<n>`)                   |
| `GET /v1/audit/events`            | Active peer              | Any active peer         | —             | Paginated pull (`?after=<seq>&limit=<n>`) of signed audit receipts |
| `POST /v1/drain`                  | Active peer              | Any active peer         | 4 KiB         | Enable/disable draining mode (`{"draining": true                   | false}`) |

---

### `GET /v1/health`

Authenticates either an active linked peer **or** the Worker's own `node.crt` (`fp == store.FP`). The Worker's self-certificate is rejected with HTTP `403` on every other route.

**Response (`200 OK`):**

```json
{
  "ok": true,
  "nodeId": "node_a1b2c3d4e5f60718",
  "name": "studio-worker",
  "version": "0.1.0-beta.1",
  "wireVersion": 1,
  "profile": "full-user",
  "fingerprint": "<64-hex-sha256>",
  "listenAddr": "<worker-tailscale-ip>:9443",
  "allowedRoots": ["/Users/example/work"],
  "pid": 41203
}
```

### `GET /v1/status`

Returns live `NodeInfo` for placement decisions and UI telemetry.

**Response (`200 OK`):**

```json
{
  "nodeId": "node_a1b2c3d4e5f60718",
  "name": "studio-worker",
  "version": "0.1.0-beta.1",
  "channel": "beta",
  "wireVersion": 1,
  "fingerprint": "<64-hex-sha256>",
  "profile": "full-user",
  "auditMode": "buffered",
  "os": "darwin",
  "arch": "arm64",
  "hostname": "studio.local",
  "capabilities": ["exec", "fs:read", "fs:write", "transfer", "telemetry"],
  "allowedRoots": [],
  "defaultRoot": "/Users/example",
  "telemetry": {
    "cpuCores": 24,
    "load1": 1.42,
    "load5": 1.18,
    "totalMemoryMiB": 131072,
    "freeMemoryMiB": 94210,
    "reservedMemoryMiB": 16384,
    "availableMemoryMiB": 114688,
    "diskFreeBytes": 812345678901,
    "gpuDescription": "Apple M2 Ultra",
    "pressure": "green",
    "ladderRung": 0,
    "activeJobs": 0,
    "queuedJobs": 0
  },
  "toolchains": {
    "ffmpeg": "ffmpeg version 8.0",
    "git": "git version 2.50.0",
    "go": "go version go1.24.0 darwin/arm64",
    "node": "v24.0.0"
  },
  "fairShare": {
    "tenant": "alice",
    "shareFraction": 0.5,
    "decayedUsage": 12.4,
    "activeJobs": 0,
    "queuedJobs": 0,
    "borrowedJobs": 0,
    "pausedJobs": 0
  },
  "auditHeadSeq": 42,
  "auditHeadId": "<64-hex-sha256>",
  "draining": false,
  "tailscaleKey": {
    "dnsName": "studio-worker.tailnet.ts.net",
    "expiresAt": 0
  },
  "observedAt": 1797239000
}
```

### `POST /v1/exec/start`, `POST /v1/exec/wait`, `GET /v1/exec/list`, `POST /v1/exec/cancel`

**`POST /v1/exec/start` Request:**

```json
{
  "attribution": { "hostId": "srv_home", "workspaceId": "ws_1", "agentId": "agt_1" },
  "idempotencyKey": "render-shot-04-pass-1",
  "command": "ffmpeg -y -i input.mov -c:v h264_videotoolbox output.mp4",
  "argv": [],
  "cwd": "/Users/example/work/cinema",
  "env": { "FFMPEG_THREADS": "8" },
  "memoryMiB": 4096,
  "cpuCores": 8,
  "priority": "urgent",
  "localRank": 0,
  "restartable": false,
  "timeoutSec": 1800
}
```

- Provide either `command` (shell execution) or `argv` (direct `exec`, no shell).
- `idempotencyKey` deduplicates retries per tenant (even concurrent in-flight submissions).
- `priority`: `"urgent"` (`2x` DRF cost, max 1 active urgent job per tenant), `"normal"` (`1x`, default), or `"background"` (`0.5x`, yields first).
- `localRank`: integer reordering only within the calling tenant's own queue (lower runs first).
- Under `scoped-user`, `/v1/exec/start` always logs an audited `decision: "denied"` event and returns HTTP `403`.
- Per-job log output is capped at `64 MiB` (`defaultMaxJobLogBytes`).

**`JobSnapshot` Response (`start`, `cancel`, items in `list`):**

```json
{
  "jobId": "job_9f8e7d6c5b4a3210",
  "idempotencyKey": "render-shot-04-pass-1",
  "tenant": "alice",
  "hostId": "srv_home",
  "cwd": "/Users/example/work/cinema",
  "state": "running",
  "priority": "urgent",
  "borrowed": false,
  "memoryMiB": 4096,
  "measuredRssMiB": 1240,
  "cpuTimeSec": 4.82,
  "exitCode": null,
  "createdAt": 1797239001,
  "startedAt": 1797239001,
  "logBytes": 8192
}
```

States: `"queued" | "running" | "paused" | "succeeded" | "failed" | "cancelled"`.

**`POST /v1/exec/wait` Request & Response:**

```json
// Request (timeoutSec clamped to <= 50s)
{ "jobId": "job_9f8e7d6c5b4a3210", "logOffset": 0, "maxBytes": 65536, "timeoutSec": 30 }

// Response
{
  "job": { "...": "JobSnapshot" },
  "logChunk": "frame=24 fps=24.0 ...",
  "nextLogOffset": 1024,
  "truncated": false
}
```

**`POST /v1/exec/cancel` Request:** `{"jobId": "job_9f8e7d6c5b4a3210"}` — removes from queue or sends `SIGTERM` → grace → `SIGKILL` to the full process group (`-pgid`).

### `POST /v1/fs`

Single scoped filesystem endpoint supporting 9 actions:

| Action   | Required Capability | Parameters                                             | Returns                                                 |
| -------- | ------------------- | ------------------------------------------------------ | ------------------------------------------------------- |
| `list`   | `fs:read`           | `path`, `maxEntries?`                                  | `entries: FSEntry[]`, `truncated`                       |
| `stat`   | `fs:read`           | `path`                                                 | `entry: FSEntry`                                        |
| `read`   | `fs:read`           | `path`, `startLine?`, `endLine?`, `offset?`, `length?` | `content`, `totalLines`, `bytes`, `sha256`, `truncated` |
| `write`  | `fs:write`          | `path`, `content`                                      | `bytes`, `sha256`                                       |
| `edit`   | `fs:write`          | `path`, `oldText`, `newText`, `replaceAll?`            | `bytes`, `sha256`                                       |
| `glob`   | `fs:read`           | `path`, `pattern`, `maxEntries?`                       | `entries: FSEntry[]`, `truncated`                       |
| `search` | `fs:read`           | `path`, `query`, `maxEntries?`                         | `matches: [{ path, line, text }]`, `truncated`          |
| `mkdir`  | `fs:write`          | `path`                                                 | `path`                                                  |
| `delete` | `fs:write`          | `path`                                                 | `path`                                                  |

Every write and delete checks audit persistence before mutation in `strict` mode, refuses symlinks and escaping paths via Go 1.24 `os.OpenRoot`, and delegates to `_fs-helper` under `multi-tenant-system`.

### Resumable Transfers (`/v1/transfer/*`)

Designed for multi-gigabyte media masters and build outputs (`DefaultChunkBytes = 4 MiB`, `MaxTransferBytes = 256 GiB`). Staging directories are isolated per tenant and evicted on TTL expiry.

1. **Initialize or Resume:** `POST /v1/transfer/init`
   ```json
   {
     "attribution": { "hostId": "srv_home", "workspaceId": "ws_1" },
     "transferId": "optional-stable-resume-id",
     "direction": "push",
     "path": "/Users/example/work/master.mp4",
     "totalBytes": 1598798,
     "expectedSha256": "<64-hex-sha256>",
     "overwrite": false
   }
   ```
   Returns `TransferStatus` (`transferId`, `direction`, `path`, `totalBytes`, `receivedBytes`, `sha256`, `fileId`, `state`). Resuming with the same `transferId` returns the persisted `receivedBytes` offset so callers continue without re-uploading completed chunks.
2. **Push Chunks:** `PUT /v1/transfer/{id}/chunk?offset=<bytes>` with raw `application/octet-stream` body (chunk size capped).
3. **Commit Push:** `POST /v1/transfer/{id}/complete` verifies exact `receivedBytes == totalBytes`, verifies mandatory SHA-256 digest, writes the audit event before publication (fail-closed in `strict` mode), and atomically commits without replacing an existing destination when `overwrite: false`.
4. **Pull Chunks:** `GET /v1/transfer/{id}/chunk?offset=<bytes>&length=<bytes>` returns `application/octet-stream` bytes; `GET /v1/transfer/{id}/status` returns `TransferStatus` including `totalBytes` and `sha256`.

### Audit Feed & Drain (`/v1/audit/events`, `/v1/drain`)

- `GET /v1/audit/events?after=<seq>&limit=<count>`: Returns `{"headSeq": 42, "headId": "<hex>", "events": [Receipt, ...]}` for paginated catch-up by the Host witness.
- `POST /v1/drain`: Body `{"draining": true|false}`. When draining, `POST /v1/exec/start` refuses new admissions while active jobs run to completion.

---

## 4. Local Pressure and Reservation Hook (`pressure.sock`)

To coordinate compute jobs with co-located local LLM inference servers (such as `oMLX` on a Mac Studio) without coupling the two codebases, `vorteo-worker` listens on a private local-only Unix domain socket (`<stateDir>/pressure.sock` by default, mode `0600`). On macOS, the path must remain under `104` bytes (`DarwinMaxUnixSocketPath`); pass `--pressure-socket /tmp/vorteo-pressure.sock` if your state directory path is long.

| Method & Path       | Body / Response                                                                                                           | Purpose                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/pressure` | `{"source":"omlx","level":"green"\|"degraded"\|"critical","reservedMemoryMiB":49152,"ttlSeconds":120}` -> `PressureState` | Reserve unified memory headroom and push latency pressure (`ttlSeconds` defaults to `120`, clamped `<= 600`). Expires automatically back to `green` / `0` if the inference server stops reporting. |
| `POST /v1/charge`   | `{"source":"omlx","tenant":"alice","dominantUnits":14.5,"gpuSec":14.5,"cpuSec":0.8,"memGiBSec":96.0}` -> `204 No Content` | Bill external inference consumption into the shared 24-hour half-life DRF ledger (each value bounded `<= 1e9`).                                                                                    |
| `GET /v1/status`    | `PressureState` JSON                                                                                                      | Inspect current pressure level, `ladderRung`, `reservedMemoryMiB`, `availableMemoryMiB`, `totalBuildMemoryMiB`, `activeJobs`, `queuedJobs`, and `draining`.                                        |

---

## 5. Multi-Host DRF Fair-Share QoS Scheduler and 4-Rung Pressure Ladder

### Dominant Resource Fairness (DRF) & 24-Hour Half-Life Ledger

When multiple linked Hosts share one Worker:

- Each Host maps to a `tenant` (defaults to `hostId`, or grouped via `--tenant`) and a `shareWeight` (default `1.0`).
- Every 5 seconds (plus a final exit sample for jobs shorter than 5 seconds), the scheduler measures full process-tree CPU seconds and RSS (`rusage` on macOS, `/proc` on Linux) and charges the tenant's durable WAL ledger (`jobs/wal.jsonl`, monotonic `walSeq`, deduplicated replay, periodic compaction).
- Charges are multiplied by the job's priority class: `urgent` = `2.0x` (max 1 active urgent job per tenant), `normal` = `1.0x`, `background` = `0.5x`.
- Historical usage decays exponentially with a **24-hour half-life**, so heavy burst activity from yesterday yields naturally to currently idle tenants.
- Each queued job is scored by the tenant's weighted decayed usage, with `localRank` breaking ties strictly within that tenant's own queue. A tenant using capacity above its fair share runs as `borrowed: true` and yields first when another tenant submits work or pressure rises.

### Memory Admission Control

```text
reservedOSMiB  = config.reservedOsMiB  (default: min(16384 MiB, totalMemoryMiB / 8))
buildPoolMem   = max(512 MiB, totalMemoryMiB - reservedOSMiB - extReservedMiB)
freeBuildMem   = max(0, buildPoolMem - sum(runningJobs.memoryMiB))
```

Jobs requesting more than `buildPoolMem` are rejected immediately; jobs exceeding `freeBuildMem` wait in the DRF queue until memory is freed.

### 4-Rung Pressure & Throttling Ladder

```mermaid
stateDiagram-v2
  [*] --> Rung0: Startup (green)

  Rung0: Rung 0 (Green)\nAll priorities admitted\nNormal scheduling priority
  Rung1: Rung 1 (Degraded - Step 1)\nApply OS efficiency/background mode\nto borrowed & background jobs
  Rung2: Rung 2 (Degraded - Step 2)\nSIGSTOP borrowed & background jobs\nHold new borrowed & background queue items\nKeep/resume in-share normal & urgent
  Rung3: Rung 3 (Critical)\nHalt all new admissions\nSIGSTOP all running jobs

  Rung0 --> Rung1: pressure = degraded
  Rung1 --> Rung2: sustained degraded
  Rung0 --> Rung3: pressure = critical
  Rung1 --> Rung3: pressure = critical
  Rung2 --> Rung3: pressure = critical

  Rung3 --> Rung2: 1m calm green (resumes in-share normal/urgent)
  Rung2 --> Rung1: 1m calm green (resumes borrowed/background in efficiency mode)
  Rung1 --> Rung0: 1m calm green (restores full priority)
```

---

## 6. Execution Profiles, OS Account Isolation and Host Confinement

### Local Worker Profiles

The Worker administrator selects the profile at `vorteo-worker init`. Remote Hosts cannot escalate past it:

| Profile (`config.json`) | UI Label           | Service Mode                                            | Filesystem & OS Isolation                                                                                                                                                                                                                                                                                                               | Remote `exec`                                                                                                                                |
| ----------------------- | ------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `full-user`             | **Full access**    | User service (`LaunchAgent` / `systemd --user`)         | Runs under the owner's OS user account with full access to that account's files and toolchains.                                                                                                                                                                                                                                         | Allowed (full process-group accounting & audit).                                                                                             |
| `scoped-user`           | **Workspace only** | User or container service (`supervisord`)               | Requires explicit `--roots <dirs>` at `init`. Every `fs` and `transfer` call runs inside Go 1.24 `os.OpenRoot` (`dir_fd` + `O_NOFOLLOW`), blocking `..` traversal, symlinks, and dangling links.                                                                                                                                        | **Disabled (`HTTP 403` + audited `denied`).** Working directories alone cannot confine child processes without OS-user or kernel sandboxing. |
| `multi-tenant-system`   | **Shared machine** | System service (`LaunchDaemon` / `systemd` system unit) | Each peer grant requires a dedicated non-root `--os-user <user>` (rejects `root`/UID 0) and explicit `--roots`. Commands drop privileges via `setuid`/`setgid`/`initgroups` with isolated `HOME`/`TMPDIR`; all `fs` and `transfer` calls run inside the dropped-privilege `_fs-helper` subprocess as that OS user within `os.OpenRoot`. | Allowed as the tenant's dedicated non-root OS user.                                                                                          |

### Host-Side Defense in Depth

1. **Affirmative Thread Attachment (`packages/server/src/server/nodes/agent-tools.ts`, `session.ts`):** Every agent tool denies access by default when a thread has no attached Workers (`attachedNodeIds` empty or absent). Child threads inherit only the intersection of their parent's verified attachments and fail closed to `[]` if a restored legacy parent lacks `attachedNodeIds`.
2. **Grant-Bound POSIX `dir_fd` Host Transfers (`root-transfer-fs.ts`, `agent-manager.ts`):**
   - At session registration, `AgentManager.registerSession` captures the trusted workspace root identity `(dev, ino, canonicalPath)`.
   - On `node_transfer`, the Host opens the workspace root with `O_RDONLY | O_DIRECTORY | O_NOFOLLOW` (never calling `realpath` on a mutable path), verifies `(dev, ino)` against the session grant, and passes inherited `root_fd` (FD 3) and a private `0700` same-device staging `stage_fd` (FD 4) into a minimal `python3 -I -B` POSIX `dir_fd` helper (`openat`, `mkdirat`, `fstatat`, `linkat`, `renameat`, `unlinkat`).
   - The helper verifies the root descriptor from `/` component-by-component with `O_NOFOLLOW`, rejects sensitive Host directories (`paseoHome`, `~/.paseo`, `~/.ssh`) by `(st_dev, st_ino)`, validates exact received byte count and mandatory SHA-256 digest before atomic publication (`linkat` when `overwrite: false`, failing closed if atomic no-replace is unavailable), and cleans up strictly by private staging handle.

---

## 7. Tamper-Evident Audit Custody and Live Host Witnessing

### Cryptographic Chain Format (`internal/audit/audit.go`)

Every exec submission/completion/cancel, filesystem op, transfer init/commit, peer link/unlink, and policy denial appends a `Receipt` line to `<stateDir>/audit/events.jsonl`:

```json
{
  "record": {
    "seq": 14,
    "prev": "<sha256-hex-of-seq-13-canonical-receipt>",
    "bootId": "boot_8a7b6c5d",
    "nodeId": "node_a1b2c3d4e5f60718",
    "nodeFp": "<64-hex-node-cert-sha256>",
    "ts": 1797239001123456789,
    "event": {
      "action": "exec.submit",
      "decision": "allowed",
      "hostId": "srv_home",
      "tenant": "alice",
      "workspaceId": "ws_1",
      "agentId": "agt_1",
      "jobId": "job_9f8e7d6c5b4a3210",
      "path": "/Users/example/work",
      "executableHash": "<sha256-of-command-summary>",
      "commandSummary": "ffmpeg -y ..."
    }
  },
  "sig": "<base64-asn1-ecdsa-p256-signature>",
  "rawRecord": "{\"seq\":14,\"prev\":\"...\",\"bootId\":\"...\",...}"
}
```

- **Signature Verification:** `ECDSA-P256-SHA256` over domain-separated digest `SHA-256("vorteo-node-audit-v1\x00" || rawRecord)`. Transmitting canonical UTF-8 `rawRecord` avoids IEEE-754 float64 precision loss on 64-bit nanosecond timestamps in Node.js witnesses.
- **Audit Modes (`--audit-mode`):**
  - `buffered` (default): Appends signed entries locally and reconciles asynchronously with linked Host witnesses.
  - `strict`: **Log-before-mutate** — blocks command execution, filesystem writes/deletes, and transfer commits if durable audit logging or witness acknowledgement fails.
- **Fingerprint-Scoped Host Witness (`packages/server/src/server/nodes/witness.ts`):** The Host verifies every signature, monotonic sequence increment, and hash link and stores checkpoints under `<paseoHome>/node-audit/<nodeId>_<fp16>.{jsonl,head.json}`. Re-linking a freshly initialized Worker under a reused `nodeId` starts a clean verified chain under the new fingerprint while preserving the historical signed log untouched on disk.
- **Offline Verification:** `vorteo-worker audit verify --cert <node.crt> --log <events.jsonl> [--checkpoint <head.json>]`.

---

## 8. Host WebSocket RPCs, Agent Tools and CLI Reference

### Host WebSocket RPCs (`packages/protocol/src/nodes.ts`)

Gated by `features.executionNodes` capability advertisement and `operation-permissions.ts`:

| Request Type                | Response Type                | Purpose                                                                             |
| --------------------------- | ---------------------------- | ----------------------------------------------------------------------------------- |
| `nodes.list.request`        | `nodes.list.response`        | List all registered Workers (`nodes: NodeSummary[]`)                                |
| `nodes.pair.create.request` | `nodes.pair.create.response` | Mint a single-use `vnode1.` pairing offer (`ttlMinutes`: 1–120)                     |
| `nodes.register.request`    | `nodes.register.response`    | Pin a Worker's `nodeCertPem`, `endpoint`, `profile`, and `label`                    |
| `nodes.remove.request`      | `nodes.remove.response`      | Remove a linked Worker from the Host registry                                       |
| `nodes.refresh.request`     | `nodes.refresh.response`     | Poll live `GET /v1/status` telemetry from one or all Workers                        |
| `nodes.audit.list.request`  | `nodes.audit.list.response`  | Sync, cryptographically verify, and return witnessed audit entries (`limit <= 500`) |
| `nodes.drain.request`       | `nodes.drain.response`       | Toggle remote Worker `draining` state (`POST /v1/drain`)                            |

Optional session config fields (`packages/protocol/src/messages.ts`): `attachedNodeIds?: string[]` and `primaryNodeId?: string`.

### Agent Tools (`packages/server/src/server/nodes/agent-tools.ts`)

| Tool            | Inputs                                                                                                                                                                                                   | Behavior                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `node_status`   | `nodeId?`, `refresh?`                                                                                                                                                                                    | Lists only affirmatively attached Workers, `primaryNodeId`, live telemetry, toolchains, queue depth, and DRF standing. |
| `node_exec`     | `nodeId`, `action` (`start\|wait\|list\|cancel`), `command?`, `argv?`, `cwd?`, `env?`, `memoryMiB?`, `priority?`, `localRank?`, `restartable?`, `idempotencyKey?`, `timeoutSec?`, `jobId?`, `logOffset?` | Submits and tracks managed commands with bounded `<=50s` log polls.                                                    |
| `node_fs`       | `nodeId`, `action` (`list\|stat\|read\|write\|edit\|glob\|search\|mkdir\|delete`), `path`, action options                                                                                                | Scoped remote filesystem operations inside the Worker's local profile boundary.                                        |
| `node_transfer` | `nodeId`, `direction` (`push\|pull`), `localPath`, `remotePath`, `overwrite?`, `transferId?`                                                                                                             | Resumable 4 MiB chunked SHA-256 transfers confined to the caller's grant-bound Host workspace root.                    |

### CLI Reference

**Host CLI (`vorteo worker` / alias `vorteo node`):**

```sh
vorteo worker ls [--json]
vorteo worker pair [--direction inbound|outbound|both] [--ttl 15] [--json]
vorteo worker register --label <name> --endpoint <host:port> --cert-file <node.crt> [--node-id <id>] [--profile full-user|scoped-user|multi-tenant-system]
vorteo worker refresh [nodeId] [--json]
vorteo worker audit <nodeId> [--limit 50] [--json]
vorteo worker drain <nodeId>
vorteo worker resume <nodeId>
vorteo worker rm <nodeId>
```

**Worker Daemon CLI (`vorteo-worker` / alias `vorteo-node`):**

```sh
vorteo-worker init --profile <full-user|scoped-user|multi-tenant-system> [--roots <dir1,dir2>] [--listen <ip:9443|none>] [--name <label>] [--audit-mode buffered|strict] [--channel beta|stable] [--pressure-socket <path>]
vorteo-worker link <vnode1-token> [--tenant <id>] [--os-user <user>] [--roots <dirs>] [--default-root <dir>] [--capabilities <caps>] [--share-weight <float>]
vorteo-worker unlink <hostId>
vorteo-worker peers
vorteo-worker serve [--state <dir>]
vorteo-worker status [--state <dir>]
vorteo-worker doctor [--state <dir>] [--live] [--expect-profile <profile>] [--timeout 5s]
vorteo-worker service [--state <dir>] [--binary <path>] [--user <user>] [--system]
vorteo-worker audit verify --cert <node.crt> --log <events.jsonl> [--checkpoint <head.json>]
vorteo-worker manifest <keygen|sign|verify>
vorteo-worker update [--check] [--state <dir>]
vorteo-worker version
```

---

## 9. Guided Legacy Dev Container Migration

Installations created before the Docker-free default can move all conversations to Home through **Settings -> System -> Workers -> Migrate & retire...** (backed by the existing owner-only `/api/installation/owner/dev-environment/change` route; `packages/protocol/src/dev-environment.ts`).

### 4-Step Flow & Safety Invariants

1. **Inspect (`inspect-migration`):** Walks the legacy Dev mount without following symlinks, hashes actual file contents (SHA-256 via inherited `dir_fd`) into `sourceDigest`, and reports conversations, journals, uploads, creations, projects, schedules, `.jsonl` provider transcripts, skipped symlinks, skipped non-inert files, and any unreadable entries.
2. **Migrate Data (`migrate-data`):**
   - **Inert-only allowlist:** Copies only `.paseo/` JSON/attachment buckets (`agents`, `agent-journals`, `agent-requests`, `agent-switch-history`, `uploads`, `creations`, `projects`, `schedules`, `message-queues`, `message-queue-attachments`) and `.jsonl` transcripts under `.claude/projects`, `.codex/sessions`, and `.pi/agent/sessions`. Explicitly excludes executable, config, and secret paths (`skill-library`, `.agents`, `.pi/extensions`, `.pi/settings.json`, `local-credential`, `server-id`, daemon keypairs).
   - **Descriptor-bound I/O & conflict detection:** Reads, backs up (timestamped `0700` directory), and writes strictly through inherited `dir_fd` (`O_NOFOLLOW`, `O_CREAT | O_EXCL`, mode `0600`). Existing Host files are SHA-256 compared: identical files skip cleanly; differing files record `conflictsCount` / `conflictPaths` without overwriting.
   - **Confined `cwd` remapping:** Normalizes container workspace paths (`/workspace/...`, `/home/paseo/projects/...`, `/home/paseo/...`) with `path.posix.normalize`, confirms containment inside the real Host projects root, and records `vorteo.migrated-from` and `vorteo.legacy-cwd` labels.
   - **Verified manifest receipt:** Atomically writes `dev-migration-receipt.json` containing the content-hashed `sourceDigest` and a per-file manifest (`scope`, `relPath`, `sourceSha256`, `hostSha256`, `backupSubdir`).
3. **Destructive Cutover (`remove` or `convert-to-node`):**
   - **Pre-cutover verification (`verifyMigrationReceiptAndBackup`):** Before either `convert-to-node` or `remove` (for readable Dev data or configured container homes), the Host recomputes content SHA-256 across Dev (catching even same-size/same-mtime edits), parses `dev-migration-receipt.json`, and verifies every manifest entry's bytes in both the backup directory and Host destination. Unresolved conflicts, unreadable entries, empty backups, corrupt receipts, or unavailable sources fail closed.
   - **Option A — Delete Dev container (`remove`):** Commits a Docker recovery image (`vorteo-dev-recovery:<containerId>`), removes the container by exact ID (never `-v`), and transitions to `removed`.
   - **Option B — Keep container as a Worker (`convert-to-node`):**
     1. Probes container OS/arch (`uname -sm`) and `supervisord.conf`.
     2. Resolves a **version-pinned, SHA-256-verified** Linux Worker payload for the Host's exact `package.json` version — either from a pre-staged Host payload directory (`<installRoot>/worker-payloads/<version>`, `<installRoot>/worker-payloads`, `VORTEO_WORKER_PAYLOAD_DIR`, or `<sourceDir>/dist/vorteo-worker`) containing `VERSION`, `SHA256SUMS.txt`, `install-node.sh`, and `vorteo-node-linux-<arch>`, **or** by cross-compiling from `<sourceDir>/tools/vorteo-node` when Go 1.24+ is installed on the Host. Fails closed before touching legacy `paseo` if neither is available.
     3. Stages the payload into the container and runs `install-node.sh --payload-dir ... --version <ver> --sha256 <hex> --profile <profile> [--roots /workspace,/home/paseo] --listen 0.0.0.0:9443 --no-service`.
     4. Captures the durable Docker recovery image (`preserveDevLayer`) **before** modifying `supervisord` or stopping legacy `paseo`.
     5. Writes a managed `[program:vorteo-worker]` block into `supervisord.conf`, runs `supervisorctl reread && update`, stops legacy `paseo`, starts `vorteo-worker`, verifies `supervisorctl status vorteo-worker` is `RUNNING` both before and after `vorteo-worker doctor --live --expect-profile <profile>` confirms matching live `nodeId`, `fingerprint`, and `profile`.
     6. On any verification failure, stops `vorteo-worker`, runs `supervisorctl start paseo`, verifies `supervisorctl status paseo` is `RUNNING`, and either confirms verified restoration (staying retryable) or explicitly surfaces recovery failure along with the preserved `recoveryImageId`.
4. **Receipt:** Transitions to `removed` or `converted` while all primary conversations continue running on Home.

---

## 10. Installation, Operations and Independent Self-Updater

### Installing a Standalone Worker

`install-node.sh` fails closed on unknown flags, invalid profiles, missing `SHA256SUMS.txt`, digest/version mismatches, or `--profile scoped-user` without explicit `--roots`:

```sh
# From a staged, checksummed payload directory (VERSION + SHA256SUMS.txt + vorteo-node-<os>-<arch>):
bash install-node.sh \
  --payload-dir ./worker-payload \
  --version <ver> \
  --sha256 <64-hex> \
  --profile full-user \
  --listen "$(tailscale ip -4 | head -1):9443"

# From a version-pinned HTTP/HTTPS payload base URL:
bash install-node.sh \
  --payload-url https://example.internal/vorteo-worker/<ver> \
  --version <ver> \
  --profile scoped-user \
  --roots /path/to/workspace \
  --listen "$(tailscale ip -4 | head -1):9443"

# From an independent GitHub node-* release (once VORTEO_NODE_RELEASE_KEY is configured):
curl -fsSL https://raw.githubusercontent.com/terran-labs/vorteo/main/scripts/vorteo-node/install-node.sh \
  | bash -s -- --channel beta --profile full-user --listen "$(tailscale ip -4 | head -1):9443"
```

Key flags: `--profile`, `--roots`, `--listen`, `--state`, `--bin`, `--channel <beta|stable>`, `--tag <tag>`, `--payload-dir <dir>`, `--payload-url <url>`, `--version <ver>`, `--sha256 <64-hex>`, `--binary <path>`, `--no-service`.

### Setting Up a Shared Multi-Tenant Machine (e.g., Shared Mac Studio)

1. Create one dedicated non-root OS user account per friend/Host (for example `vorteo_alice`, `vorteo_bob`) with `0700` home directories.
2. Initialize the system-wide Worker as root:
   ```sh
   sudo vorteo-worker init \
     --state /var/lib/vorteo-node \
     --profile multi-tenant-system \
     --listen "$(tailscale ip -4 | head -1):9443" \
     --audit-mode strict
   ```
3. Register the system service (`sudo vorteo-worker service --system --state /var/lib/vorteo-node --binary /usr/local/bin/vorteo-worker`) as a macOS `LaunchDaemon` or Linux `systemd` system unit.
4. Link each friend's Vorteo Host to their own OS user and fair-share weight:
   ```sh
   sudo vorteo-worker link <alice-token> --state /var/lib/vorteo-node \
     --tenant alice --os-user vorteo_alice --roots /Users/vorteo_alice/work --share-weight 1.0
   sudo vorteo-worker link <bob-token> --state /var/lib/vorteo-node \
     --tenant bob --os-user vorteo_bob --roots /Users/vorteo_bob/work --share-weight 1.0
   ```

### Building and Testing from Source

From `tools/vorteo-node/`:

```sh
# Run the full Go test suite with the race detector
go test -v -race ./...

# Build for the current machine
go build -trimpath -o dist/vorteo-worker ./cmd/vorteo-node

# Cross-compile a static Linux binary pinned to a version
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath \
  -ldflags "-s -w -X github.com/terran-labs/vorteo/tools/vorteo-node/internal/daemon.BuildVersion=<version>" \
  -o dist/vorteo-node-linux-arm64 ./cmd/vorteo-node
```

### Independent CI Pipeline and 60-Second Rollback Self-Updater

- **CI Pipeline (`.github/workflows/vorteo-node-release.yml`):** Triggers on `push` to `main` touching `tools/vorteo-node/**` or `scripts/vorteo-node/**`, or via `workflow_dispatch`. Runs `go test -v -race ./...`, cross-compiles all four POSIX targets (`darwin/{arm64,amd64}`, `linux/{arm64,amd64}`), generates `SHA256SUMS.txt`, signs the release manifest with Ed25519 using repository secret `VORTEO_NODE_RELEASE_KEY`, and publishes under `node-<version>`.
- **Self-Updater (`internal/updater/updater.go`):** Verifies the Ed25519 manifest signature, prevents channel downgrades, checks the binary SHA-256 digest, atomically swaps `<stateDir>/current`, runs a live health check, and automatically rolls back to `<stateDir>/previous` within 60 seconds if health fails.

---

## 11. Known Boundaries and Post-MVP Follow-Ups

- **`VORTEO_NODE_RELEASE_KEY` Secret:** Automated `node-*` GitHub Release publication stays fail-closed until repository administrators configure `VORTEO_NODE_RELEASE_KEY`. Until then, standalone Workers install from checksummed `--payload-dir` / `--payload-url` bundles, and Dev container conversion stages or cross-compiles the Host's exact pinned version locally.
- **Stable `node-*` Release Latest Flag:** Before publishing any _stable_ `node-*` GitHub Release, update `.github/workflows/vorteo-node-release.yml` to pass `--latest=false` so stable Worker releases never displace GitHub's `/releases/latest/download/install.sh` redirect for primary Vorteo releases.
- **Host Conversion Without Go:** On Hosts without Go installed, stage `VERSION`, `SHA256SUMS.txt`, `install-node.sh`, and `vorteo-node-linux-<arch>` under `<installRoot>/worker-payloads/<version>/` before running `convert-to-node`.
- **Post-MVP Hardening (Planned):** Native Windows `internal/sys` backend (Windows Service / Job Objects) and OS kernel-level audit sensors (macOS Endpoint Security / Linux eBPF or `auditd`).
