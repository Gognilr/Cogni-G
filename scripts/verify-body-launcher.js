#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function ownerTokenFromArgs() {
  const index = process.argv.indexOf('--owner-token');
  return index >= 0 ? String(process.argv[index + 1] || '') : '';
}

function splitTopLevelSteps(commandLine) {
  return String(commandLine || '')
    .split(/\s*&&\s*/)
    .map(step => step.trim())
    .filter(Boolean);
}

function spawnStep(step, env) {
  if (process.platform === 'win32') {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `call ${step}`], {
      cwd: process.cwd(),
      env,
      stdio: 'inherit',
      windowsHide: true,
    });
  }
  return spawn(process.env.SHELL || '/bin/sh', ['-c', step], {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
  });
}

const ownerToken = ownerTokenFromArgs();
let started = false;

function launchBodyOnce() {
  if (started) return;
  started = true;
  if (!/^[a-f0-9]{48}$/.test(ownerToken)) {
    console.error('[verify-body-launcher] VERIFY_PROCESS_OWNER_MISSING：缺少受控 owner token。');
    process.exit(1);
  }
  let steps;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
    const body = pkg.scripts && pkg.scripts['verify:body'];
    if (typeof body !== 'string' || body.trim() === '') {
      throw new Error('package.json 缺少 verify:body 脚本。');
    }
    steps = splitTopLevelSteps(body);
    if (steps.length === 0) throw new Error('verify:body 不含可执行步骤。');
  } catch (error) {
    console.error(`[verify-body-launcher] ${error.message}`);
    process.exit(1);
    return;
  }

  const runEnv = {
    ...process.env,
    COGNIG_VERIFY_PROCESS_OWNER: ownerToken,
  };
  delete runEnv.COGNIG_VERIFY_ALREADY_BUILT;

  const runIndex = index => {
    if (index >= steps.length) {
      process.exit(0);
      return;
    }
    const step = steps[index];
    const child = spawnStep(step, runEnv);
    child.once('spawn', () => {
      process.send({ type: 'body-root', pid: child.pid });
    });
    child.once('error', error => {
      console.error(`[verify-body-launcher] ${error.message}`);
      process.exit(1);
    });
    child.once('exit', (code, signal) => {
      if (signal) {
        console.error(`[verify-body-launcher] verify:body 步骤被信号 ${signal} 终止：${step}`);
        process.exit(1);
        return;
      }
      // Index is 1-based in this tree's verify:body. Don't log commands or owner tokens.
      if (Number.isInteger(code)) fs.writeSync(1, '[verify-step-exit] ' + (index + 1) + ' ' + code + '\n');
      if (code !== 0) {
        process.exit(Number.isInteger(code) ? code : 1);
        return;
      }
      if (step === 'npm run build') runEnv.COGNIG_VERIFY_ALREADY_BUILT = '1';
      runIndex(index + 1);
    });
  };

  runIndex(0);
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
