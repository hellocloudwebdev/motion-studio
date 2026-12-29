# Motion Studio — Adapter Developer Guide

Adapters extend Motion Studio through the Phase 3 SDK (`packages/adapter-sdk`) and Registry (`packages/adapter-registry`).

## Contract Rules
1. Wrap every adapter with `defineAdapter(manifest, implementation)`.
2. Separate **manifest**, **capability declaration**, **skill pack**, and **agent tools** — never claim uninstalled runtimes are ready.
3. Use `healthCheck()` to report `{ healthy: false, missingDependency: true, details }` honestly when optional packages or binaries are absent.
4. Never use `exec`, `execSync`, `shell: true`, or arbitrary untrusted script execution. Use fixed executable + argv only.
5. Store adapter-specific IR fields strictly under namespaced `extensions` keys (`motion.<name>`), never overwriting reserved IR root keys.

## Reference Implementations
- Built-in manifests: `packages/adapter-sdk/src/index.mjs` (`BUILTIN_ADAPTER_MANIFESTS`)
- Example adapter: `packages/adapter-sdk/examples/example-adapter.mjs`
- Phase 11 creative adapters: `packages/creative-adapters/src/{lottie,pixijs,rive,remotion}.mjs`
- Registry lifecycle & 3-scope overrides: `packages/adapter-registry/src/index.mjs`
