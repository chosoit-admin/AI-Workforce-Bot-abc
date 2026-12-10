# AI Workforce — Phase 1 (macOS + Docker)
This adds n8n and a dedicated PostgreSQL database without changing existing product documentation or application database choices. No application source or test runner is assumed to exist.

## Start
Install Docker Desktop, Git, VS Code and optionally GitHub CLI and Codex CLI. From the repository root on the feature branch:
```sh
umask 077
if [ ! -e .env ]; then
  printf 'N8N_VERSION=latest\nPOSTGRES_PASSWORD=%s\nN8N_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env
fi
docker compose config --quiet
docker compose up -d
docker compose ps
curl --fail http://localhost:5678/healthz
```
Open http://localhost:5678 and create the owner account. Keep the encryption key and database password backed up securely; do not regenerate for an existing instance. Pin N8N_VERSION after validating a release. PostgreSQL is internal; n8n is bound to loopback.

## Integrations (manual, Phase 2)
- ModelArk: create Header Auth credential in n8n with Authorization: Bearer <API key>. POST https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions with your actual model ID and messages. Verify endpoint and billing in your account. Send only sanitized data.
- GitHub: use a repository-scoped token with Contents read and Issues read/write for triage. Use polling initially; localhost cannot receive GitHub webhooks. Use separate credentials for later developer writes.
- Slack: create an app with chat:write, install it, invite it to #bug-review, configure credential and channel ID in n8n. Test with a harmless message.
- Codex: install the official CLI/IDE extension and authenticate. If the installed n8n version supports instance MCP, enable it and copy its actual server URL and auth method. Run codex mcp add n8n --url <server-url>; use codex mcp login n8n for OAuth if supported. Never commit tokens. MCP lets Codex call n8n; it does not let n8n launch Codex.
- Store provider credentials in n8n or appropriate local secret storage, not .env.example or Git.

## Future workflow
Poll GitHub issues with status:triage; fetch product spec; call ModelArk with agents/qc-agent.md; validate output against a strict schema; deduplicate jobs; update allowed labels and notify Slack. Verify human approval independently before dispatch. Future Codex runner requires authenticated API, isolated workspaces, timeouts, least privilege and draft PRs only. No runner or active workflows are included in Phase 1.

## Operations
docker compose logs -f n8n
docker compose stop
docker compose up -d
Do not use docker compose down -v unless intentionally deleting all data. Back up PostgreSQL and the encryption key securely. The Mac must remain awake for local automation.

## Acceptance checklist
- Compose config validates; both services start and health endpoint responds.
- n8n owner login works and data survives restart.
- .env is ignored and no credentials are committed.
- Existing files remain unchanged; no merge into main.
- Integration credentials and workflow execution are tested separately in Phase 2.

References: https://docs.n8n.io/hosting/installation/docker/ and https://developers.openai.com/codex/
