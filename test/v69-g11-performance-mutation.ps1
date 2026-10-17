param([string]$ScratchRoot = 'E:\CogniG-scratch\v69-g11-performance-mutation-20261017')
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$scratch = [System.IO.Path]::GetFullPath($ScratchRoot)
if (-not $scratch.StartsWith('E:\CogniG-scratch\', [System.StringComparison]::OrdinalIgnoreCase)) { throw 'scratch path escaped' }
New-Item -ItemType Directory -Force -Path $scratch | Out-Null
$env:TEMP = $scratch
$env:TMP = $scratch
$sourcePath = Join-Path $repo 'src/services/observation-ingestion-service.ts'
$original = [System.IO.File]::ReadAllBytes($sourcePath)
$utf8 = [System.Text.UTF8Encoding]::new($false)
$npmCli = 'C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js'
$electron = Join-Path $repo 'node_modules/electron/dist/electron.exe'
function Run-Build([string]$Name) {
  env -u NODE_ENV node $npmCli run build *> (Join-Path $scratch "$Name.log")
  $code = $LASTEXITCODE
  Set-Content -LiteralPath (Join-Path $scratch "$Name.exit") -Value $code
  if ($code -ne 0) { throw "build failed: $Name" }
}
$runnerCode = 0
Push-Location $repo
try {
  $text = $utf8.GetString($original)
  $pattern = '(?ms)^      // A new key has exactly one candidate\..*?^      continue;\r?\n'
  if ([regex]::Matches($text, $pattern).Count -ne 1) { throw 'fast path anchor mismatch' }
  try {
    $slowSource = [regex]::Replace($text, $pattern, '')
    $cachedInsert = 'insertContribution.run(obsId, batchId, row.value);'
    if ([regex]::Matches($slowSource, [regex]::Escape($cachedInsert)).Count -ne 1) { throw 'cached contribution anchor mismatch' }
    $slowSource = $slowSource.Replace($cachedInsert, "db.prepare('INSERT OR IGNORE INTO historian_observation_contributions(observation_id,batch_id,candidate_value) VALUES (?,?,?)').run(obsId, batchId, row.value);")
    [System.IO.File]::WriteAllBytes($sourcePath, $utf8.GetBytes($slowSource))
    Run-Build 'slow-build'
    env -u NODE_ENV $electron --no-sandbox test/v69-g11-import-performance.js *> (Join-Path $scratch 'slow-red.log')
    $redCode = $LASTEXITCODE
    Set-Content -LiteralPath (Join-Path $scratch 'slow-red.exit') -Value $redCode
    $log = Get-Content -LiteralPath (Join-Path $scratch 'slow-red.log') -Raw
    $redVerified = $redCode -eq 1 -and $log -match 'G11_IMPORT_100K_UNDER_30S: [0-9]+ms must be below 30000ms'
  } finally { [System.IO.File]::WriteAllBytes($sourcePath, $original) }
  if ([Convert]::ToBase64String([System.IO.File]::ReadAllBytes($sourcePath)) -ne [Convert]::ToBase64String($original)) { throw 'source bytes not restored' }
  Run-Build 'restored-build'
  env -u NODE_ENV $electron --no-sandbox test/v69-g11-import-performance.js *> (Join-Path $scratch 'restored-green.log')
  $greenCode = $LASTEXITCODE
  Set-Content -LiteralPath (Join-Path $scratch 'restored-green.exit') -Value $greenCode
  if ($greenCode -ne 0) { throw 'restored performance gate failed' }
  if (-not $redVerified) { throw 'expected a real elapsed-time assertion failure, not an import/setup failure' }
  Write-Host 'PASS G11_IMPORT_PERFORMANCE_NAMED_MUTATION_AND_RESTORATION'
} catch { $runnerCode = 1; Write-Host $_ } finally {
  Pop-Location
  Set-Content -LiteralPath (Join-Path $scratch 'runner.exit') -Value $runnerCode
}
exit $runnerCode
