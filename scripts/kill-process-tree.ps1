param(
  [string]$IdentityBase64,
  [switch]$SingleProcess,
  [switch]$RegistryFromStdin
)

$ErrorActionPreference = 'Stop'
if ($RegistryFromStdin) {
  try {
    $registered = @(([Console]::In.ReadToEnd() | ConvertFrom-Json))
    if ($registered.Count -eq 0) { exit 0 }
  } catch {
    Write-Error 'VERIFY_PROCESS_REGISTRY_INVALID'
    exit 2
  }

  function Test-RegisteredIdentity {
    param(
      [object]$Current,
      [object]$Expected
    )
    if ($null -eq $Current) { return $true }
    $creation = $Current.CreationDate.ToUniversalTime().ToString('o')
    if ($creation -ne [string]$Expected.creationKey) { return $false }
    if ([string]$Current.CommandLine -cne [string]$Expected.exactCommandLine) { return $false }
    if (-not [string]::IsNullOrWhiteSpace([string]$Expected.exactExecutablePath) -and
        ([string]$Current.ExecutablePath).ToLowerInvariant() -ne
          ([string]$Expected.exactExecutablePath).ToLowerInvariant()) { return $false }
    return $true
  }

  # Fail closed before changing process state. This guarantees a forged/stale
  # registry cannot partially kill an unrelated process tree.
  foreach ($expected in $registered) {
    $targetId = [int]$expected.pid
    if ($targetId -le 0 -or [string]::IsNullOrWhiteSpace([string]$expected.creationKey)) {
      Write-Error 'VERIFY_PROCESS_REGISTRY_INVALID'
      exit 2
    }
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $targetId" -ErrorAction SilentlyContinue
    if (-not (Test-RegisteredIdentity -Current $current -Expected $expected)) {
      Write-Error "VERIFY_PROCESS_IDENTITY_MISMATCH pid=$targetId"
      exit 4
    }
  }

  $ordered = @($registered | Sort-Object @{ Expression = { [int]$_.depth }; Descending = $true })
  foreach ($expected in $ordered) {
    $targetId = [int]$expected.pid
    # Revalidate immediately before Stop-Process to close the gap between the
    # all-or-nothing preflight and leaf-first termination.
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $targetId" -ErrorAction SilentlyContinue
    if ($null -eq $current) { continue }
    if (-not (Test-RegisteredIdentity -Current $current -Expected $expected)) {
      Write-Error "VERIFY_PROCESS_IDENTITY_MISMATCH pid=$targetId"
      exit 4
    }
    Stop-Process -Id $targetId -Force -ErrorAction Stop
    try {
      Wait-Process -Id $targetId -Timeout 2 -ErrorAction SilentlyContinue
    } catch {
      # Identity is checked again below; timeout never authorizes lock cleanup.
    }
    $remaining = Get-CimInstance Win32_Process -Filter "ProcessId = $targetId" -ErrorAction SilentlyContinue
    if ($null -ne $remaining) {
      if (-not (Test-RegisteredIdentity -Current $remaining -Expected $expected)) {
        Write-Error "VERIFY_PROCESS_IDENTITY_MISMATCH pid=$targetId"
        exit 4
      }
      Write-Error "VERIFY_PROCESS_STILL_RUNNING pid=$targetId"
      exit 6
    }
  }
  exit 0
}

try {
  if ([string]::IsNullOrWhiteSpace($IdentityBase64)) { throw 'missing identity' }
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
