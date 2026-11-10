'use strict';
// 固定打包器，只编译CLI及静态依赖；不把外置 .keys 纳入构建输入。
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const root = path.resolve(__dirname, '..');
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
if (!fs.existsSync(npmCli)) throw new Error('找不到npm-cli.js，请通过 npm run build:license-tool 执行');
const outputIndex = process.argv.indexOf('--output');
const output = outputIndex < 0 ? path.join(__dirname, 'license-tool.exe') : path.resolve(process.argv[outputIndex + 1]);
const result = cp.spawnSync(process.execPath, [npmCli, 'exec', '--yes', '--package=pkg@5.8.1', '--', 'pkg',
  path.join(__dirname, 'license-tool.js'), '--targets', 'node18-win-x64', '--output', output],
{ cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
