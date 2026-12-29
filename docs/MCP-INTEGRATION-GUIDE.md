# Motion Studio — MCP Integration Guide

## Services & Endpoint
- **HTTP endpoint:** `http://127.0.0.1:47831/mcp` (authenticated via `MOTION_STUDIO_MCP_TOKEN` stored in `createSecretStore()`).
- **Stdio servers:** `motion-studio` (56 tools), `effectcraft`, `motion-studio-effectcraft` (25 tools), `filmcraft`, `motion-studio-filmcraft` (28 tools).

## Phase 12 Governance Endpoints
- `GET/POST /api/mcp/tokens`, `DELETE /api/mcp/tokens/:id` — create/list/revoke project-scoped tokens (`read`, `write`, `render`, `delete`, `admin`). Plaintext tokens are returned **once** at creation and stored strictly as SHA-256 hashes.
- `GET /api/mcp/audit` — bounded audit log of authorized/denied/rate-limited operations (never logs token values).
- `GET /api/mcp/resources`, `POST /api/mcp/resources/read` — safe read access to `motion://project/<id>/{ir,scenes,qa}`.
- `GET /api/mcp/prompts`, `POST /api/mcp/prompts/render` — 5 workflow prompt templates (`create-explainer`, `review-cut`, `route-scenes`, `repair-defects`, `prepare-delivery`).
- `GET /api/mcp/client-guides` — ready-to-use client setup snippets referencing `MOTION_STUDIO_MCP_TOKEN` (never hardcodes secrets).

## Client Verification
- **Claude Code:** `claude mcp add --transport http motion-studio http://127.0.0.1:47831/mcp --header "Authorization: Bearer ${MOTION_STUDIO_MCP_TOKEN}"`
- **Codex (`config.toml`):** set `url = "http://127.0.0.1:47831/mcp"` and `bearer_token_env_var = "MOTION_STUDIO_MCP_TOKEN"`.
