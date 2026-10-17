param(
  [string]$ScratchRoot = 'E:\CogniG-scratch\v69-luna-g11-20261017'
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$scratch = [System.IO.Path]::GetFullPath($ScratchRoot)
if (-not $scratch.StartsWith('E:\CogniG-scratch\', [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "scratch root must stay under E:\CogniG-scratch: $scratch"
}
New-Item -ItemType Directory -Force -Path $scratch | Out-Null
$env:TEMP = $scratch
$env:TMP = $scratch
Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
$envCommand = (Get-Command env.exe -ErrorAction Stop).Source
$npmCli = 'C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js'
$node = 'C:\Program Files\nodejs\node.exe'
$electron = Join-Path $repo 'node_modules\electron\dist\electron.exe'

function Save-Exit([string]$Name, [int]$Code) {
  $path = Join-Path $scratch "$Name.exit"
  Set-Content -LiteralPath $path -Value $Code
  $stored = (Get-Content -LiteralPath $path -Raw).Trim()
  if ($stored -ne [string]$Code) { throw "exit receipt mismatch for ${Name}: '$stored' != '$Code'" }
  Write-Host "$Name exit=$stored"
}

function Invoke-Build([string]$Name) {
  Push-Location $repo
  try { & $envCommand -u NODE_ENV $node $npmCli run build *> (Join-Path $scratch "$Name.log"); $code = $LASTEXITCODE }
  finally { Pop-Location }
  Save-Exit $Name $code
  if ($code -ne 0) { Get-Content -LiteralPath (Join-Path $scratch "$Name.log") -Tail 35; throw "build failed: $Name" }
}

function Invoke-Gate([string]$Name, [string]$Gate, [string]$ExpectedFailure = '') {
  Push-Location $repo
  try {
    if ($Gate -eq 'g11') { & $envCommand -u NODE_ENV $electron --no-sandbox 'test/v69-g11-deterministic-observations.js' *> (Join-Path $scratch "$Name.log") }
    elseif ($Gate -eq 'g10lab') { & $envCommand -u NODE_ENV $electron --no-sandbox 'test/v69-g10-lab-canonical.js' *> (Join-Path $scratch "$Name.log") }
    elseif ($Gate -eq 'g10product') { & $envCommand -u NODE_ENV $node 'test/v69-g10-product-paths.js' *> (Join-Path $scratch "$Name.log") }
    elseif ($Gate -eq 'i3b') { & $envCommand -u NODE_ENV $electron --no-sandbox 'test/v69-i3b-rebind.js' *> (Join-Path $scratch "$Name.log") }
    else { throw "unknown gate $Gate" }
    $code = $LASTEXITCODE
  } finally { Pop-Location }
  Save-Exit $Name $code
  $logPath = Join-Path $scratch "$Name.log"
  if ($ExpectedFailure) {
    $text = Get-Content -LiteralPath $logPath -Raw
    if ($code -ne 1 -or -not $text.Contains("FAIL $ExpectedFailure")) {
      Get-Content -LiteralPath $logPath -Tail 35
      throw "mutation $Name did not fail specifically at $ExpectedFailure (exit=$code)"
    }
    Write-Host "CONFIRMED named red: $ExpectedFailure"
  } elseif ($code -ne 0) {
    Get-Content -LiteralPath $logPath -Tail 35
    throw "green gate failed: $Name"
  }
}

function Mutate-And-Probe([string]$Name, [string]$RelativePath, [string]$Old, [string]$New, [string]$Gate, [string]$ExpectedFailure) {
  $file = Join-Path $repo $RelativePath
  $original = [System.IO.File]::ReadAllBytes($file)
  $encoding = [System.Text.UTF8Encoding]::new($false)
  $source = $encoding.GetString($original)
  $count = ([regex]::Matches($source, [regex]::Escape($Old))).Count
  if ($count -ne 1) { throw "$Name expected exactly one target in $RelativePath, found $count" }
  try {
    $mutated = $source.Replace($Old, $New)
    [System.IO.File]::WriteAllBytes($file, $encoding.GetBytes($mutated))
    Invoke-Build "$Name-build"
    Invoke-Gate "$Name-red" $Gate $ExpectedFailure
  } finally {
    [System.IO.File]::WriteAllBytes($file, $original)
  }
  $restored = [System.IO.File]::ReadAllBytes($file)
  if ([Convert]::ToBase64String($restored) -ne [Convert]::ToBase64String($original)) { throw "$Name source bytes were not restored" }
  Write-Host "RESTORED exact source bytes: $RelativePath"
}

$winnerFilter = 'const winnerSources = candidates.filter(c=>c.candidate_value===winner!.candidate_value &&' + "`n" +
  '    !excluded.has(`${c.batch_id}\u0000${c.candidate_value}`));'
$mutations = @(
  @{ Name='g11-minbatch-reverse'; Path='src/services/observation-ingestion-service.ts'; Old='if (!winner) winner = candidates.find(c => !excluded.has(`${c.batch_id}\u0000${c.candidate_value}`));'; New='if (!winner) winner = [...candidates].reverse().find(c => !excluded.has(`${c.batch_id}\u0000${c.candidate_value}`));'; Gate='g11'; Expected='G11_FIXED_RECEIPT_SET_REPLAY_ORDER_INDEPENDENT' },
  @{ Name='g11-delete-no-rejudge'; Path='src/services/observation-ingestion-service.ts'; Old='if (n) rebuildObservation(db,id);'; New="if (n) db.prepare('DELETE FROM historian_observation_sources WHERE observation_id=? AND batch_id=?').run(id,batchId);"; Gate='g11'; Expected='G11_DELETE_WINNER_PROMOTES_REMAINING_VALUE' },
  @{ Name='g11-rejected-source-unfiltered'; Path='src/services/observation-ingestion-service.ts'; Old=$winnerFilter; New='const winnerSources = candidates.filter(c=>c.candidate_value===winner!.candidate_value);'; Gate='g11'; Expected='G11_REJECTED_SOURCE_NOT_CANONICAL_BACKING' },
  @{ Name='g11-preserve-empty-disabled'; Path='src/services/historian-raw-layer.ts'; Old='{ preserveEmpty: true }'; New='{ preserveEmpty: false }'; Gate='g10lab'; Expected='G10_SINGLE_SOURCE_REDERIVE_KEEPS_READABLE_LINEAGE' }
)

$runnerCode = 0
try {
  foreach ($mutation in $mutations) {
    Mutate-And-Probe $mutation.Name $mutation.Path $mutation.Old $mutation.New $mutation.Gate $mutation.Expected
  }
  Invoke-Build 'g11-final-build'
  Invoke-Gate 'g11-final-green' 'g11'
  Invoke-Gate 'g10-product-final-green' 'g10product'
  Invoke-Gate 'g10-lab-final-green' 'g10lab'
  Invoke-Gate 'i3b-final-green' 'i3b'
  Write-Host 'ALL FOUR NAMED MUTATIONS RED; SOURCES RESTORED; FINAL GREEN GATES PASSED.'
} catch {
  $runnerCode = 1
  Write-Error $_
} finally {
  Save-Exit 'mutation-runner' $runnerCode
}
if ($runnerCode -ne 0) { exit $runnerCode }
