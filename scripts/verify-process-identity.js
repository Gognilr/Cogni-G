#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !!error && error.code === 'EPERM';
  }
}

function captureWindowsIdentity(pid) {
  const script = [
    `$p=Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue`,
    'if ($null -eq $p) { exit 3 }',
    '$o=[pscustomobject]@{',
    'pid=[int]$p.ProcessId',
    "creationKey=$p.CreationDate.ToUniversalTime().ToString('o')",
    'commandLine=[string]$p.CommandLine',
    'executablePath=[string]$p.ExecutablePath',
    '}',
    '$o | ConvertTo-Json -Compress',
  ].join('\n');
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  if (result.status !== 0 || !result.stdout) return null;
  try {
    const parsed = JSON.parse(result.stdout.trim());
    return {
      pid: Number(parsed.pid),
      creationKey: String(parsed.creationKey || ''),
      commandLine: String(parsed.commandLine || ''),
      executablePath: String(parsed.executablePath || ''),
    };
  } catch {
    return null;
  }
}

function captureProcIdentity(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    const startTime = fields[19];
    const commandLine = fs.readFileSync(`/proc/${pid}/cmdline`).toString('utf8').split('\0').filter(Boolean).join(' ');
    const executablePath = fs.readlinkSync(`/proc/${pid}/exe`);
    return { pid, creationKey: startTime, commandLine, executablePath };
  } catch {
    return null;
  }
}

function captureProcessIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return process.platform === 'win32' ? captureWindowsIdentity(pid) : captureProcIdentity(pid);
}

function captureWindowsProcessTree(expectedRoot) {
  const expected = Buffer.from(JSON.stringify(expectedRoot), 'utf8').toString('base64');
  const script = [
    `$expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${expected}')) | ConvertFrom-Json`,
    '$all=@(Get-CimInstance Win32_Process -ErrorAction Stop)',
    '$root=$all | Where-Object { [int]$_.ProcessId -eq [int]$expected.pid } | Select-Object -First 1',
    'if ($null -eq $root) { exit 3 }',
    "$rootCreation=$root.CreationDate.ToUniversalTime().ToString('o')",
    '$rootCommand=[string]$root.CommandLine',
    'if ($rootCreation -ne [string]$expected.creationKey) { exit 4 }',
    'if (-not [string]::IsNullOrWhiteSpace([string]$expected.ownerToken) -and -not $rootCommand.Contains([string]$expected.ownerToken)) { exit 4 }',
    'if (-not [string]::IsNullOrWhiteSpace([string]$expected.commandFragment) -and $rootCommand.IndexOf([string]$expected.commandFragment,[StringComparison]::OrdinalIgnoreCase) -lt 0) { exit 4 }',
    '$byParent=@{}',
    'foreach ($p in $all) {',
    '  $parent=[int]$p.ParentProcessId',
    '  if (-not $byParent.ContainsKey($parent)) { $byParent[$parent]=[Collections.Generic.List[object]]::new() }',
    '  $byParent[$parent].Add($p)',
    '}',
    '$result=[Collections.Generic.List[object]]::new()',
    '$queue=[Collections.Generic.Queue[object]]::new()',
    '$queue.Enqueue([pscustomobject]@{ process=$root; depth=0 })',
    '$visited=@{}',
    'while ($queue.Count -gt 0) {',
    '  $item=$queue.Dequeue()',
    '  $p=$item.process',
    '  $pidValue=[int]$p.ProcessId',
    '  if ($visited.ContainsKey($pidValue)) { continue }',
    '  $visited[$pidValue]=$true',
    '  $result.Add([pscustomobject]@{',
    '    pid=$pidValue',
    '    parentPid=[int]$p.ParentProcessId',
    '    depth=[int]$item.depth',
    "    creationKey=$p.CreationDate.ToUniversalTime().ToString('o')",
    '    commandLine=[string]$p.CommandLine',
    '    executablePath=[string]$p.ExecutablePath',
    '  })',
    '  if ($byParent.ContainsKey($pidValue)) {',
    '    foreach ($child in $byParent[$pidValue]) { $queue.Enqueue([pscustomobject]@{ process=$child; depth=([int]$item.depth + 1) }) }',
    '  }',
    '}',
    '@($result) | ConvertTo-Json -Compress -Depth 4',
  ].join('\n');
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], { windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
  if (result.status !== 0 || !result.stdout) return null;
  try {
    const parsed = JSON.parse(result.stdout.trim());
    return (Array.isArray(parsed) ? parsed : [parsed]).map(item => ({
      pid: Number(item.pid),
      parentPid: Number(item.parentPid),
      depth: Number(item.depth),
      creationKey: String(item.creationKey || ''),
      commandLine: String(item.commandLine || ''),
      executablePath: String(item.executablePath || ''),
    }));
  } catch {
    return null;
  }
}

function captureProcessTree(expectedRoot) {
  if (!expectedRoot || !Number.isInteger(expectedRoot.pid)) return null;
  if (process.platform === 'win32') return captureWindowsProcessTree(expectedRoot);
  const actual = captureProcessIdentity(expectedRoot.pid);
  return matchesProcessIdentity(actual, expectedRoot)
    ? [{ ...actual, parentPid: null, depth: 0 }]
    : null;
}

function matchesProcessIdentity(actual, expected) {
  if (!actual || !expected) return false;
  if (actual.pid !== expected.pid || actual.creationKey !== expected.creationKey) return false;
  if (expected.ownerToken && !actual.commandLine.includes(expected.ownerToken)) return false;
  if (expected.commandFragment && !actual.commandLine.toLowerCase().includes(String(expected.commandFragment).toLowerCase())) return false;
  if (Object.prototype.hasOwnProperty.call(expected, 'exactCommandLine') &&
      actual.commandLine !== expected.exactCommandLine) return false;
  if (expected.exactExecutablePath &&
      String(actual.executablePath || '').toLowerCase() !== String(expected.exactExecutablePath).toLowerCase()) return false;
  return true;
}

function terminateWindowsProcess(expected, singleProcess, evidence) {
  const encoded = Buffer.from(JSON.stringify(expected), 'utf8').toString('base64');
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(__dirname, 'kill-process-tree.ps1'),
    '-IdentityBase64',
    encoded,
  ];
  if (singleProcess) args.push('-SingleProcess');
  const result = spawnSync('powershell.exe', args, {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').trim();
    evidence.write(`[verify-runner] VERIFY_PROCESS_CLEANUP_REFUSED：pid=${expected.pid}${detail ? ` ${detail}` : ''}\n`);
    return false;
  }
  return !isPidAlive(expected.pid);
}

function terminateOwnedProcessTree(expected, evidence = process.stderr) {
  if (!expected || !Number.isInteger(expected.pid)) return false;
  const actual = captureProcessIdentity(expected.pid);
  if (!actual) return true;
  if (!matchesProcessIdentity(actual, expected)) {
    evidence.write(`[verify-runner] VERIFY_PROCESS_IDENTITY_MISMATCH：pid=${expected.pid}；未执行终止，锁与临时目录保留为证据。\n`);
    return false;
  }

  if (process.platform === 'win32') {
    return terminateWindowsProcess(expected, false, evidence);
  }

  try {
    process.kill(-expected.pid, 'SIGKILL');
  } catch {
    try {
      process.kill(expected.pid, 'SIGKILL');
    } catch {
      return !isPidAlive(expected.pid);
    }
  }
  return !isPidAlive(expected.pid);
}

function terminateRegisteredProcesses(entries, evidence = process.stderr) {
  if (!Array.isArray(entries)) return false;
  const unique = new Map();
  for (const entry of entries) {
    if (!entry || !Number.isInteger(entry.pid) || !entry.creationKey) {
      return false;
    }
    unique.set(`${entry.pid}:${entry.creationKey}`, entry);
  }
  const ordered = [...unique.values()].sort((a, b) =>
    Number(b.depth || 0) - Number(a.depth || 0));

  if (process.platform === 'win32') {
    const payload = ordered.map(entry => ({
      pid: entry.pid,
      depth: Number(entry.depth || 0),
      creationKey: String(entry.creationKey),
      exactCommandLine: String(entry.commandLine || ''),
      exactExecutablePath: String(entry.executablePath || ''),
    }));
    const result = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(__dirname, 'kill-process-tree.ps1'),
      '-RegistryFromStdin',
    ], {
      windowsHide: true,
      encoding: 'utf8',
      input: JSON.stringify(payload),
      timeout: 15000,
    });
    if (result.status !== 0) {
      const detail = String(result.stderr || result.stdout || '').trim();
      evidence.write(`[verify-runner] VERIFY_PROCESS_CLEANUP_REFUSED：registered-processes${detail ? ` ${detail}` : ''}\n`);
      return false;
    }
    return ordered.every(entry => !isPidAlive(entry.pid));
  }

  let ok = true;
  for (const entry of ordered) {
    const expected = {
      pid: entry.pid,
      creationKey: entry.creationKey,
      exactCommandLine: String(entry.commandLine || ''),
      exactExecutablePath: String(entry.executablePath || ''),
    };
    const actual = captureProcessIdentity(expected.pid);
    if (!actual) continue;
    if (!matchesProcessIdentity(actual, expected)) {
      evidence.write(`[verify-runner] VERIFY_PROCESS_IDENTITY_MISMATCH：pid=${expected.pid}；注册后身份已漂移，未执行终止。\n`);
      ok = false;
      continue;
    }
    try {
      process.kill(expected.pid, 'SIGKILL');
    } catch {
      ok = !isPidAlive(expected.pid) && ok;
    }
  }
  return ok && ordered.every(entry => !isPidAlive(entry.pid));
}

module.exports = {
  captureProcessIdentity,
  captureProcessTree,
  isPidAlive,
  matchesProcessIdentity,
  terminateRegisteredProcesses,
  terminateOwnedProcessTree,
};
