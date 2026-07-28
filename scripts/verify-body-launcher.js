#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function ownerTokenFromArgs() {
  const index = process.argv.indexOf('--owner-token');
  return index >= 0 ? String(process.argv[index + 1] || '') : '';
}

function startBody(ownerToken) {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const body = pkg.scripts && pkg.scripts['verify:body'];
  if (typeof body !== 'string' || body.trim() === '') {
    throw new Error('package.json 缺少 verify:body 脚本。');
  }
  if (!/^[a-f0-9]{48}$/.test(ownerToken)) {
    throw new Error('VERIFY_PROCESS_OWNER_MISSING：缺少受控 owner token。');
  }
  if (process.platform === 'win32') {
    // `call` forces cmd.exe to remain the parent until the complete compound
    // verify command returns; without it cmd can hand off `node body.js` and exit,
    // leaving an orphan outside the verified launcher tree.
    const ownedBody = `set "COGNIG_VERIFY_PROCESS_OWNER=${ownerToken}"&&call ${body}`;
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', ownedBody], {
      cwd: process.cwd(),
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    });
  }
  const ownedBody = `COGNIG_VERIFY_PROCESS_OWNER=${ownerToken} ${body}`;
  return spawn(process.env.SHELL || '/bin/sh', ['-c', ownedBody], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
}

const ownerToken = ownerTokenFromArgs();
let child = null;
let started = false;

function launchBodyOnce() {
  if (started) return;
  started = true;
  try {
    child = startBody(ownerToken);
  } catch (error) {
    console.error(`[verify-body-launcher] ${error.message}`);
    process.exit(1);
  }
  child.once('spawn', () => {
    // cmd/sh 可能在启动 npm/node 后立即退出，因此这里只回报 PID 作为诊断信息。
    // 真正的回收根是仍存活的 verify-body-launcher：其命令行含 owner token，
    // watchdog 从该已验证根快照整个后代树。
    if (typeof process.send === 'function') process.send({ type: 'body-root', pid: child.pid });
  });
  child.once('error', error => {
    console.error(`[verify-body-launcher] ${error.message}`);
    process.exit(1);
  });
  child.once('exit', (code, signal) => {
    if (signal) {
      console.error(`[verify-body-launcher] verify:body 被信号 ${signal} 终止。`);
      process.exit(1);
    }
    process.exit(Number.isInteger(code) ? code : 1);
  });
}

if (typeof process.send !== 'function') {
  console.error('[verify-body-launcher] VERIFY_PROCESS_OWNER_MISSING：必须由 verify-runner IPC 启动。');
  process.exit(1);
}
process.once('message', message => {
  if (!message || message.type !== 'start-body' || message.ownerToken !== ownerToken) {
    console.error('[verify-body-launcher] VERIFY_PROCESS_OWNER_MISMATCH：启动握手 token 不匹配。');
    process.exit(1);
  }
  launchBodyOnce();
});
process.send({ type: 'launcher-ready' });
