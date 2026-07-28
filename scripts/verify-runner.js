#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const {
  captureProcessIdentity,
  isPidAlive,
  matchesProcessIdentity,
  terminateRegisteredProcesses,
  terminateOwnedProcessTree,
} = require('./verify-process-identity');

const EXIT_ALREADY_RUNNING = 73;
const EXIT_SOURCE_POLLUTION = 74;
const EXIT_CLEANUP_FAILED = 75;
const EXIT_GIT_STATUS_FAILED = 76;
const LOCK_DIR = path.join(os.tmpdir(), 'cognig-verify-locks');
const SOURCE_ARTIFACT_RE = /^__.*(?:mutation|temp|tmp).*\.(?:js|jsx|ts|tsx)$/i;
const OWNER_MARKER = '.cognig-verify-owner.json';

function canonicalRepo(repoPath) {
  const resolved = fs.realpathSync.native
    ? fs.realpathSync.native(repoPath)
    : fs.realpathSync(repoPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function repoHash(repoPath) {
  return crypto.createHash('sha256').update(canonicalRepo(repoPath)).digest('hex');
}

function lockPathFor(repoPath) {
  return path.join(LOCK_DIR, `${repoHash(repoPath)}.lock`);
}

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

function removeOwnedLock(lockPath, token) {
  const current = readJson(lockPath);
  if (!current || current.token !== token) return false;
  try {
    fs.unlinkSync(lockPath);
    return true;
  } catch (error) {
    return error && error.code === 'ENOENT';
  }
}

function removeRunTemp(runTemp, token, expectedRepoHash) {
  if (!runTemp) return true;
  const tempRoot = path.resolve(os.tmpdir());
  const resolved = path.resolve(runTemp);
  if (!isStrictChild(tempRoot, resolved) || !path.basename(resolved).startsWith('cognig-verify-')) {
    return false;
  }
  const owner = readJson(path.join(resolved, OWNER_MARKER));
  if (!owner || owner.token !== token || owner.repoHash !== expectedRepoHash) return false;
  try {
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return !fs.existsSync(resolved);
  } catch {
    return false;
  }
}

function collectSourceArtifacts(repoPath) {
  const sourceRoot = path.join(repoPath, 'src');
  const found = [];

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && (
        entry.name === '__sq6_mutation_test.ts'
        || SOURCE_ARTIFACT_RE.test(entry.name)
      )) {
        found.push(path.relative(repoPath, fullPath).split(path.sep).join('/'));
      }
    }
  }

  walk(sourceRoot);
  return found.sort();
}

function gitStatusSnapshot(repoPath) {
  const result = spawnSync('git', [
    '-c',
    'core.quotepath=false',
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ], {
    cwd: repoPath,
    encoding: null,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : String(result.stderr || '');
    throw new Error(`VERIFY_GIT_STATUS_FAILED：${stderr.trim() || `git exit ${result.status}`}`);
  }
  return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout || '');
}

function formatGitStatus(snapshot) {
  return snapshot.toString('utf8').split('\0').filter(Boolean).join('\n');
}

function acquireLock(repoPath, runTemp, token, runnerIdentity) {
  fs.mkdirSync(LOCK_DIR, { recursive: true });
  const lockPath = lockPathFor(repoPath);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      const metadata = {
        schema: 1,
        token,
        pid: process.pid,
        childPid: null,
        repo: canonicalRepo(repoPath),
        tempDir: runTemp,
        startedAt: new Date().toISOString(),
        runnerIdentity,
      };
      fs.writeFileSync(fd, `${JSON.stringify(metadata)}\n`, 'utf8');
      return { fd, lockPath, metadata };
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
      const existingRaw = (() => {
        try {
          return fs.readFileSync(lockPath, 'utf8');
        } catch {
          return '';
        }
      })();
      let existing = null;
      try {
        existing = JSON.parse(existingRaw);
      } catch {
        // Malformed lock is stale only when it remains byte-for-byte unchanged.
      }
      const existingActual = existing && isPidAlive(existing.pid)
        ? captureProcessIdentity(existing.pid)
        : null;
      if (existing && matchesProcessIdentity(existingActual, existing.runnerIdentity)) {
        const owner = `${existing.pid}${existing.startedAt ? ` (${existing.startedAt})` : ''}`;
        const conflict = new Error(`VERIFY_ALREADY_RUNNING: repo=${canonicalRepo(repoPath)} owner=${owner}`);
        conflict.code = 'VERIFY_ALREADY_RUNNING';
        conflict.exitCode = EXIT_ALREADY_RUNNING;
        throw conflict;
      }

      let currentRaw = '';
      try {
        currentRaw = fs.readFileSync(lockPath, 'utf8');
      } catch (readError) {
        if (readError && readError.code === 'ENOENT') continue;
        throw readError;
      }
      if (currentRaw !== existingRaw) continue;
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkError) {
        if (!unlinkError || unlinkError.code !== 'ENOENT') throw unlinkError;
      }
    }
  }

  const contention = new Error(`VERIFY_LOCK_CONTENTION: repo=${canonicalRepo(repoPath)}`);
  contention.code = 'VERIFY_LOCK_CONTENTION';
  contention.exitCode = EXIT_ALREADY_RUNNING;
  throw contention;
}

function updateLock(lock, childIdentity, bodyRootPid = null, registryPath = null) {
  const childPid = childIdentity && childIdentity.pid;
  lock.metadata.childPid = childPid;
  lock.metadata.childIdentity = childIdentity;
  if (Number.isInteger(bodyRootPid)) lock.metadata.bodyRootPid = bodyRootPid;
  if (registryPath) lock.metadata.processRegistryPath = registryPath;
  lock.metadata.updatedAt = new Date().toISOString();
  fs.ftruncateSync(lock.fd, 0);
  fs.writeSync(lock.fd, `${JSON.stringify(lock.metadata)}\n`, 0, 'utf8');
  fs.fsyncSync(lock.fd);
}

function assertOwnedLock(repoPath) {
  const token = process.env.COGNIG_VERIFY_LOCK_TOKEN;
  const lockPath = lockPathFor(repoPath);
  const metadata = readJson(lockPath);
  const actual = metadata ? captureProcessIdentity(metadata.pid) : null;
  if (!token || !metadata || metadata.token !== token ||
      !matchesProcessIdentity(actual, metadata.runnerIdentity)) {
    console.error('[verify-runner] VERIFY_BODY_WITHOUT_LOCK：verify:body 只能由 npm run verify 启动。');
    return 72;
  }
  return 0;
}

function spawnVerifyBody(repoPath, env, token) {
  return spawn(process.execPath, [
    path.join(__dirname, 'verify-body-launcher.js'),
    '--owner-token',
    token,
  ], {
    cwd: repoPath,
    env,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
}

function run(repoPath = process.cwd()) {
  const repo = path.resolve(repoPath);
  const token = crypto.randomBytes(24).toString('hex');
  const hash = repoHash(repo);
  const runnerIdentity = captureProcessIdentity(process.pid);
  if (!runnerIdentity) {
    console.error('[verify-runner] VERIFY_PROCESS_IDENTITY_UNAVAILABLE：无法获取 runner 创建时间/命令行。');
    return Promise.resolve(EXIT_CLEANUP_FAILED);
  }
  runnerIdentity.commandFragment = path.basename(__filename);
  const runTemp = fs.mkdtempSync(path.join(os.tmpdir(), `cognig-verify-${hash.slice(0, 12)}-`));
  fs.writeFileSync(path.join(runTemp, OWNER_MARKER), `${JSON.stringify({
    schema: 1,
    token,
    repoHash: hash,
    createdByPid: process.pid,
  })}\n`, { encoding: 'utf8', mode: 0o600 });
  let lock;
  try {
    lock = acquireLock(repo, runTemp, token, runnerIdentity);
  } catch (error) {
    removeRunTemp(runTemp, token, hash);
    console.error(`[verify-runner] ${error && error.message ? error.message : String(error)}`);
    return Promise.resolve(error && error.exitCode ? error.exitCode : 1);
  }

  let initialGitStatus;
  try {
    initialGitStatus = gitStatusSnapshot(repo);
  } catch (error) {
    try { fs.closeSync(lock.fd); } catch {}
    removeOwnedLock(lock.lockPath, token);
    removeRunTemp(runTemp, token, hash);
    console.error(`[verify-runner] ${error.message}`);
    return Promise.resolve(EXIT_GIT_STATUS_FAILED);
  }

  const env = {
    ...process.env,
    COGNIG_VERIFY_LOCK_TOKEN: token,
    COGNIG_VERIFY_TEMP_DIR: runTemp,
  };
  const child = spawnVerifyBody(repo, env, token);
  const registryPath = path.join(runTemp, 'process-registry.json');
  let childIdentity = null;
  let watchdog = null;
  let finished = false;

  function closeLockFd() {
    try {
      fs.closeSync(lock.fd);
    } catch {
      // Closing an already-closed descriptor is harmless during signal races.
    }
  }

  function cleanup(killChild) {
    if (finished) return true;
    finished = true;
    let ok = true;
    if (killChild && child.pid) {
      const registry = readJson(registryPath);
      if (registry && registry.schema === 1 && registry.token === token &&
          registry.repoHash === hash && registry.rootIdentity &&
          childIdentity && registry.rootIdentity.pid === childIdentity.pid &&
          registry.rootIdentity.creationKey === childIdentity.creationKey &&
          registry.rootIdentity.ownerToken === token &&
          Array.isArray(registry.processes)) {
        ok = terminateRegisteredProcesses(registry.processes) && ok;
      }
      if (childIdentity && isPidAlive(childIdentity.pid)) {
        ok = terminateOwnedProcessTree(childIdentity) && ok;
      } else if (!childIdentity) {
        ok = false;
      }
      if (!ok) {
        closeLockFd();
        return false;
      }
    }
    ok = removeRunTemp(runTemp, token, hash) && ok;
    closeLockFd();
    ok = removeOwnedLock(lock.lockPath, token) && ok;
    if (watchdog && isPidAlive(watchdog.pid)) {
      // The watchdog observes lock removal and exits by itself; never kill by image name.
      watchdog.unref();
    }
    return ok;
  }

  function onSignal(signal) {
    const signalCode = signal === 'SIGINT' ? 130 : 143;
    const ok = cleanup(true);
    process.exit(ok ? signalCode : EXIT_CLEANUP_FAILED);
  }

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  if (process.platform !== 'win32') process.once('SIGHUP', onSignal);

  return new Promise((resolve) => {
    child.once('error', (error) => {
      console.error(`[verify-runner] VERIFY_BODY_START_FAILED：${error.message}`);
      const ok = cleanup(false);
      resolve(ok ? 1 : EXIT_CLEANUP_FAILED);
    });

    child.once('spawn', () => {
      const captured = captureProcessIdentity(child.pid);
      if (!captured) {
        console.error('[verify-runner] VERIFY_PROCESS_IDENTITY_UNAVAILABLE：无法绑定 verify body launcher。');
        cleanup(true);
        return;
      }
      childIdentity = {
        ...captured,
        ownerToken: token,
        commandFragment: path.basename(path.join(__dirname, 'verify-body-launcher.js')),
      };
      if (!matchesProcessIdentity(captured, childIdentity)) {
        console.error('[verify-runner] VERIFY_PROCESS_OWNER_MISMATCH：launcher 命令行未携带 owner token。');
        cleanup(true);
        return;
      }
      updateLock(lock, childIdentity, null, registryPath);
      watchdog = spawn(process.execPath, [
        path.join(__dirname, 'verify-watchdog.js'),
        Buffer.from(JSON.stringify({
          parentPid: process.pid,
          childPid: child.pid,
          token,
          repoHash: hash,
          lockPath: lock.lockPath,
          tempDir: runTemp,
          registryPath,
          parentIdentity: runnerIdentity,
          childIdentity,
        }), 'utf8').toString('base64'),
      ], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      });
      watchdog.unref();
      child.send({ type: 'start-body', ownerToken: token });
      console.log(`[verify-runner] 已获取仓库锁；隔离目录：${runTemp}`);
    });

    child.on('message', (message) => {
      if (message && message.type === 'body-root' && Number.isInteger(message.pid) && !finished) {
        updateLock(lock, childIdentity, message.pid);
      }
    });

    child.once('exit', (code, signal) => {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      if (process.platform !== 'win32') process.removeListener('SIGHUP', onSignal);

      let exitCode = Number.isInteger(code) ? code : 1;
      try {
        const finalGitStatus = gitStatusSnapshot(repo);
        if (!initialGitStatus.equals(finalGitStatus)) {
          console.error('[verify-runner] VERIFY_SOURCE_POLLUTION：verify 前后 git 状态不一致；仅报告，不自动清理。');
          console.error(`[verify-runner] before:\n${formatGitStatus(initialGitStatus) || '(clean)'}`);
          console.error(`[verify-runner] after:\n${formatGitStatus(finalGitStatus) || '(clean)'}`);
          exitCode = EXIT_SOURCE_POLLUTION;
        }
      } catch (error) {
        console.error(`[verify-runner] ${error.message}`);
        exitCode = EXIT_GIT_STATUS_FAILED;
      }
      const ok = cleanup(false);
      if (!ok) {
        console.error('[verify-runner] VERIFY_CLEANUP_FAILED：锁、临时目录或进程树未能完整回收。');
        exitCode = EXIT_CLEANUP_FAILED;
      }
      if (signal) console.error(`[verify-runner] verify:body 被信号 ${signal} 终止。`);
      resolve(exitCode);
    });
  });
}

if (require.main === module) {
  if (process.argv.includes('--assert-lock')) {
    process.exit(assertOwnedLock(process.cwd()));
  }
  run(process.cwd())
    .then(code => process.exit(code))
    .catch(error => {
      console.error(`[verify-runner] VERIFY_RUNNER_FAILED：${error && error.stack ? error.stack : error}`);
      process.exit(1);
    });
}

module.exports = {
  EXIT_ALREADY_RUNNING,
  EXIT_SOURCE_POLLUTION,
  EXIT_CLEANUP_FAILED,
  EXIT_GIT_STATUS_FAILED,
  collectSourceArtifacts,
  gitStatusSnapshot,
  isPidAlive,
  lockPathFor,
  captureProcessIdentity,
  matchesProcessIdentity,
  terminateRegisteredProcesses,
  terminateOwnedProcessTree,
  removeRunTemp,
  run,
};
