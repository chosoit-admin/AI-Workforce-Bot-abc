# Approval store deployment readiness

This document records disposable validation and deployment prerequisites. See [the production Windows runbook](PRODUCTION-WINDOWS.md) for the exact future procedure. Production startup, account provisioning, n8n credential binding, and authenticated Slack callbacks need separate approval.

## Approved target

Use the existing Linux-container Docker engine on the Windows VPS and keep n8n's SQLite backend and `n8n_default` network. Add only the standalone `aiwf-approval` Compose project. The owner confirmed approximately 4 GiB of Docker memory capacity. The earlier n8n sample was 952.4 MiB. Budgeting the full PostgreSQL limit of 512 MiB leaves approximately 2,632 MiB (2.57 GiB) before other workloads and memory spikes.

The official Docker Hub registry returned the same index for `postgres:16-alpine` and `postgres:16.16-alpine` during this review. Both Compose definitions use the patch tag and immutable index hash.

| Manifest | SHA-256 |
|---|---|
| Multi-platform index | `a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf` |
| Linux AMD64 | `5d522d0586817f1c679d9ae2c1952fc2989fefe65d48738982b48501c558f6ee` |
| Linux ARM64 | `5b14fc9616acf889e2ed93fb21c5c74a2dbc905ee73950a5bae31a0f6c81f5ce` |

## VPS preflight and disposable Docker validation

From the repo root in Windows PowerShell 7.3 or later, check live capacity, the existing n8n container baseline, and network membership. These commands read metadata and do not display container environments.

```powershell
docker info --format '{{.OSType}}/{{.Architecture}} memory={{.MemTotal}}'
docker inspect n8n --format '{{.Id}} {{.State.StartedAt}} {{.State.Status}}'
docker stats --no-stream
docker system df
docker network inspect n8n_default --format '{{range .Containers}}{{println .Name}}{{end}}'
docker buildx imagetools inspect 'postgres:16.16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf'
```

Record the selected manifest for the actual platform. Review current and peak Docker usage, storage for the volume and backups, and membership of the shared network. Confirm no different deployment already owns the production container or volume names before requesting startup.

To run the Docker acceptance checks, use the following command. It creates a unique disposable project, private network, volume, and synthetic password in an ACL-restricted temporary directory. It exercises migrations and SQL regressions, checks the image, resource caps, published ports and network attachment, restores a binary test dump and compares data and grants, and tests container replacement with the same test volume and production-derived HBA rules. Cleanup is limited to that disposable project and its temporary directory. It does not touch production services.

```powershell
pwsh -NoProfile -File .\infra\approval-store\Test-Disposable.ps1
```

Capture the pass/fail summary, platform, and synthetic backup hash. Repeat the read-only n8n status check and confirm its container ID and start time still match. A failed check blocks production startup.

### Evidence before VPS testing

Both Compose definitions passed static validation. PostgreSQL 16.16 passed the 12 synthetic database regressions in a disposable native cluster. A local restart preserved all 13 synthetic requests and seven audit events with identical contents. A production-derived HBA file parsed successfully and SCRAM allowed runtime TCP access to the test approval database while rejecting bootstrap TCP access and runtime TCP access to another database. The Windows script passed PowerShell syntax validation. The Docker backup and restore, container replacement, resource enforcement, and network-isolation checks still require a Docker engine run.

The owner subsequently reported a successful disposable run on the Windows VPS, including all 12 SQL regressions, backup and restore, persistence, caps, isolation, and cleanup. The archived test ZIP and its packaged source files were independently checked. The VPS copy's checksum and the sanitized execution report must be reviewed to bind the run independently to that archive.

## Production runbook after separate authorization

1. Have the owner approve the exact Git revision, disposable test results, fresh capacity and network checks, and the backup location. Prepare a unique bootstrap password file outside Git with tight Windows ACLs. Verify Docker Desktop can mount it without broadening access. Configure `AIWF_BOOTSTRAP_PASSWORD_FILE` and retain the reviewed image pin.
2. From `infra/approval-store`, validate with `docker compose --env-file .env -f compose.yaml config --quiet`. With explicit startup authorization, run `docker compose --env-file .env -f compose.yaml up -d --wait postgres`. This is the approval-store project only. Keep the existing n8n project and SQLite file outside the deployment.
3. Check the running image, memory and CPU limits, volume destination, and network attachment. Confirm it has zero published ports. A `pg_isready` health result indicates that the listener responds. Verify authenticated catalog queries over the local socket to confirm both migrations, owners, role flags, database privileges, and HBA parsing before accepting the deployment. Confirm n8n uptime and container identity remain unchanged.
4. Take an encrypted custom-format `pg_dump` of `aiwf_approval` to restricted storage and retain the versioned role and migration definitions separately. Rehearse restores on a separate PostgreSQL instance or disposable database with the expected roles already present. Match request and audit counts and content and verify restored ACLs. Keep production secrets out of dumps and the Git repository.
5. If startup or validation fails, stop only this service with `docker compose --env-file .env -f compose.yaml stop postgres`, preserve its volume, and capture the failure. For a later image rollback, prefer the prior tested image on a compatible cluster or a verified backup restored to a separate volume. Obtain approval before any production restore or data replacement.

Leave runtime and callback login disabled during the initial deployment. Enabling `aiwf_runtime` and binding an n8n credential is a separate authorization. Any later Slack approval callback also needs independent signature and responder verification by the trusted application boundary. Production HBA permits only the restricted runtime role over TCP to the approval database. Restrict membership of `n8n_default` and require verified TLS if the traffic crosses an untrusted link.

## Proposed Git scope

Review and stage only `infra/approval-store/`, including both Compose definitions, the HBA policy, environment template, two migrations, test runner and dependency lock, PowerShell harness, and documentation. Suggested message: `feat(infra): prepare pinned PostgreSQL approval store`. Leave the deferred SQL proposal under `n8n/workflows/` untracked. Exclude secret files, local configuration, backup archives, test artifacts, and installed dependencies.
