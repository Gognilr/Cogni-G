param(
  [string]$ScratchRoot = 'E:\CogniG-scratch\v69-g11-mutation-20261018'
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
$node = 'C:\Program Files\nodejs\node.exe'
$electronCli = Join-Path $repo 'node_modules\electron\cli.js'

function Save-Exit([string]$Name, [int]$Code) {
  $path = Join-Path $scratch "$Name.exit"
  Set-Content -LiteralPath $path -Value $Code
  $stored = (Get-Content -LiteralPath $path -Raw).Trim()
  if ($stored -ne [string]$Code) { throw "exit receipt mismatch for ${Name}: '$stored' != '$Code'" }
  Write-Host "$Name exit=$stored"
}

function Invoke-Gate([string]$Name, [string]$Gate, [string]$Mutation = '', [string]$ExpectedFailure = '') {
  Push-Location $repo
  try {
    Remove-Item Env:G11_REPOSITORY_MUTATION -ErrorAction SilentlyContinue
    Remove-Item Env:G8_READING_KEY_MUTATION -ErrorAction SilentlyContinue
    if ($Mutation -eq 'g8-reading-key-fixed') { $env:G8_READING_KEY_MUTATION = 'fixed-id' }
    elseif ($Mutation) { $env:G11_REPOSITORY_MUTATION = $Mutation }
    if ($Gate -eq 'g11') { & $envCommand -u NODE_ENV $node $electronCli --no-sandbox 'test/v69-g11-deterministic-observations.js' *> (Join-Path $scratch "$Name.log") }
    elseif ($Gate -eq 'g10lab') { & $envCommand -u NODE_ENV $node $electronCli --no-sandbox 'test/v69-g10-lab-canonical.js' *> (Join-Path $scratch "$Name.log") }
    else { throw "unknown gate $Gate" }
    $code = $LASTEXITCODE
  } finally {
    Remove-Item Env:G11_REPOSITORY_MUTATION -ErrorAction SilentlyContinue
    Remove-Item Env:G8_READING_KEY_MUTATION -ErrorAction SilentlyContinue
    Pop-Location
  }
  Save-Exit $Name $code
  $logPath = Join-Path $scratch "$Name.log"
  if ($ExpectedFailure) {
    $text = Get-Content -LiteralPath $logPath -Raw
    if ($code -ne 1 -or -not $text.Contains("FAIL $ExpectedFailure")) {
      Get-Content -LiteralPath $logPath -Tail 35
      throw "in-memory mutation $Name did not fail specifically at $ExpectedFailure (exit=$code)"
    }
    Write-Host "CONFIRMED named red: $ExpectedFailure"
  } elseif ($code -ne 0) {
    Get-Content -LiteralPath $logPath -Tail 35
    throw "green gate failed: $Name"
  }
}

$runnerCode = 0
try {
  Invoke-Gate 'g11-minbatch-reverse-red' 'g11' 'g11-minbatch-reverse' 'G11_FIXED_RECEIPT_SET_REPLAY_ORDER_INDEPENDENT'
  Invoke-Gate 'g11-delete-no-rejudge-red' 'g11' 'g11-delete-no-rejudge' 'G11_DELETE_WINNER_PROMOTES_REMAINING_VALUE'
  Invoke-Gate 'g11-rejected-source-unfiltered-red' 'g11' 'g11-rejected-source-unfiltered' 'G11_REJECTED_SOURCE_NOT_CANONICAL_BACKING'
  Invoke-Gate 'g8-reading-key-fixed-id-red' 'g10lab' 'g8-reading-key-fixed' 'G8_LAB_CURRENT_READING_KEY_KIND'
  Invoke-Gate 'g11-final-green' 'g11'
  Invoke-Gate 'g10-lab-final-green' 'g10lab'
  Write-Host 'THREE G11 AND ONE G8 IDENTITY IN-MEMORY MUTATIONS PRODUCED THEIR NAMED REDS; FINAL GATES PASSED.'
} catch {
  $runnerCode = 1
  Write-Error $_
} finally {
  Save-Exit 'mutation-runner' $runnerCode
}
if ($runnerCode -ne 0) { exit $runnerCode }
