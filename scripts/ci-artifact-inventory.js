#!/usr/bin/env node
'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function collect(target, base, rows) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) throw new Error(`artifact 路径不得包含符号链接：${target}`);
  if (stat.isFile()) {
    rows.push({ path: path.relative(base, target).split(path.sep).join('/'), size: stat.size, sha256: sha256File(target) });
    return;
  }
  if (!stat.isDirectory()) throw new Error(`artifact 只能是普通文件或目录：${target}`);
  for (const name of fs.readdirSync(target).sort((a, b) => a.localeCompare(b, 'en'))) collect(path.join(target, name), base, rows);
}

function main(argv) {
  const separator = argv.indexOf('--');
  if (separator !== 2 || argv[0] !== '--output' || !argv[1] || separator === argv.length - 1) {
    throw new Error('用法：ci-artifact-inventory.js --output <json> -- <path...>');
  }
  const output = path.resolve(argv[1]);
  if (fs.existsSync(output)) throw new Error('inventory 输出已存在，拒绝覆盖');
  const targets = argv.slice(separator + 1).map(item => path.resolve(item));
  const base = process.cwd();
  const files = [];
  for (const target of targets) collect(target, base, files);
  files.sort((left, right) => left.path.localeCompare(right.path, 'en'));
  if (files.length === 0) throw new Error('artifact inventory 不能为空');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const commit = childProcess.execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
  fs.writeFileSync(output, `${JSON.stringify({ schema: 'cognig-artifact-inventory-v1', git_commit: commit, files }, null, 2)}\n`, { flag: 'wx' });
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`[ci-artifact-inventory] ${error.message}\n`); process.exit(1); }
}

module.exports = { collect, main };
