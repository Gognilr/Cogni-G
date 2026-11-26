#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const runnerPath = path.join(root, 'scripts', 'verify-runner.js');
const {
  EXIT_ALREADY_RUNNING,
  EXIT_SOURCE_POLLUTION,
  captureProcessIdentity,
  isPidAlive,
  lockPathFor,
  terminateRegisteredProcesses,
  terminateOwnedProcessTree,
} = require(runnerPath);

function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch {
        // State may be between atomic filesystem/process transitions.
      }
      if (Date.now() >= deadline) {
        reject(new Error(message));
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

function spawnRunner(cwd, extraEnv = {}) {
  const child = spawn(process.execPath, [runnerPath], {
    cwd,
    env: { ...process.env, ...extraEnv },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString(); });
  child.stderr.on('data', chunk => { stderr += chunk.toString(); });
  child.output = () => ({ stdout, stderr });
  return child;
}

function waitForExit(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`runner ${child.pid} 未在 ${timeoutMs}ms 内退出`)), timeoutMs);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, ...child.output() });
    });
  });
}

function runRunnerSync(cwd, extraEnv = {}, timeout = 15000) {
  const result = spawnSync(process.execPath, [runnerPath], {
    cwd,
    env: { ...process.env, ...extraEnv },
    windowsHide: true,
    encoding: 'utf8',
    timeout,
  });
  return {
    code: result.status,
    signal: result.signal,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function assertSentinelPreserved(repo, sentinel, expected) {
  assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), expected, 'verify 不得删除或改写仓库内任意未跟踪 sentinel');
  const status = spawnSync('git', ['status', '--porcelain', '--', path.basename(sentinel)], {
    cwd: repo,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.strictEqual(status.status, 0, `git status 失败：${status.stderr || ''}`);
  assert(status.stdout.startsWith('?? '), `sentinel 必须仍是未跟踪文件，实际：${status.stdout}`);
}

async function main() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-p1-verify-test-'));
  const controlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-p1-verify-control-'));
  const sentinel = path.join(repo, '.p1-verify-untracked-sentinel');
  const sentinelBody = `user-owned-${Date.now()}\n`;
  const tempRecord = path.join(controlDir, 'temp-record.txt');
  const pidRecord = path.join(controlDir, 'body-pid.txt');
  const childPidRecord = path.join(controlDir, 'child-pid.txt');
  const grandchildPidRecord = path.join(controlDir, 'grandchild-pid.txt');
  const lockPath = lockPathFor(repo);
  let registeredForCleanup = [];

  try {
    fs.mkdirSync(path.join(repo, 'src', 'main'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({
      private: true,
      scripts: { build: 'node build.js', 'verify:body': 'npm run build && node body.js' },
    }, null, 2));
    fs.writeFileSync(path.join(repo, 'build.js'), [
      "const assert = require('assert');",
      "assert.strictEqual(process.env.COGNIG_VERIFY_ALREADY_BUILT, undefined);",
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(repo, 'body.js'), [
      "'use strict';",
      "const assert = require('assert');",
      "assert.strictEqual(process.env.COGNIG_VERIFY_ALREADY_BUILT, '1');",
      "const fs = require('fs');",
      "const { spawn } = require('child_process');",
      "const mode = process.env.P1_VERIFY_TEST_MODE || 'success';",
      "if (process.env.P1_VERIFY_TEMP_RECORD) fs.writeFileSync(process.env.P1_VERIFY_TEMP_RECORD, process.env.COGNIG_VERIFY_TEMP_DIR || '');",
      "if (process.env.P1_VERIFY_PID_RECORD) fs.writeFileSync(process.env.P1_VERIFY_PID_RECORD, String(process.pid));",
      "if (mode === 'fail') process.exit(7);",
      "if (mode === 'pollution') fs.writeFileSync('src/main/__sq6_mutation_test.ts', \"import 'modbus-serial';\\n\");",
      "if (mode === 'hold') {",
      "  spawn(process.execPath, ['descendant.js'], { cwd: process.cwd(), env: { ...process.env, P1_VERIFY_DESC_LEVEL: 'child' }, stdio: 'ignore' });",
      "  setInterval(() => {}, 1000);",
      "}",
      "else setTimeout(() => process.exit(0), Number(process.env.P1_VERIFY_DELAY_MS || '20'));",
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(repo, 'descendant.js'), [
      "'use strict';",
      "const fs = require('fs');",
      "const { spawn } = require('child_process');",
      "const level = process.env.P1_VERIFY_DESC_LEVEL;",
      "if (level === 'child') {",
      "  fs.writeFileSync(process.env.P1_VERIFY_CHILD_PID_RECORD, String(process.pid));",
      "  spawn(process.execPath, ['descendant.js'], { cwd: process.cwd(), env: { ...process.env, P1_VERIFY_DESC_LEVEL: 'grandchild' }, stdio: 'ignore' });",
      "} else {",
      "  fs.writeFileSync(process.env.P1_VERIFY_GRANDCHILD_PID_RECORD, String(process.pid));",
      "}",
      "setInterval(() => {}, 1000);",
      '',
    ].join('\n'));
    fs.writeFileSync(sentinel, sentinelBody);

    const gitInit = spawnSync('git', ['init', '--quiet'], { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.strictEqual(gitInit.status, 0, `git init 失败：${gitInit.stderr || ''}`);
    spawnSync('git', ['add', 'package.json', 'build.js', 'body.js', 'descendant.js'], { cwd: repo, windowsHide: true });
    assertSentinelPreserved(repo, sentinel, sentinelBody);

    const success = runRunnerSync(repo, {
      COGNIG_VERIFY_ALREADY_BUILT: '1',
      P1_VERIFY_TEST_MODE: 'success',
      P1_VERIFY_TEMP_RECORD: tempRecord,
    });
    assert.strictEqual(success.code, 0, `成功路径应 exit 0：${success.stderr}${success.stdout}`);
    const successTemp = fs.readFileSync(tempRecord, 'utf8');
    assert(path.relative(os.tmpdir(), successTemp) && !path.relative(os.tmpdir(), successTemp).startsWith('..'),
      `隔离目录必须位于系统 temp：${successTemp}`);
    assert(!fs.existsSync(successTemp), '成功结束后本次唯一隔离目录必须删除');
    assert(!fs.existsSync(lockPath), '成功结束后仓库锁必须释放');
    assertSentinelPreserved(repo, sentinel, sentinelBody);

    const first = spawnRunner(repo, {
      P1_VERIFY_TEST_MODE: 'success',
      P1_VERIFY_DELAY_MS: '12000',
    });
    await waitFor(() => {
      const metadata = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      return metadata.pid === first.pid && Number.isInteger(metadata.childPid);
    }, 8000, '首个 verify 未及时获取锁');
    const started = Date.now();
    // Windows CIM creation-time verification can be briefly serialized by Defender/WMI.
    // It remains bounded, but allow enough room to validate identity rather than falling
    // back to unsafe PID-only lock ownership.
    const second = runRunnerSync(repo, { P1_VERIFY_TEST_MODE: 'success' }, 15000);
    assert.strictEqual(second.code, EXIT_ALREADY_RUNNING, `并发第二实例应 exit ${EXIT_ALREADY_RUNNING}`);
    assert(second.stderr.includes('VERIFY_ALREADY_RUNNING'), `并发拒绝必须含稳定错误码：${second.stderr}`);
    assert(Date.now() - started < 14000, '并发第二实例必须在有界身份核验后拒绝');
    const firstExit = await waitForExit(first, 20000);
    assert.strictEqual(firstExit.code, 0, `首个 verify 应正常完成：${firstExit.stderr}${firstExit.stdout}`);
    assertSentinelPreserved(repo, sentinel, sentinelBody);

    const failure = runRunnerSync(repo, { P1_VERIFY_TEST_MODE: 'fail' });
    assert.strictEqual(failure.code, 7, `verify:body 失败码必须透传，实际 ${failure.code}`);
    assert(!fs.existsSync(lockPath), '失败结束后仓库锁必须释放');
    assertSentinelPreserved(repo, sentinel, sentinelBody);

    // PID 复用/同名外部进程：创建时间或 owner token 任一不匹配都必须拒绝终止并留证。
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    try {
      await waitFor(() => !!captureProcessIdentity(unrelated.pid), 5000, '同名外部 Node 进程未启动');
      const unrelatedIdentity = captureProcessIdentity(unrelated.pid);
      const evidence = { text: '', write(value) { this.text += String(value); } };
      assert.strictEqual(terminateOwnedProcessTree({
        ...unrelatedIdentity,
        creationKey: `${unrelatedIdentity.creationKey}-pid-reused`,
        ownerToken: 'not-present-owner-token',
        commandFragment: path.basename(process.execPath),
      }, evidence), false, '创建时间不匹配必须拒绝终止');
      assert(isPidAlive(unrelated.pid), 'PID reuse 模拟不得误杀外部进程');
      assert(evidence.text.includes('VERIFY_PROCESS_IDENTITY_MISMATCH'), '拒绝终止必须留下稳定证据码');

      evidence.text = '';
      assert.strictEqual(terminateOwnedProcessTree({
        ...unrelatedIdentity,
        ownerToken: 'not-present-owner-token',
        commandFragment: path.basename(process.execPath),
      }, evidence), false, 'owner token 不匹配必须拒绝终止');
      assert(isPidAlive(unrelated.pid), '同名外部进程不得因镜像/命令片段相同而被杀');
      assert(evidence.text.includes('VERIFY_PROCESS_IDENTITY_MISMATCH'), 'owner mismatch 必须留下证据');

      evidence.text = '';
      assert.strictEqual(terminateRegisteredProcesses([{
        ...unrelatedIdentity,
        depth: 9,
        commandLine: `${unrelatedIdentity.commandLine} --forged`,
        executablePath: unrelatedIdentity.executablePath,
      }], evidence), false, '伪造/过期注册表命令行必须拒绝终止');
      assert(isPidAlive(unrelated.pid), '伪造/过期注册表不得误杀外部进程');
      assert(evidence.text.includes('VERIFY_PROCESS_IDENTITY_MISMATCH'), '伪造注册表拒绝必须留下稳定证据');
    } finally {
      try { process.kill(unrelated.pid, 'SIGKILL'); } catch {}
    }

    for (const script of ['verify-runner.js', 'verify-watchdog.js']) {
      const source = fs.readFileSync(path.join(root, 'scripts', script), 'utf8');
      assert(!source.includes('taskkill.exe'), `${script} 不得保留 PID-only taskkill fallback`);
      assert(source.includes('Identity') || source.includes('identity'), `${script} 必须校验进程身份`);
    }

    const pollution = path.join(repo, 'src', 'main', '__sq6_mutation_test.ts');
    const polluted = runRunnerSync(repo, { P1_VERIFY_TEST_MODE: 'pollution' });
    assert.strictEqual(polluted.code, EXIT_SOURCE_POLLUTION, `源码污染应 exit ${EXIT_SOURCE_POLLUTION}`);
    assert(polluted.stderr.includes('VERIFY_SOURCE_POLLUTION'), '源码污染必须给出稳定错误码');
    assert(fs.existsSync(pollution), '源码污染终检只能报告/失败，不得删除文件');
    assertSentinelPreserved(repo, sentinel, sentinelBody);
    fs.unlinkSync(pollution);

    fs.rmSync(pidRecord, { force: true });
    fs.rmSync(childPidRecord, { force: true });
    fs.rmSync(grandchildPidRecord, { force: true });
    const forced = spawnRunner(repo, {
      P1_VERIFY_TEST_MODE: 'hold',
      P1_VERIFY_PID_RECORD: pidRecord,
      P1_VERIFY_CHILD_PID_RECORD: childPidRecord,
      P1_VERIFY_GRANDCHILD_PID_RECORD: grandchildPidRecord,
    });
    await waitFor(() => {
      if (!fs.existsSync(pidRecord) || !fs.existsSync(childPidRecord) ||
          !fs.existsSync(grandchildPidRecord) || !fs.existsSync(lockPath)) return false;
      const metadata = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (!metadata.processRegistryPath || !fs.existsSync(metadata.processRegistryPath)) return false;
      const registry = JSON.parse(fs.readFileSync(metadata.processRegistryPath, 'utf8'));
      const expectedPids = [
        Number(fs.readFileSync(pidRecord, 'utf8')),
        Number(fs.readFileSync(childPidRecord, 'utf8')),
        Number(fs.readFileSync(grandchildPidRecord, 'utf8')),
      ];
      return Number.isInteger(metadata.bodyRootPid) && metadata.childIdentity &&
        typeof metadata.childIdentity.creationKey === 'string' &&
        metadata.childIdentity.ownerToken === metadata.token &&
        registry.token === metadata.token &&
        expectedPids.every(pid => registry.processes.some(item => item.pid === pid));
    }, 12000, '强杀场景 body/子孙或受控原子注册表未就绪');
    const bodyPid = Number(fs.readFileSync(pidRecord, 'utf8'));
    const childPid = Number(fs.readFileSync(childPidRecord, 'utf8'));
    const grandchildPid = Number(fs.readFileSync(grandchildPidRecord, 'utf8'));
    const forcedMetadata = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    registeredForCleanup = JSON.parse(
      fs.readFileSync(forcedMetadata.processRegistryPath, 'utf8'),
    ).processes;
    assert(isPidAlive(bodyPid), '强杀前 verify body 必须存活');
    assert(isPidAlive(childPid), '强杀前 verify body 子进程必须存活');
    assert(isPidAlive(grandchildPid), '强杀前 verify body 孙进程必须存活');

    if (process.platform === 'win32') {
      const killed = spawnSync('taskkill.exe', ['/PID', String(forced.pid), '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10000,
      });
      assert([0, 128].includes(killed.status), `精确强杀 runner 失败，status=${killed.status}`);
    } else {
      process.kill(forced.pid, 'SIGKILL');
    }

    await waitFor(
      () => !isPidAlive(bodyPid) && !isPidAlive(childPid) && !isPidAlive(grandchildPid) &&
        !fs.existsSync(lockPath) && !fs.existsSync(forcedMetadata.tempDir),
      30000,
      `runner 被强杀后 30 秒内未回收 body/子孙、锁或隔离目录；bodyPid=${bodyPid} childPid=${childPid} grandchildPid=${grandchildPid} metadata=${JSON.stringify(forcedMetadata)}`,
    );
    assertSentinelPreserved(repo, sentinel, sentinelBody);

    console.log('P1-02 verify runner：并发拒绝、唯一 temp、故障透传、源码只报不删、强杀回收与未跟踪文件保留全部通过');
  } finally {
    // On assertion failure, clean only identities captured from this test's
    // token-bound registry. PID reuse or command-line drift is still fail-closed.
    if (registeredForCleanup.length > 0) {
      terminateRegisteredProcesses(registeredForCleanup);
    }
    let cleanupLock = null;
    try {
      cleanupLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (cleanupLock && cleanupLock.pid && isPidAlive(cleanupLock.pid)) {
        if (process.platform === 'win32') {
          // This deliberate test-only force-kill triggers the watchdog path.
          spawnSync('taskkill.exe', ['/PID', String(cleanupLock.pid), '/F'], { windowsHide: true, stdio: 'ignore' });
        } else {
          process.kill(cleanupLock.pid, 'SIGKILL');
        }
      }
    } catch {
      // No active test runner remains.
    }
    if (cleanupLock && cleanupLock.tempDir) {
      try {
        await waitFor(
          () => !fs.existsSync(lockPath) && !fs.existsSync(cleanupLock.tempDir),
          15000,
          '测试 finally 等待 watchdog 回收超时',
        );
      } catch {
        // The exact registry cleanup above has already run. Directory cleanup
        // below retries without touching repository files outside this sandbox.
      }
    }
    try {
      fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.error(`[p1-verify-runner] 测试沙箱延迟清理：${error.message}`);
    }
    try {
      fs.rmSync(controlDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Control files are system-temp-only and never overlap the repository.
    }
  }
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
