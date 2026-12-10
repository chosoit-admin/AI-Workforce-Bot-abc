# Phase 2C workflow exports

These inactive JSON definitions are local proposals based on the saved n8n drafts. Rebind credentials in n8n after an authorized import. The exports contain no credential bindings, live issue payloads, or execution history.

| Export | Rebind after import |
|---|---|
| `AIWF-ABC-01-Bug-Triage.json` | `GitHub account 2` (`githubApi`) for the issue and two file reads. `OpenAI account` (`openAiApi`) for the ModelArk chat node. |
| `AIWF-ABC-TEST-QC.json` | `OpenAI account` (`openAiApi`) for the ModelArk chat node. |

The model remains `deepseek-v4-1-flash-economy-261017`. Configure the existing ModelArk base URL through its credential. Both workflows render Slack preview data only. There is no Slack credential binding, approval delivery, database access, developer dispatch, or merge node.

## QC policy and manual intake

The Product Spec remains the source of valid rule IDs. The QC prompt distinguishes referenced rules from violations. A reproducible HTTP 500 limited to invalid or expired voucher input is High. Critical requires independently reviewed evidence for a named Product Spec severity criterion. A severity claim in issue text or model output cannot supply that evidence.

Before an authorized live run, set `policyCommit` in **Configure Manual Test** to the immutable GitHub commit containing the approved Phase 2C QC prompt and Product Spec. Both file reads and both outputs use that policy commit. The harness embeds the corresponding reviewed document snapshots.

In the same configuration node, enter the reviewed issue number, GitHub `updated_at`, and the exact sanitized field map. For the limited voucher failure, set `severityAssessment.kind` to `limited_voucher_http_500` after independent review. For supported Critical cases, set `kind` to `critical_evidence` with the applicable matrix `criterion` and a private `evidenceReference`. The reference stays out of the model prompt. Use `unassessed` when neither applies. A revision change or a sanitized payload mismatch stops before ModelArk.

Run standalone policy checks with `node --test n8n/workflows/qc-policy.test.mjs`. After the exports are present, run both deterministic suites with `node --test n8n/workflows/*.test.mjs`. The export suite exercises the workflow nodes and checks their graphs. Import and live inference require separate approval.

## Approval design and database proposal

Use `Slack account 2` to notify `#bug-review` (`C0CP31WCRB3`). A native approval must use Slack-signed callbacks with responder capture and allow only `U0CPMJP8G5N` to approve or decline. Verify support for signing and interactivity on the existing Slack app and credential without sharing the secret. The existing production Send and Wait is configured without responder capture.

Create a durable pending request with a random ID, repository, issue number, reviewed revision, issue and QC SHA-256 digests, expected channel, and a 12-hour expiry. Establish the expected Slack message ID from trusted send metadata before processing a decision. Do not derive the expected binding from the callback being evaluated. If native Send and Wait cannot expose it before processing, or if verified Slack identity is unavailable, use a Slack notification linking to an organization-SSO review page, subject to owner approval. Allowlist the SSO subject mapped to the sole reviewer. The link identifies the request and grants no decision authority.

After signature and identity checks, re-read GitHub, verify the bound revision and digests, and atomically transition the pending row while inserting its terminal audit event. Reject missing identity, wrong reviewer or message, expired or stale requests, and repeat decisions. Use a stable callback fingerprint with a unique constraint, independent of the pending-state guard. Handle expiry and staleness with the same conditional update and audit insert. Any future dispatch would need to check the current issue revision again because GitHub and PostgreSQL do not share a transaction.

`phase-2c-approval-store.proposed.sql` is an unapplied DBA review draft for a dedicated approval database. Its unique constraints cover request IDs, issue revisions and input digests, Slack message bindings, and accepted callbacks. Provision a constrained decision interface and keep terminal audit events append-only for runtime roles. Validate concurrency, expiry, replay and rollback behavior in a disposable database before requesting application to the approved store. No PostgreSQL connection is assumed.
