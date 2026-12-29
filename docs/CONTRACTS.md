# Motion Studio — Architecture & Engineering Contracts (Phase 1)

> **Contract version:** `1.0.0`  
> **Runtime validators:** [packages/core/src/contracts.mjs](file:///d:/PROJECTS/motion-studio/packages/core/src/contracts.mjs)  
> **Companion docs:** [ARCHITECTURE.md](ARCHITECTURE.md) · [VIDEO-IR.md](VIDEO-IR.md) · [ARCHITECTURE-BASELINE.md](ARCHITECTURE-BASELINE.md)

Every system boundary in Motion Studio is governed by an explicit contract validated at runtime with zero unnecessary external dependencies.

---

## 1. Product & Layer Ownership Architecture

1. **Canonical Video IR** (`packages/core/`) is the sole source of truth. No renderer, visual editor, AI agent, or MCP client may keep an incompatible private project format.
2. **All surfaces call shared core services:** the Electron/Studio visual editor, in-app AI agent harness, CLI, and external MCP clients execute through the same validation, patch, routing, rendering, and delivery functions.
3. **Local-first default:** every core workflow runs locally on Electron 44 + Node 24+ without mandatory cloud accounts, external databases, or paid APIs.

## 2. Motion Document Contract

- Schema versioned (`schemaVersion: "1.0.0"`), integer-frame timeline, positive integer rational `frameRate { numerator, denominator }`.
- Adapter-specific metadata lives under namespaced extension keys (`validateExtensionNamespace`), never overwriting reserved IR root keys (`schemaVersion`, `project`, `creative`, `brand`, `assets`, `scenes`, `audio`, `delivery`, `qa`, `production`, `planning`).
- Backward compatibility is preserved through explicit versioned migrations (Phase 2); unsupported fields are preserved or rejected explicitly — never silently dropped.

## 3. Revision & Transaction Contract

- Persistence uses atomic write (`tmp` + `rename`) and monotonic `project.revision`.
- Concurrent writers use compare-and-swap (`expectedRevision` / `projectIrSha256` from `packages/core/src/patch.mjs`).
- Automated/AI edits go through structured, validated patches with a no-new-issues gate and reversible history.

## 4. Adapter SDK & Interface Contracts

Every integration separates **executable adapter**, **capability declaration**, **skill pack**, and **agent tools**:

| Adapter Kind | Required Methods | Validator |
|---|---|---|
| `renderer` | `validate`, `prepare`, `render`, `cancel`, `dispose` | `validateRendererAdapter` |
| `animation` | `validate`, `compile`, `evaluateAtFrame` | `validateAnimationAdapter` |
| `3d` | `validate`, `prepare`, `render`, `cancel` | `validate3dAdapter` |
| `asset` | `inspect`, `importAsset` | `validateAssetAdapter` |
| `editorial` | `plan`, `exportInterchange` | `validateAdapterManifest` |
| `media` | `probe`, `execute` | `validateAdapterManifest` |

- Manifests are validated by `validateAdapterManifest` (`id`, `name`, `description`, `version`, `category`, `capabilities`, `platforms`, `dependencies`, `permissions`, `skills`, `tools`, `runtimeRequirements`, `configSchema`, traversal-safe `entry`).
- Lifecycle states: `installed`, `enabled`, `disabled`, `missing-dependency`, `incompatible`, `error`, `updating`.
- Disabling an adapter never deletes project data or assets; affected projects report compatibility warnings clearly.

## 5. Skills & Configuration Inheritance Contract

- Skills stay independent of adapters (`validateSkillManifest`), compatible with `SKILL.md` YAML frontmatter.
- Enabling an adapter does **not** force-enable all its skills.
- Scoped settings resolve deterministically via `resolveScopedConfig`: **`global` < `project` < `thread`** (prototype-pollution keys ignored; winning scope recorded per key).
- Selection sources: `user`, `project`, `thread`, `intent`, `capability`, `dependency`. Dynamic packing keeps unrelated skills out of context.

## 6. AI Orchestration & Provider Contracts

- Provider contract (`validateAiProviderContract`): `{ id, name, models, validateCredentials, generate, stream }`. Secrets live exclusively in `createSecretStore()`, never in frontend state, logs, or `providers.json`.
- Tool contract (`validateAgentToolContract`): `{ name, risk, description, parameters, execute }` across risk tiers `read`, `write`, `render`, `external-paid`, `mcp-write`.
- Mode enforcement (`plan` read-only vs `build`), session-scoped allow-always restricted to local `write`/`render`, and SHA-256 argument-digest binding on every approval.

## 7. Rendering Job Contract

- Persistent lifecycle (`validateRenderJob`, `canTransitionRenderJob`):
  `created → validating → queued → preparing → rendering → encoding → verifying → completed`
  with controlled transitions to `failed` / `cancelled` and explicit retry (`failed|cancelled → queued`).
- Every job carries `id`, `projectId`, `idempotencyKey`, `status`, `progress` (`0–100`), `currentStage`, optional `projectIrSha256`, and structured retryable `error { code, message, retryable }`.
- Local render concurrency defaults to `1`; outputs are never `completed` without independent FFprobe verification (`verifyEngineOutputMetadata` + `verifyArtifactLineage`).

## 8. MCP & Execution Boundary Contracts

- MCP operations (`validateMcpOperationContract`) declare `serverId`, `toolName`, `permissionScope` (`read|write|render|delete|admin`), `risk`, `requiresApproval`, and `projectScoped`.
- Process execution uses fixed executable + argv (`shell: false`, zero `exec`/`execSync`).
- No arbitrary shell execution or arbitrary untrusted Python/JS execution tools are exposed.
- External URLs must use HTTPS or loopback HTTP with metadata SSRF blocking.

## 9. Security & Extension Boundaries

- Desktop shell (`apps/desktop/`): `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSPRNG 32-byte auth token over preload IPC only.
- Loopback runtime (`apps/local-runtime/`): `127.0.0.1` only, bearer auth, HttpOnly `SameSite=Strict` media cookie, scoped persistent `MCP_ACCESS_TOKEN` on `/mcp`, Ed25519 human-signed approvals for Craft mutations.
- Third-party extensions / adapters follow the exact manifest & permission contracts above; unknown tools default to **deny**.

## 10. Compatibility & Versioning Policy

- All contract schemas carry `schemaVersion` (`1.0.0`). Additive fields stay backward compatible; breaking changes require a major version bump and explicit migration helper + tests.
- Historical acceptance receipts under `projects/` remain immutable.
