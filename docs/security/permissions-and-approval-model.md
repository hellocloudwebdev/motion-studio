# Permissions & Approval Model

Motion Studio enforces least-privilege authorization centrally through `packages/agent-harness/src/permissions.mjs` and `packages/orchestrator/src/mcp-hub.mjs`.

## Risk Classes (`TOOL_RISK_LEVELS`)
| Risk | Session Allow-Always? | Approval Policy |
|---|---|---|
| `read` | N/A | Auto-allowed in `plan` and `build` modes |
| `write` | Yes (`build` only) | Prompts in `ask` mode; allowed in `allow-workspace` |
| `render` | Yes (`build` only) | Prompts in `ask` mode; allowed in `allow-workspace` |
| `external-paid` | **No** | Always requires explicit SHA-256 digest-bound approval |
| `destructive` | **No** | Always requires explicit SHA-256 digest-bound approval |
| `publish` | **No** | Always requires explicit SHA-256 digest-bound approval |
| `mcp-write` | **No** | Conservative fallback for unclassified MCP mutations |

## Dynamic MCP Risk Classification
`classifyMcpToolRisk()` resolves risk from explicit policy overrides, MCP tool annotations (`readOnlyHint`, `destructiveHint`), and conservative name patterns — never trusting tool descriptions to grant privilege and never forcing genuine read-only MCP calls (`list_*`, `get_*`, `inspect`, `describe`, etc.) through write-approval prompts.

## Invariants
- Every approval binds to `argumentsSha256` (canonical sorted JSON); changed args invalidate approval.
- `plan` mode denies every non-`read` risk class.
- Child agents spawned by `agent-supervisor.mjs` cannot self-approve or widen their tool allowlist.
- Craft server mutations continue through Ed25519 signed approvals verified in `mcp-hub.mjs`.
