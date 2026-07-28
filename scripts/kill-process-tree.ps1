param(
  [Parameter(Mandatory = $true)]
  [string]$IdentityBase64,
  [switch]$SingleProcess
)

$ErrorActionPreference = 'Stop'
try {
  $identityJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($IdentityBase64))
  $identity = $identityJson | ConvertFrom-Json
  $rootId = [int]$identity.pid
  if ($rootId -le 0 -or [string]::IsNullOrWhiteSpace([string]$identity.creationKey)) { throw 'invalid identity' }
} catch {
  Write-Error 'VERIFY_PROCESS_IDENTITY_INVALID'
  exit 2
}

$root = Get-CimInstance Win32_Process -Filter "ProcessId = $rootId" -ErrorAction SilentlyContinue
if ($null -eq $root) { exit 0 }

$rootCreation = $root.CreationDate.ToUniversalTime().ToString('o')
$rootCommand = [string]$root.CommandLine
$ownerToken = [string]$identity.ownerToken
$commandFragment = [string]$identity.commandFragment
$identityMismatch = $rootCreation -ne [string]$identity.creationKey
if ($SingleProcess) {
  $identityMismatch = $identityMismatch -or
    $rootCommand -cne [string]$identity.exactCommandLine
  if (-not [string]::IsNullOrWhiteSpace([string]$identity.exactExecutablePath)) {
    $identityMismatch = $identityMismatch -or
      ([string]$root.ExecutablePath).ToLowerInvariant() -ne ([string]$identity.exactExecutablePath).ToLowerInvariant()
  }
} else {
  $identityMismatch = $identityMismatch -or
    [string]::IsNullOrWhiteSpace($ownerToken) -or
    -not $rootCommand.Contains($ownerToken) -or
    [string]::IsNullOrWhiteSpace($commandFragment) -or
    $rootCommand.IndexOf($commandFragment, [StringComparison]::OrdinalIgnoreCase) -lt 0
}
if ($identityMismatch) {
  Write-Error "VERIFY_PROCESS_IDENTITY_MISMATCH pid=$rootId"
  exit 4
}

$refused = $false
$visited = @{}

function Stop-VerifiedTree {
  param(
    [int]$TargetId,
    [string]$ExpectedCreation
  )
  if ($TargetId -le 0 -or $visited.ContainsKey($TargetId)) { return }
  $visited[$TargetId] = $true

  # Poll while the verified parent is alive so a just-created child cannot be
  # missed and orphaned by killing cmd/npm first.
  for ($pass = 0; $pass -lt 3; $pass++) {
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $TargetId" -ErrorAction SilentlyContinue)
    foreach ($child in $children) {
      $childId = [int]$child.ProcessId
      $childCreation = $child.CreationDate.ToUniversalTime().ToString('o')
      Stop-VerifiedTree -TargetId $childId -ExpectedCreation $childCreation
    }
    if ($pass -lt 2) { Start-Sleep -Milliseconds 75 }
  }

  $current = Get-CimInstance Win32_Process -Filter "ProcessId = $TargetId" -ErrorAction SilentlyContinue
  if ($null -eq $current) { return }
  $currentCreation = $current.CreationDate.ToUniversalTime().ToString('o')
  if ($currentCreation -ne $ExpectedCreation) {
    Write-Error "VERIFY_PROCESS_DESCENDANT_IDENTITY_MISMATCH pid=$TargetId"
    $script:refused = $true
    return
  }
  Stop-Process -Id $TargetId -Force -ErrorAction SilentlyContinue
}

if ($SingleProcess) {
  Stop-Process -Id $rootId -Force -ErrorAction SilentlyContinue
} else {
  Stop-VerifiedTree -TargetId $rootId -ExpectedCreation $rootCreation
}
if ($refused) { exit 5 }
exit 0
