#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  captureProcessIdentity,
  captureProcessTree,
  matchesProcessIdentity,
  terminateRegisteredProcesses,
  terminateOwnedProcessTree,
} = require('./verify-process-identity');

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isStrictChild(parentPath, childPath) {
  const rel = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function registryEntry(identity) {
  return {
    pid: identity.pid,
    parentPid: Number.isInteger(identity.parentPid) ? identity.parentPid : null,
    depth: Number(identity.depth || 0),
    creationKey: String(identity.creationKey || ''),
    commandLine: String(identity.commandLine || ''),
    executablePath: String(identity.executablePath || ''),
  };
}

function mergeRegistry(state, existing, snapshot) {
  const entries = new Map();
  if (existing && existing.token === state.token && Array.isArray(existing.processes)) {
    for (const item of existing.processes) {
      if (item && Number.isInteger(item.pid) && item.creationKey) {
        entries.set(`${item.pid}:${item.creationKey}`, registryEntry(item));
      }
    }
  }
  for (const item of snapshot || []) {
    entries.set(`${item.pid}:${item.creationKey}`, registryEntry(item));
  }
  return {
    schema: 1,
    token: state.token,
    repoHash: state.repoHash,
    rootIdentity: state.childIdentity,
    updatedAt: new Date().toISOString(),
    processes: [...entries.values()],
  };
}

function writeRegistryAtomic(registryPath, registry) {
  const tempPath = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(registry)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(tempPath, registryPath);
  } finally {
    try { fs.rmSync(tempPath, { force: true }); } catch {}
  }
}

function refreshRegistry(state) {
  try {
    const snapshot = captureProcessTree(state.childIdentity);
    if (!snapshot) return false;
    const existing = readJson(state.registryPath);
    writeRegistryAtomic(state.registryPath, mergeRegistry(state, existing, snapshot));
    return true;
  } catch {
    // Keep the previous atomic snapshot. A transient filesystem/CIM failure must
    // not terminate the watchdog and silently abandon a later runner crash.
    return false;
  }
}

function readVerifiedRegistry(state) {
  const registry = readJson(state.registryPath);
  if (!registry || registry.schema !== 1 || registry.token !== state.token ||
      registry.repoHash !== state.repoHash || !Array.isArray(registry.processes)) return null;
  const root = registry.rootIdentity;
  if (!root || root.pid !== state.childIdentity.pid ||
      root.creationKey !== state.childIdentity.creationKey ||
      root.ownerToken !== state.token) return null;
  return registry;
}

function cleanupOwnedState(state) {
  const lockRoot = path.resolve(path.join(os.tmpdir(), 'cognig-verify-locks'));
  const lockPath = path.resolve(state.lockPath || '');
  const tempRoot = path.resolve(os.tmpdir());
  const tempDir = path.resolve(state.tempDir || '');
  const lock = readJson(lockPath);
  const owner = readJson(path.join(tempDir, '.cognig-verify-owner.json'));

  if (!isStrictChild(lockRoot, lockPath) || path.extname(lockPath) !== '.lock') return;
  if (!lock || lock.token !== state.token || lock.pid !== state.parentPid || lock.childPid !== state.childPid) return;
  if (!owner || owner.token !== state.token || owner.repoHash !== state.repoHash) return;

  // Capture once more while the verified launcher is still alive. Entries from
  // earlier snapshots remain registered, so cmd/npm handoff or reparenting
  // cannot make a long-running body invisible at cleanup time.
  refreshRegistry(state);
  const registry = readVerifiedRegistry(state);
  if (!registry) return;

  let processesClean = true;
  processesClean = terminateRegisteredProcesses(registry.processes) && processesClean;
  // If the root survived a registration race, the original token-bearing
  // identity is still required before recursively stopping its current tree.
  const currentRoot = captureProcessIdentity(lock.childIdentity.pid);
  if (currentRoot) processesClean = terminateOwnedProcessTree(lock.childIdentity) && processesClean;
  // 身份不匹配时绝不删除锁/temp；它们是 PID reuse 或外部同名进程未被误杀的证据。
  if (!processesClean) return;

  if (isStrictChild(tempRoot, tempDir) && path.basename(tempDir).startsWith('cognig-verify-')) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // The lock remains as evidence if cleanup cannot complete.
      return;
    }
  }

  const current = readJson(lockPath);
  if (current && current.token === state.token) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // A later verify will conservatively treat a live owner as active or reap this stale lock.
    }
  }
}

function main() {
  let state;
  try {
    state = JSON.parse(Buffer.from(process.argv[2] || '', 'base64').toString('utf8'));
  } catch {
    process.exit(2);
  }

  let stopped = false;
  const poll = () => {
    if (stopped) return;
    const lock = readJson(state.lockPath);
    if (!lock || lock.token !== state.token) {
      stopped = true;
      process.exit(0);
    }
    const actualParent = captureProcessIdentity(state.parentPid);
    if (matchesProcessIdentity(actualParent, state.parentIdentity)) {
      refreshRegistry(state);
      setTimeout(poll, 150);
      return;
    }
    stopped = true;
    cleanupOwnedState(state);
    process.exit(0);
  };
  poll();
}

main();
