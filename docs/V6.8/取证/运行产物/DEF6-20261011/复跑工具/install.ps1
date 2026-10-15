$ErrorActionPreference='Stop'
$out='E:\GitHub\Cogni-G\docs\V6.8\取证\运行产物\DEF6-20261011'
foreach($gate in @('verify','test-ui','package-validation')){if((Get-Content -LiteralPath (Join-Path $out ($gate+'.exit')) -Raw).Trim() -ne '0'){throw ('前置门未通过：'+$gate)}}
$root='C:\Users\Administrator\AppData\Local\Programs\CogniG'
if(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq (Join-Path $root 'CogniG.exe') -or $_.ExecutablePath -eq (Join-Path $root 'resources\cognig-ml-release\ml_server\ml_server.exe')}){throw '应用或侧车仍在运行，禁止升级'}
$backup=Get-Content -LiteralPath (Join-Path $out 'userdata-backup.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if((Get-FileHash -LiteralPath (Join-Path $backup.original 'chemical-decision.db') -Algorithm SHA256).Hash -ne $backup.database_sha256){throw '冷备后原用户库发生变化，须重新留存'}
$package=Get-Content -LiteralPath (Join-Path $out 'package-validation.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if((Get-FileHash -LiteralPath $package.installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $package.sha256){throw '安装器校验变化'}
$installed=(Start-Process -FilePath $package.installer -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru).ExitCode
$installed | Set-Content -LiteralPath (Join-Path $out 'install.exit') -Encoding ASCII
if($installed -ne 0){throw '安装器退出失败'}
if((Get-FileHash -LiteralPath (Join-Path $root 'resources\app.asar') -Algorithm SHA256).Hash.ToLowerInvariant() -ne $package.asar_sha256){throw '安装主程序字节不一致'}
if((Get-FileHash -LiteralPath (Join-Path $backup.original 'chemical-decision.db') -Algorithm SHA256).Hash -ne $backup.database_sha256){throw '安装过程修改了用户数据库'}
@{installed_root=$root;asar_sha256=$package.asar_sha256;userdata_database_unchanged=$true;key_fields_read=$false;old_install_preserved='E:\CogniG-scratch\def6-20261011\prior-closure4-installer.exe';time=(Get-Date).ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'installed-byte-check.json') -Encoding UTF8
Write-Output '新包已安装，主程序字节一致，原用户数据库未变。'
