# AI Workforce — Phase 1: existing VPS
Use https://n8n.ducthuy.com (Docker VPS). GitHub, Slack and ModelArk were tested by the owner. Exact n8n version remains unverified (reported as 342). Do not install, restart, upgrade or reset n8n, its database or credentials. Do not run the previous local Compose setup.

## Local VS Code
Check out feature/ai-workforce-infrastructure. Read AGENTS.md and project docs. Copy .env.example to .env only if absent. Keep tokens in local secret storage or n8n credentials. No tokens in Git.
Check connectivity with curl --fail --max-time 15 https://n8n.ducthuy.com/healthz (if exposed). Verify exact version in n8n UI or on VPS with docker exec <container> n8n --version.

## Existing integrations
Reuse GitHub credentials scoped to this repository; confirm read access and issue permissions. Reuse Slack credential and confirm #bug-review channel ID. Reuse ModelArk credential and tested model ID; redact sensitive issue data before sending. Do not change existing workflows or credentials.
Create separate inactive workflows prefixed AIWF-ABC. Test with manual trigger and sanitized sample before enabling. Avoid duplicate issue processing; use repository + issue number + revision as idempotency key. Validate model JSON and allowlist actions. Human approval must be independently verified before developer dispatch.

## Codex MCP
If Settings > MCP Access exists, copy actual server URL and supported authentication method. Expose only approved AIWF workflows, not existing production workflows. From local terminal: codex mcp add n8n --url <actual-server-url>; for OAuth use codex mcp login n8n if supported. Check codex mcp list. For bearer auth use bearer_token_env_var in local Codex config. Never commit token. If MCP unavailable, use an authenticated narrowly scoped webhook or API in a later phase. MCP does not launch Codex from n8n.

## Scope and acceptance
Phase 1 is repository configuration and agent prompts only. No live workflow import, runner or activation. Phase 2: manual issue intake, QC via ModelArk, Slack notification, then human approval. Phase 3: isolated authenticated Codex runner, tests and draft PRs. Never merge main automatically.
Existing source docs and issue template must remain unchanged. Verify branch diff, local connectivity, credential scope and MCP availability before activation. See https://docs.n8n.io/ and https://developers.openai.com/codex/.
