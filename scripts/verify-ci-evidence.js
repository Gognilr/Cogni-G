#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function valueAfter(argv, flag) {
  const index = argv.indexOf(flag);
  if (index < 0 || !argv[index + 1]) throw new Error(`缺少 ${flag}`);
  return argv[index + 1];
}

function verify(argv) {
  const evidencePath = path.resolve(valueAfter(argv, '--evidence'));
  const expectedLayer = valueAfter(argv, '--layer');
  const expectedCommit = valueAfter(argv, '--commit');
  const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
  if (evidence.schema !== 'cognig-ci-evidence-v1') throw new Error('CI 证据 schema 不受支持');
  if (evidence.layer !== expectedLayer) throw new Error(`CI 证据层级不匹配：${evidence.layer}`);
  if (evidence.git_commit !== expectedCommit) throw new Error(`CI 证据 commit 不匹配：${evidence.git_commit}`);
  if (evidence.result?.exit_code !== 0 || evidence.result?.signal || evidence.result?.spawn_error) {
    throw new Error('CI 前置门未成功，禁止进入发布层');
  }
  if (!Number.isInteger(evidence.duration_ms) || evidence.duration_ms < 0) throw new Error('CI 证据缺少合法耗时');
  const logPath = path.resolve(path.dirname(evidencePath), evidence.log?.path || '');
  if (path.dirname(logPath) !== path.dirname(evidencePath)) throw new Error('CI 日志路径越界');
  if (!fs.statSync(logPath).isFile()) throw new Error('CI 日志不存在');
  if (sha256File(logPath) !== evidence.log.sha256) throw new Error('CI 日志哈希不匹配');
  process.stdout.write(`[ci-evidence] verified ${expectedLayer} for ${expectedCommit}\n`);
}

if (require.main === module) {
  try {
    verify(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[ci-evidence] No-Go: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { verify };
