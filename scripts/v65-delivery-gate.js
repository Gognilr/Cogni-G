#!/usr/bin/env node
'use strict';

/**
 * V6.5 交付重门编排器。
 *
 * heavy 与 R6 都属于交付量级证据：heavy 运行时间长，R6 还必须由执行者
 * 明确提供一个不存在的外部交付路径。它们因此不塞进普通 verify:body；本
 * 编排器把 build → heavy → R6 串成一条可复跑的显式路径，并逐段透传退出码。
 */
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function runNpm(script, extraArgs = []) {
  const npmExecPath = process.env.npm_execpath;
  const executable = npmExecPath ? process.execPath : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const args = npmExecPath
    ? [npmExecPath, 'run', script]
    : ['run', script];
  if (extraArgs.length) args.push('--', ...extraArgs);
  console.log(`[v65-delivery] 开始 ${script}`);
  const result = spawnSync(executable, args, {
    cwd: root,
    env: { ...process.env },
    stdio: 'inherit',
    windowsHide: false,
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${script} 被信号 ${result.signal} 终止`);
  if (result.status !== 0) {
    const code = Number.isInteger(result.status) ? result.status : 1;
    throw new Error(`${script} exit ${code}`);
  }
}

function main() {
  const dbPath = requiredPath('--db-path');
  const backupDir = arg('--backup-dir') ? path.resolve(arg('--backup-dir')) : path.join(path.dirname(dbPath), 'backups');
  if (path.basename(dbPath).toLowerCase() !== 'chemical-decision.db') {
    throw new Error(`--db-path 必须指向 chemical-decision.db：${dbPath}`);
  }
  console.log(JSON.stringify({
    gate: 'V65-DELIVERY-CHAIN',
    route: ['build', 'test:v65-heavy', 'test:v65-r6-field-artifact'],
    db_path: dbPath,
    backup_dir: backupDir,
    note: 'R6 会拒绝覆盖已存在的交付路径；请提供全新的外部目录。',
  }));
  runNpm('build');
  runNpm('test:v65-heavy');
  runNpm('test:v65-r6-field-artifact', ['--db-path', dbPath, '--backup-dir', backupDir]);
  console.log(JSON.stringify({ gate: 'V65-DELIVERY-CHAIN', result: 'GREEN', db_path: dbPath, backup_dir: backupDir }));
}

try {
  main();
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
}
