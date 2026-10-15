$ErrorActionPreference = 'Stop'
$out = 'E:\GitHub\Cogni-G\docs\V6.8\取证\运行产物\OBS5-装机-20261015'
$root = 'C:\Users\Administrator\AppData\Local\Programs\CogniG'
$userDb = 'C:\Users\Administrator\AppData\Roaming\工智策\chemical-decision.db'
if (Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ($root + '*') }) { throw '应用或侧车仍在运行，禁止升级' }
$package = Get-Content -LiteralPath (Join-Path $out 'package-validation.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $package.installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $package.sha256) { throw '安装器校验变化' }
$before = if (Test-Path -LiteralPath $userDb) { (Get-FileHash -LiteralPath $userDb -Algorithm SHA256).Hash } else { 'ABSENT' }
$code = (Start-Process -FilePath $package.installer -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
$code | Set-Content -LiteralPath (Join-Path $out 'install.exit') -Encoding ASCII
if ($code -ne 0) { throw ('安装器退出码 ' + $code) }
$asar = (Get-FileHash -LiteralPath (Join-Path $root 'resources\app.asar') -Algorithm SHA256).Hash.ToLowerInvariant()
if ($asar -ne $package.asar_sha256) { throw '安装主程序字节不一致' }
$after = if (Test-Path -LiteralPath $userDb) { (Get-FileHash -LiteralPath $userDb -Algorithm SHA256).Hash } else { 'ABSENT' }
if ($after -ne $before) { throw '安装过程修改了用户数据库' }
$seedTime = [Math]::Floor(((Get-Item -LiteralPath (Join-Path $root 'resources\seed-db\chemical-decision.db')).LastWriteTimeUtc - [datetime]'1970-01-01').TotalMilliseconds)
@{ installed_root = $root; asar_sha256 = $asar; user_database_unchanged = $true; installed_seed_mtime_ms = $seedTime; time = (Get-Date).ToString('o') } |
  ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'installed-byte-check.json') -Encoding UTF8
Write-Output ('installed asar=' + $asar + ' seed_mtime_ms=' + $seedTime)
