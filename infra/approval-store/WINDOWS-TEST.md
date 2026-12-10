# Windows VPS disposable PostgreSQL test

This package is for synthetic testing only. It includes no production Compose file, n8n workflow, or credential. The test uses the existing local Windows Docker named pipe, a unique Compose project, a private internal network, and a disposable named volume. It publishes no ports and leaves the existing n8n container, SQLite database, and `n8n_default` network untouched.

## Requirements

- Windows PowerShell 7.3 or newer. PowerShell 7.6.11 is suitable.
- Running Docker with the Compose plugin, a local named-pipe endpoint, and Linux AMD64 containers.
- Access to Docker Hub for the pinned PostgreSQL image and Node.js test image, and access to the npm registry during the test-runner build. The package includes the source files and npm lockfile. It does not bundle container images or npm packages.
- A local extraction directory and access to a Windows temporary directory where the operator can apply a restrictive ACL. Docker must be able to mount the generated secret file.

PostgreSQL is pinned to official `postgres:16.16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf`. The verified Linux AMD64 child manifest is `sha256:5d522d0586817f1c679d9ae2c1952fc2989fefe65d48738982b48501c558f6ee`.

## Verify and run

1. Compare the ZIP's SHA-256 with the separately supplied package digest using `Get-FileHash -Algorithm SHA256 -LiteralPath .\AIWF-PostgreSQL-VPS-Disposable-Test.zip`. Extract it to a new local directory and open that directory in PowerShell.
2. Verify every packaged file against the included manifest.

```powershell
Get-Content -LiteralPath .\SHA256SUMS | ForEach-Object {
    if ($_ -notmatch '^([0-9a-f]{64})  ([A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*)$') {
        throw 'Invalid checksum manifest entry'
    }
    $expected = $Matches[1]
    $path = $Matches[2]
    if (@($path.Split('/') | Where-Object { $_ -in '.', '..' }).Count) { throw 'Invalid path' }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant() -ne $expected) {
        throw "Checksum mismatch: $path"
    }
}
```

3. Confirm the Docker engine, running container usage, and Docker storage. The script also samples Docker memory immediately before starting PostgreSQL, budgets 512 MiB for the database and 256 MiB for the runner, and stops if the observed container usage cannot fit with the test budget. That estimate is a point-in-time admission check. Keep capacity for host workloads, image builds, and spikes.

```powershell
docker info --format '{{.OSType}}/{{.Architecture}} memory={{.MemTotal}}'
docker stats --no-stream
docker system df
docker compose version
pwsh -NoProfile -File .\Test-Disposable.ps1
```

Use `-ReportPath .\approval-test-report.json` to select a new output file. The run creates a random test password and applies a Windows ACL to its temporary directory before writing the password. No environment file or manual password input is required.

## Expected checks and cleanup

The sanitized JSON records PASS, FAIL, or NOT_RUN for capacity and isolation preflight, the image and PostgreSQL resource limits, the database suite, backup and restore, persistence and access rules, cleanup, and the existing n8n container's identity and start time. It includes the synthetic backup checksum when available. It omits passwords, issue payloads, raw database rows, and command logs. Keep only this report for sharing. `PACKAGE-VALIDATION.json` records the separate packaging checks performed before delivery.

The suite checks database role separation, authorization and missing identity, idempotency and replay, issue binding, expiry after locking, concurrent terminal decisions, rollback, audit consistency, and injection-resistant parameter binding. It checks the restored data and runtime privileges, and replaces only the disposable container to verify persistent volume behavior. The synthetic dump and temporary password file are removed during cleanup.

On failure, stop before any deployment and share the sanitized report. The harness removes only the Compose project it generated. A cleanup failure reports that project name for review. Do not use Docker-wide prune commands. This test never enables production Slack callbacks or creates n8n credentials.
