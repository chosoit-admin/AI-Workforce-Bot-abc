# Windows production deployment

**Prepared for review. Run the startup, credential, and recovery sections only after the owner authorizes them.** Work from the extracted production package in PowerShell 7.3 or newer. Verify its outer SHA-256 and every entry in `SHA256SUMS` before use. The package contains no disposable test stack, production secrets, or n8n workflow files.

## 1. Read-only preflight

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandArgumentPassing = 'Standard'
$pin = 'postgres:16.16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf'
function D {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed (exit $LASTEXITCODE)." }
}
function Test-N8nHealth {
    D exec n8n node -e 'fetch("http://127.0.0.1:"+(process.env.N8N_PORT || "5678")+"/healthz").then(r=>{console.log("n8n health HTTP "+r.status);if(!r.ok)process.exitCode=1}).catch(()=>{process.exitCode=1})'
}
$ctx = (D context show).Trim()
$endpoint = if ($env:DOCKER_HOST -and !$env:DOCKER_CONTEXT) { $env:DOCKER_HOST } else {
    (D context inspect $ctx --format '{{.Endpoints.docker.Host}}').Trim()
}
if ($endpoint -notmatch '^npipe:/+\./pipe/') { throw 'Select the local Windows Docker engine.' }
$platform = (D info --format '{{.OSType}}/{{.Architecture}}').Trim()
if ($platform -notmatch '^linux/(x86_64|amd64)$') { throw 'Expected Linux AMD64 containers.' }
[int64]$engineBytes = (D info --format '{{.MemTotal}}').Trim()
D stats --no-stream
D system df
Get-PSDrive -Name C,D | Select-Object Name,Free
D network inspect n8n_default --format '{{range .Containers}}{{println .Name}}{{end}}'
D buildx imagetools inspect $pin
$baseline = (D inspect n8n --format '{{.Id}}|{{.State.StartedAt}}|{{.State.Running}}').Trim()
if ($baseline -notmatch '\|true$') { throw 'n8n must be running before deployment.' }
Test-N8nHealth
$names = @(D container ls -a --format '{{.Names}}')
$volumes = @(D volume ls --format '{{.Name}}')
if ('aiwf-postgres' -in $names -or 'aiwf_postgres_data' -in $volumes) {
    throw 'A production name is already in use. Review ownership and recovery before starting.'
}
```

Compare the Docker manifest output with the verified Linux AMD64 child digest `sha256:5d522d0586817f1c679d9ae2c1952fc2989fefe65d48738982b48501c558f6ee`. From the latest owner figures, 3.869 GiB minus 604.2 MiB observed n8n usage and the full 512 MiB PostgreSQL cap leaves about 2,846 MiB (2.78 GiB) before other loads. Review the fresh running-container totals and peaks, the actual Docker storage location, backup space, and the membership of `n8n_default`. Obtain owner acceptance of the remaining capacity and network trust. The Docker network is shared. SCRAM authenticates connections but does not encrypt SQL traffic.

## 2. Create a protected secret and start only the standalone service

```powershell
$protectedDir = Join-Path $env:LOCALAPPDATA 'AIWF-ApprovalStore'
if (Test-Path -LiteralPath $protectedDir) { throw 'Review the existing protected directory before proceeding.' }
New-Item -ItemType Directory -Path $protectedDir | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $protectedDir /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not secure the password directory.' }
$env:AIWF_BOOTSTRAP_PASSWORD_FILE = Join-Path $protectedDir 'bootstrap-password'
$env:AIWF_POSTGRES_IMAGE = $pin
[IO.File]::WriteAllText($env:AIWF_BOOTSTRAP_PASSWORD_FILE,
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
D compose --project-name aiwf-approval -f compose.yaml config --quiet
D compose --project-name aiwf-approval -f compose.yaml up -d --wait postgres
```

Compose creates the named volume `aiwf_postgres_data` on first startup. The official image runs both numbered migrations on an empty data directory. If startup fails or initialization was partial, preserve the volume and use the failure procedure. A second startup is insufficient to finish failed initialization on a nonempty volume. Never regenerate or print the mounted bootstrap secret. Confirm Docker can mount the protected file without weakening access controls.

## 3. Verify the saved state

```powershell
function DB {
    D exec aiwf-postgres sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; exec "$@"' sh @args
}
D inspect aiwf-postgres --format '{{.Config.Image}} health={{.State.Health.Status}} mem={{.HostConfig.Memory}} cpu={{.HostConfig.NanoCpus}} ports={{json .HostConfig.PortBindings}}'
D inspect aiwf-postgres --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}} {{.Destination}}{{end}}{{end}}'
D inspect aiwf-postgres --format '{{range $name, $config := .NetworkSettings.Networks}}{{println $name}}{{end}}'
$sql = @'
SELECT current_database(), current_setting('server_version_num'),
       current_setting('shared_buffers'), current_setting('max_connections');
SELECT datname, pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database();
SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole
FROM pg_roles WHERE rolname IN ('aiwf_owner','aiwf_migrator','aiwf_runtime','aiwf_callback') ORDER BY 1;
SELECT count(*) AS hba_errors FROM pg_hba_file_rules WHERE error IS NOT NULL;
SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef,
       p.proconfig, has_function_privilege('aiwf_runtime',p.oid,'EXECUTE') AS runtime_execute,
       has_function_privilege('aiwf_callback',p.oid,'EXECUTE') AS callback_execute
FROM pg_proc p WHERE p.pronamespace='aiwf'::regnamespace ORDER BY 1;
SELECT count(*) AS request_rows FROM aiwf.approval_request;
SELECT count(*) AS event_rows FROM aiwf.approval_event;
'@
DB psql -X -w -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d aiwf_approval -c $sql
if ((D inspect n8n --format '{{.Id}}|{{.State.StartedAt}}|{{.State.Running}}').Trim() -ne $baseline) {
    throw 'The n8n baseline changed. Stop and investigate.'
}
Test-N8nHealth
```

Accept only the approved digest, healthy status, 536870912 memory bytes, 500000000 nano CPUs, no host port bindings, the expected volume and only `n8n_default`. The catalog should show version `160016`, `32MB`, 20 connections, owner `aiwf_owner`, no HBA parse errors, and zero initial rows. All four application roles start with login disabled. Runtime can execute only registration and expiry; callback can execute the decision function but has no login, no TCP HBA rule, and no runtime membership. An unauthenticated readiness probe is insufficient to establish those results.

### Runtime connectivity, after separate credential authorization

Use a unique password stored in the approved secret store. Open the local administrator session below, run `\password aiwf_runtime` interactively, then run `ALTER ROLE aiwf_runtime LOGIN;` and `\q`. Leave the callback role disabled.

```powershell
D exec -it aiwf-postgres sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; exec psql -X -w -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d aiwf_approval'
D exec -it aiwf-postgres psql -X -W -h 127.0.0.1 -U aiwf_runtime -d aiwf_approval -c 'SELECT current_user, current_database();'
```

The second command should return `aiwf_runtime` and `aiwf_approval`. Verify `aiwf-postgres` resolves from n8n with the command below. The loopback login and DNS check are separate. A full connectivity test from the n8n service still requires authorization for the credential binding or an equivalent approved client on the shared network.

```powershell
D exec n8n node -e 'require("node:dns").lookup("aiwf-postgres", e=>{if(e)process.exitCode=1;else console.log("Approval-store DNS OK")})'
```

## 4. Backup and isolated restore drill

After backup authorization, use a restricted directory on encrypted storage and confirm its ACL before copying. Archive the approved migrations and role grants alongside the backup. Passwords are provisioned separately.

```powershell
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
$containerDump = "/tmp/aiwf-approval-$stamp.dump"
$backup = Join-Path $protectedDir "aiwf-approval-$stamp.dump"
DB pg_dump -w -U aiwf_bootstrap -Fc -f $containerDump aiwf_approval
D cp "aiwf-postgres:${containerDump}" $backup
Get-FileHash -Algorithm SHA256 -LiteralPath $backup
DB rm -- $containerDump
```

To rehearse an approved restore, use a separate isolated PostgreSQL instance and volume. The following uses the separate disposable package's Compose file. In a separate PowerShell session, set its disposable password-file path to a securely generated **test-only** file. Run from that package's extracted directory with `$backup` set to the verified archive path. Restore real backups only in a trusted restricted environment. The restore runs on the disposable stack and never writes to the production database or n8n.

```powershell
function D {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed (exit $LASTEXITCODE)." }
}
$restoreProject = 'aiwf-restore-' + [guid]::NewGuid().ToString('N')
$restore = @('compose','--project-name',$restoreProject,'-f','compose.test.yaml')
D @restore config --quiet
D @restore up -d --wait postgres
$restoreId = (D @restore ps -q postgres).Trim()
D cp $backup "${restoreId}:/tmp/aiwf-restore.dump"
D exec $restoreId sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; createdb -w -U aiwf_bootstrap -O aiwf_owner aiwf_restore_test; pg_restore -w -U aiwf_bootstrap --exit-on-error --single-transaction -d aiwf_restore_test /tmp/aiwf-restore.dump'
D exec $restoreId sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; exec psql -X -w -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d aiwf_restore_test -c "$1"' sh 'SELECT (SELECT count(*) FROM aiwf.approval_request) AS requests, (SELECT count(*) FROM aiwf.approval_event) AS events;'
```

Compare counts and a deterministic request/audit fingerprint with the recorded source and verify restored routine ownership and ACLs. After approval to clean up the restored copy, run `D @restore down --volumes` for that generated project and protect or remove the temporary test secret per the restore policy. Keep the production volume outside cleanup.

## 5. Failure recovery and sign-off

- On production setup failure, stop only the approval service with `D compose --project-name aiwf-approval -f compose.yaml stop postgres`. Preserve the volume and secret. Retain a sanitized error summary. Do not retry a partial migration blindly, use `down --volumes` on production, or restart n8n or Docker.
- If rollback needs data recovery, review the backup and restore into an isolated target first. Swapping the production volume, restoring data, or rolling back to an earlier image needs separate approval.
- Record the image/platform, Docker caps, HBA result, volume and network identity, migration/catalog checks, backup checksum and restore evidence, and healthy unchanged n8n identity. Confirm SQLite is unchanged, no host port is published, and runtime and callback login states match the authorization. Authenticated Slack callbacks remain disabled.
