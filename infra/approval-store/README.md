# AI Workforce approval store

This standalone Compose project is staged for owner review. It uses a dedicated PostgreSQL server and database. The existing n8n stack, SQLite file, and workflows are outside this project.

## VPS capacity and deployment preflight

The proposed service is `aiwf-postgres` on `n8n_default`. It uses the named volume `aiwf_postgres_data`, an internal port of 5432, no published host ports, a 512 MiB memory limit, 0.5 CPU, 32 MB shared buffers, and at most 20 connections. The owner confirmed Docker memory capacity is now approximately 4 GiB. Using the earlier 952.4 MiB n8n observation and reserving the full database limit leaves about 2,632 MiB (2.57 GiB) before other Docker usage or n8n spikes. Check fresh Docker metrics and peak usage before deployment.

On the VPS, check `docker info --format '{{.MemTotal}}'`, `docker stats --no-stream`, `docker system df`, and `docker network inspect n8n_default --format '{{.Name}} {{.Driver}} {{.Internal}}'`. Verify Docker's actual storage drive, backup space, and trusted network membership. The shared Docker network permits other attached containers to reach the listener. Keep membership limited and add TLS with server verification before using an untrusted network.

Use the [environment template](.env.example) to point Compose at a protected password file outside this repository. Restrict its Windows ACL to the deployment operator and Docker access required for mounting. Check that PostgreSQL can read the mounted password file without broadening access to it. Compose injects the file via `POSTGRES_PASSWORD_FILE`. The template contains paths only. Validate with `docker compose --env-file .env -f compose.yaml config --quiet`. Do not print interpolated configuration or put passwords in command arguments.

Both Compose files pin the official `postgres:16.16-alpine` multi-platform manifest. Verify the Docker engine is Linux and check the platform manifest in the [deployment runbook](DEPLOYMENT.md). Review future tag and digest updates together, take and test a backup, validate the new image against disposable data, and schedule rollout separately. Use a PostgreSQL-supported procedure for a future major upgrade.

## Migrations, accounts, and approval boundary

The official image runs the two numbered migrations once when the database volume is empty. Treat an initialization failure as a deployment failure and inspect it before retrying. For later upgrades, apply only newly reviewed migration files in order with error-stop enabled. The earlier deferred SQL under `n8n/workflows/` is historical and must stay outside the migration directory.

- `aiwf_bootstrap` is the image initialization administrator. The supplied HBA policy limits this role to the container's local socket. Restrict Docker administration to trusted operators.
- `aiwf_owner` owns the database and routines and cannot log in. `aiwf_migrator` can explicitly assume ownership for reviewed migrations. It starts with login disabled and is limited to local socket access by the HBA policy.
- `aiwf_runtime` starts with login disabled. On separate authorization, an operator sets a unique SCRAM password using interactive `psql \password` and enables login. Bind only this restricted role to a dedicated n8n PostgreSQL credential. It may register a fully bound request or expire a due request. It cannot issue a decision, read or write the tables directly, create objects, or edit audit history.
- `aiwf_callback` starts with login disabled and has no HBA entry. Phase 2C.5 must verify Slack signatures, freshness, workspace and channel, responder identity, and trusted message binding before this capability is provisioned for a separate trusted callback service. That service must also freshly fetch the GitHub revision, compute its sanitized digest, and supply the stored QC digest. PostgreSQL validates bindings and authorization against its allowlist. It cannot authenticate Slack or independently fetch GitHub. Never grant the callback role to `aiwf_runtime`.

Use bound parameters for all routine arguments. An exact registration retry returns the existing request UUID. A conflicting binding raises an error. The registration timestamp starts the 12-hour timer. The decision function locks the request, evaluates expiry with the server clock after the lock, and writes the terminal state and audit event in one transaction. A callback digest is unique across consumed decisions. A stale or expired outcome is terminal and grants no approval. Terminal decisions are immutable through the runtime and callback interfaces. The store has no dispatch operation, including when a `needs_information` review is approved.

Back up the dedicated database and keep a protected migration and role-grant inventory. Encrypt backups, restrict restore access, and rehearse a restore on isolated PostgreSQL 16. Retain only request metadata, digests, and audit data needed for review. Keep API credentials, raw issue text, Slack request bodies, and credential backups out of the approval store.

## Disposable regression test

Create a disposable password file outside the repo and point `AIWF_TEST_BOOTSTRAP_PASSWORD_FILE` at it in the shell. From this directory, run:

```sh
docker compose -f compose.test.yaml --profile regression config --quiet
docker compose -f compose.test.yaml up -d --wait postgres
docker compose -f compose.test.yaml --profile regression run --rm tests
```

The test project uses a private internal network and its own Compose-scoped volume. It never attaches to `n8n_default` and does not publish ports. The tests require an empty, newly initialized `aiwf_approval_test` database and exercise real independent connections. When finished, tear down only the disposable project with `docker compose -f compose.test.yaml --profile regression down --volumes`. This removes the synthetic test volume. Keep the production Compose file and volume outside this cleanup.
