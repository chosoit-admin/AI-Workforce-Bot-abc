#Requires -Version 7.3
[CmdletBinding()]
param([string]$ReportPath)

$ErrorActionPreference = 'Stop'
$PSNativeCommandArgumentPassing = 'Standard'

function Invoke-Docker {
    & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed (exit $LASTEXITCODE)." }
}

function Assert-Test($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

$id = [guid]::NewGuid().ToString('N')
$project = "aiwf-approval-test-$id"
$ReportPath = if ($ReportPath) { [IO.Path]::GetFullPath($ReportPath) } else {
    Join-Path (Get-Location).Path "$project-report.json"
}
if (Test-Path -LiteralPath $ReportPath) { throw 'Choose a new report path.' }
$scratch = Join-Path ([IO.Path]::GetTempPath()) $project
$compose = Join-Path $PSScriptRoot 'compose.test.yaml'
$pin = 'postgres:16.16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf'
$base = @('compose', '--project-name', $project, '-f', $compose, '--profile', 'regression')
$current = $base
$started = $false
$scratchCreated = $false
$n8nBaseline = $null
$activeCheck = 'preflight'
$checks = [ordered]@{
    preflight = 'NOT_RUN'
    private_secret_and_compose = 'NOT_RUN'
    image_limits_network_and_migrations = 'NOT_RUN'
    database_regression = 'NOT_RUN'
    backup_restore_and_acl = 'NOT_RUN'
    persistence_and_hba = 'NOT_RUN'
    cleanup = 'NOT_RUN'
    n8n_unchanged = 'NOT_RUN'
}
$report = [ordered]@{
    project = $project
    started_at_utc = [DateTimeOffset]::UtcNow.ToString('o')
    image = $pin
    checks = $checks
}
$previousImage = $env:AIWF_POSTGRES_IMAGE
$previousSecret = $env:AIWF_TEST_BOOTSTRAP_PASSWORD_FILE
$previousHba = $env:AIWF_TEST_HBA_FILE

function Invoke-Database {
    Invoke-Docker exec $container sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; exec "$@"' sh @args
}

function Get-DockerCapacity {
    $limit = [int64]((Invoke-Docker info --format '{{.MemTotal}}' | Out-String).Trim())
    $total = 0.0
    $units = @{ B = 1; KiB = 1KB; MiB = 1MB; GiB = 1GB; TiB = 1TB }
    foreach ($line in (Invoke-Docker stats --no-stream --format '{{.MemUsage}}')) {
        if ($line -notmatch '^\s*([0-9.]+)\s*(B|KiB|MiB|GiB|TiB)\s*/') {
            throw 'Docker returned an unexpected memory-usage format.'
        }
        $total += [double]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture) * $units[$Matches[2]]
    }
    $budget = 768MB
    [ordered]@{
        engine_mib = [math]::Round($limit / 1MB, 1)
        observed_running_container_mib = [math]::Round($total / 1MB, 1)
        postgres_and_test_runner_budget_mib = $budget / 1MB
        remaining_after_test_budget_mib = [math]::Round(($limit - $total - $budget) / 1MB, 1)
    }
}

function Assert-ProjectEmpty {
    foreach ($resource in @('container', 'network', 'volume')) {
        $flags = if ($resource -eq 'container') { '-aq' } else { '-q' }
        $left = (Invoke-Docker $resource ls $flags --filter "label=com.docker.compose.project=$project" | Out-String).Trim()
        Assert-Test (!$left) "Unexpected disposable $resource resources for $project."
    }
}

function Get-Fingerprint([string]$Database) {
    $sql = @'
SELECT md5(
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.request_id)::text FROM aiwf.approval_request r)
  || (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.request_id)::text FROM aiwf.approval_event e)
);
'@
    $result = (Invoke-Database psql -X -w -At -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d $Database -c $sql | Out-String).Trim()
    Assert-Test ($result -match '^[0-9a-f]{32}$') 'The synthetic fixture fingerprint is missing.'
    return $result
}

function Get-TestContainer {
    $cid = (Invoke-Docker @current ps -q postgres | Out-String).Trim()
    Assert-Test ($cid -match '^[0-9a-f]{12,64}$') 'The disposable service did not return one container ID.'
    $info = (Invoke-Docker inspect $cid | Out-String | ConvertFrom-Json)[0]
    Assert-Test ($info.Config.Labels.'com.docker.compose.project' -eq $project) 'Unexpected Compose project.'
    Assert-Test ($info.Config.Image -eq $pin) 'The container image is not the pinned image.'
    Assert-Test ($info.HostConfig.Memory -eq 536870912 -and $info.HostConfig.NanoCpus -eq 500000000) 'Resource caps differ.'
    $bindings = @($info.HostConfig.PortBindings.PSObject.Properties | Where-Object { $_ })
    Assert-Test ($bindings.Count -eq 0) 'A host port is published.'
    $networks = @($info.NetworkSettings.Networks.PSObject.Properties.Name)
    Assert-Test ($networks.Count -eq 1 -and $networks[0] -eq "${project}_test_private") 'Unexpected network attachment.'
    $network = (Invoke-Docker network inspect $networks[0] | Out-String | ConvertFrom-Json)[0]
    Assert-Test ($network.Internal -and $network.Labels.'com.docker.compose.project' -eq $project) 'Test network is not Compose-owned and internal.'
    $mount = @($info.Mounts | Where-Object Destination -eq '/var/lib/postgresql/data')
    Assert-Test ($mount.Count -eq 1 -and $mount[0].Name -eq "${project}_test_data") 'Unexpected data volume.'
    $volume = (Invoke-Docker volume inspect $mount[0].Name | Out-String | ConvertFrom-Json)[0]
    Assert-Test ($volume.Labels.'com.docker.compose.project' -eq $project) 'Test volume is not Compose-owned.'
    return $cid
}

try {
    Assert-Test $IsWindows 'Use Windows PowerShell 7.3 or later.'
    $null = Get-Command docker -ErrorAction Stop
    $null = Invoke-Docker compose version --short
    # Verify the active Docker endpoint before issuing any mutations.
    $endpoint = $env:DOCKER_HOST
    if (!$endpoint -or $env:DOCKER_CONTEXT) {
        $context = (Invoke-Docker context show | Out-String).Trim()
        $endpoint = (Invoke-Docker context inspect $context --format '{{.Endpoints.docker.Host}}' | Out-String).Trim()
    }
    Assert-Test ($endpoint -match '^npipe:/+\./pipe/') 'Select a local Windows named-pipe Docker engine.'
    $engine = (Invoke-Docker info --format '{{.OSType}}/{{.Architecture}}' | Out-String).Trim()
    Assert-Test ($engine -match '^linux/(x86_64|amd64)$') 'This package targets a Linux AMD64 Docker engine.'
    $report.platform = $engine
    $n8nBaseline = (Invoke-Docker inspect n8n --format '{{.Id}}|{{.State.StartedAt}}|{{.State.Running}}' | Out-String).Trim()
    Assert-Test ($n8nBaseline -match '\|true$') 'The existing n8n container is not running.'
    Assert-ProjectEmpty
    $report.capacity_before_build = Get-DockerCapacity
    Assert-Test ($report.capacity_before_build.remaining_after_test_budget_mib -ge 0) 'The Docker memory sample does not fit the disposable test budget.'
    $checks.preflight = 'PASS'
    $activeCheck = 'private_secret_and_compose'
    New-Item -ItemType Directory -Path $scratch | Out-Null
    $scratchCreated = $true
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $scratch /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the disposable secret directory.' }
    $env:AIWF_TEST_BOOTSTRAP_PASSWORD_FILE = Join-Path $scratch 'password'
    $env:AIWF_POSTGRES_IMAGE = $pin
    $password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    [IO.File]::WriteAllText($env:AIWF_TEST_BOOTSTRAP_PASSWORD_FILE, $password)
    Remove-Variable password

    Invoke-Docker @base config --quiet
    $checks.private_secret_and_compose = 'PASS'
    $activeCheck = 'image_limits_network_and_migrations'
    $started = $true
    Invoke-Docker @base build tests
    $report.capacity_before_start = Get-DockerCapacity
    Assert-Test ($report.capacity_before_start.remaining_after_test_budget_mib -ge 0) 'Docker memory changed and no longer fits the disposable test budget.'
    Invoke-Docker @base up -d --wait postgres
    $container = Get-TestContainer
    $version = (Invoke-Database psql -X -w -At -U aiwf_bootstrap -d aiwf_approval_test -c 'SHOW server_version_num;' | Out-String).Trim()
    Assert-Test ($version -eq '160016') 'Unexpected PostgreSQL patch version.'
    $tuningSql = "SELECT current_setting('shared_buffers') || '/' || current_setting('max_connections');"
    $tuning = (Invoke-Database psql -X -w -At -U aiwf_bootstrap -d aiwf_approval_test -c $tuningSql | Out-String).Trim()
    Assert-Test ($tuning -eq '32MB/20') 'PostgreSQL tuning differs from the proposed settings.'
    $report.postgres_version_number = $version
    $checks.image_limits_network_and_migrations = 'PASS'

    $activeCheck = 'database_regression'
    Invoke-Docker @base run --rm tests
    $checks.database_regression = 'PASS'
    $fingerprint = Get-Fingerprint 'aiwf_approval_test'

    $activeCheck = 'backup_restore_and_acl'
    # Preserve the binary dump byte-for-byte, including under Windows PowerShell redirection rules.
    Invoke-Database pg_dump -w -U aiwf_bootstrap -Fc -f /tmp/aiwf-test.dump aiwf_approval_test
    $dump = Join-Path $scratch 'aiwf-test.dump'
    Invoke-Docker cp "${container}:/tmp/aiwf-test.dump" $dump
    $report.synthetic_backup_sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $dump).Hash.ToLowerInvariant()
    Invoke-Docker cp $dump "${container}:/tmp/aiwf-restore.dump"
    Invoke-Database createdb -w -U aiwf_bootstrap -O aiwf_owner aiwf_restore_test
    Invoke-Database pg_restore -w -U aiwf_bootstrap --exit-on-error --single-transaction -d aiwf_restore_test /tmp/aiwf-restore.dump
    Assert-Test ((Get-Fingerprint 'aiwf_restore_test') -eq $fingerprint) 'Restored request or audit data differ.'
    $aclSql = @'
SELECT has_table_privilege('aiwf_runtime','aiwf.approval_event','UPDATE')
    OR has_table_privilege('aiwf_runtime','aiwf.approval_event','DELETE')
    OR has_function_privilege('aiwf_runtime', p.oid, 'EXECUTE')
FROM pg_proc p
WHERE p.pronamespace = 'aiwf'::regnamespace AND p.proname = 'decide_request';
'@
    $acl = (Invoke-Database psql -X -w -At -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d aiwf_restore_test -c $aclSql | Out-String).Trim()
    Assert-Test ($acl -eq 'f') 'Restored runtime access exceeds the reviewed privileges.'
    $checks.backup_restore_and_acl = 'PASS'
    Write-Host 'Backup and restore passed: request and audit rows match, and runtime privileges remain restricted.'

    $activeCheck = 'persistence_and_hba'
    # Recreate only the disposable server, using the production HBA rules with the test database name.
    $hba = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'pg_hba.conf') -Raw) -replace '(?<!\w)aiwf_approval(?!\w)', 'aiwf_approval_test'
    $env:AIWF_TEST_HBA_FILE = Join-Path $scratch 'pg_hba.conf'
    [IO.File]::WriteAllText($env:AIWF_TEST_HBA_FILE, ($hba -replace "`r`n", "`n"))
    $override = Join-Path $scratch 'hba.yaml'
    [IO.File]::WriteAllText($override, @'
services:
  postgres:
    command: ["postgres", "-c", "shared_buffers=32MB", "-c", "max_connections=20", "-c", "hba_file=/etc/aiwf/pg_hba.conf"]
    volumes:
      - type: bind
        source: ${AIWF_TEST_HBA_FILE:?Set the generated test HBA path}
        target: /etc/aiwf/pg_hba.conf
        read_only: true
'@)
    $current = @('compose', '--project-name', $project, '-f', $compose, '-f', $override, '--profile', 'regression')
    Invoke-Docker @current config --quiet
    $previous = $container
    Invoke-Docker @current up -d --wait --force-recreate postgres
    $container = Get-TestContainer
    Assert-Test ($container -ne $previous -and (Get-Fingerprint 'aiwf_approval_test') -eq $fingerprint) 'Data did not survive container replacement.'
    $hbaErrors = (Invoke-Database psql -X -w -At -U aiwf_bootstrap -d aiwf_approval_test -c 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL;' | Out-String).Trim()
    Assert-Test ($hbaErrors -eq '0') 'The production-derived HBA rules contain errors.'
    $output = & docker exec $container sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; exec psql -X -w -h 127.0.0.1 -U aiwf_bootstrap -d aiwf_approval_test -c "SELECT 1"' 2>&1
    $code = $LASTEXITCODE
    Assert-Test ($code -ne 0 -and ($output | Out-String) -match 'no pg_hba.conf entry') 'Bootstrap TCP access was not explicitly refused.'

    # Reuse the disposable secret only for this synthetic TCP positive control.
    Invoke-Docker exec $container sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; printf "%s\n%s\n" "$PGPASSWORD" "$PGPASSWORD" | psql -X -w -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d aiwf_approval_test -c "\password aiwf_runtime"'
    Invoke-Database psql -X -w -v ON_ERROR_STOP=1 -U aiwf_bootstrap -d aiwf_approval_test -c 'ALTER ROLE aiwf_runtime LOGIN;'
    $runtime = (Invoke-Database psql -X -w -At -h 127.0.0.1 -U aiwf_runtime -d aiwf_approval_test -c 'SELECT current_user;' | Out-String).Trim()
    Assert-Test ($runtime -eq 'aiwf_runtime') 'Runtime access to the intended database failed.'
    $output = & docker exec $container sh -ec 'export PGPASSWORD="$(cat /run/secrets/bootstrap_password)"; exec psql -X -w -h 127.0.0.1 -U aiwf_runtime -d aiwf_restore_test -c "SELECT 1"' 2>&1
    $code = $LASTEXITCODE
    Assert-Test ($code -ne 0 -and ($output | Out-String) -match 'no pg_hba.conf entry') 'Runtime TCP access to another database was not explicitly refused.'
    $checks.persistence_and_hba = 'PASS'
    Write-Host 'Persistence, HBA database and role isolation, resource caps, and network isolation passed.'
} catch {
    $checks[$activeCheck] = 'FAIL'
    Write-Host "FAIL: $activeCheck. See the sanitized report for the stage outcome."
} finally {
    try {
        if ($started) {
            Invoke-Docker @current down --volumes --rmi local
            Assert-ProjectEmpty
        }
        if ($scratchCreated) { Remove-Item -LiteralPath $scratch -Recurse }
        $checks.cleanup = 'PASS'
    } catch {
        $checks.cleanup = 'FAIL'
        Write-Host "FAIL: cleanup for disposable project $project."
        if ($scratchCreated -and (Test-Path -LiteralPath $scratch)) {
            try { Remove-Item -LiteralPath $scratch -Recurse } catch { Write-Host 'Disposable secret directory needs local cleanup.' }
        }
    } finally {
        $env:AIWF_POSTGRES_IMAGE = $previousImage
        $env:AIWF_TEST_BOOTSTRAP_PASSWORD_FILE = $previousSecret
        $env:AIWF_TEST_HBA_FILE = $previousHba
    }
    if ($n8nBaseline) {
        try {
            $after = (Invoke-Docker inspect n8n --format '{{.Id}}|{{.State.StartedAt}}|{{.State.Running}}' | Out-String).Trim()
            $checks.n8n_unchanged = if ($after -eq $n8nBaseline) { 'PASS' } else { 'FAIL' }
        } catch { $checks.n8n_unchanged = 'FAIL' }
    }
    $report.finished_at_utc = [DateTimeOffset]::UtcNow.ToString('o')
    $report.result = if (@($checks.Values | Where-Object { $_ -ne 'PASS' }).Count -eq 0) { 'PASS' } else { 'FAIL' }
    $out = [IO.FileStream]::new($ReportPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($report | ConvertTo-Json -Depth 6) + [Environment]::NewLine)
        $out.Write($bytes, 0, $bytes.Length)
    } finally { $out.Dispose() }
    Write-Host "$($report.result): sanitized report at $ReportPath"
}
if ($report.result -ne 'PASS') { exit 1 }
