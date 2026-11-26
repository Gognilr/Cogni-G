#!/usr/bin/env node
'use strict';

/**
 * 构建幂等守卫：
 * - 在 `npm run verify` 编排链内（`COGNIG_VERIFY_ALREADY_BUILT === '1'` 且构建产物已就绪），
 *   跳过子测试脚本里重复串行执行的 `npm run build`，避免单轮门禁重复编译 6+ 次；
 * - 单独运行任意子测试脚本时，照常执行完整 `npm run build`。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const rendererOnly = process.argv[2] === 'renderer';
const mainDist = path.join(ROOT, 'dist', 'main', 'index.js');
const rendererDist = path.join(ROOT, 'src', 'renderer', 'assets', 'v6-renderer.js');

if (
  process.env.COGNIG_VERIFY_ALREADY_BUILT === '1'
  && process.env.COGNIG_VERIFY_PROCESS_OWNER
  && process.env.COGNIG_VERIFY_PROCESS_OWNER === process.env.COGNIG_VERIFY_LOCK_TOKEN
  && (rendererOnly || fs.existsSync(mainDist))
  && fs.existsSync(rendererDist)
) {
  process.exit(0);
}

const npmCli = process.platform === 'win32'
  ? process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  : null;
const npmArgs = ['run', rendererOnly ? 'renderer:build' : 'build'];

const result = spawnSync(npmCli ? process.execPath : 'npm', npmCli ? [npmCli, ...npmArgs] : npmArgs, {
  cwd: ROOT,
  stdio: 'inherit',
  windowsHide: true,
});

if (result.error) {
  console.error(`[ensure-built] ${result.error.message}`);
  process.exit(1);
}
process.exit(Number.isInteger(result.status) ? result.status : 1);
