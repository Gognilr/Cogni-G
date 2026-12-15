#!/usr/bin/env node
'use strict';

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function fail(message) {
  process.stderr.write(`[ci-evidence] ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const separator = argv.indexOf('--');
  if (separator < 0 || separator === argv.length - 1) fail('必须用 -- 分隔待执行命令');
  const options = argv.slice(0, separator);
  const command = argv.slice(separator + 1);
  let layer = '';
  let output = '';
  for (let index = 0; index < options.length; index += 2) {
    const key = options[index];
    const value = options[index + 1];
    if (!value || !['--layer', '--output'].includes(key)) fail(`非法参数：${key || ''}`);
    if (key === '--layer') layer = value;
    if (key === '--output') output = value;
  }
  if (!/^[a-z][a-z0-9_-]{1,31}$/i.test(layer)) fail('layer 格式非法');
  if (!output) fail('缺少 --output');
  return { layer, output: path.resolve(output), executable: command[0], args: command.slice(1) };
}

function gitValue(args) {
  try {
    return childProcess.execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
  } catch (_) {
    return null;
  }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assertOutputTarget(output) {
  const parent = path.dirname(output);
  fs.mkdirSync(parent, { recursive: true });
  const parentStat = fs.lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) fail('证据目录必须是普通目录');
  if (fs.existsSync(output)) fail(`证据文件已存在，拒绝覆盖：${output}`);
  const log = output.replace(/\.json$/i, '.log');
  if (log === output || fs.existsSync(log)) fail(`日志文件已存在或输出扩展名非法：${log}`);
  return log;
}

async function run(options) {
  const logPath = assertOutputTarget(options.output);
  const startedAt = new Date();
  const startedNs = process.hrtime.bigint();
  const logStream = fs.createWriteStream(logPath, { flags: 'wx' });
  const windowsNpm = process.platform === 'win32' && options.executable.toLowerCase() === 'npm.cmd';
  const executable = windowsNpm ? process.execPath : options.executable;
  const args = windowsNpm
    ? [path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), ...options.args]
    : options.args;
  const child = childProcess.spawn(executable, args, {
    cwd: process.cwd(),
    env: process.env,
    shell: false,
    windowsHide: true,
    stdio: ['inherit', 'pipe', 'pipe']
  });
  child.stdout?.on('data', chunk => { process.stdout.write(chunk); logStream.write(chunk); });
  child.stderr?.on('data', chunk => { process.stderr.write(chunk); logStream.write(chunk); });
  const result = await new Promise(resolve => {
    child.on('error', error => resolve({ code: 1, signal: null, error: error.message }));
    child.on('close', (code, signal) => resolve({ code: Number.isInteger(code) ? code : 1, signal: signal || null, error: null }));
  });
  await new Promise(resolve => logStream.end(resolve));
  const finishedAt = new Date();
  const evidence = {
    schema: 'cognig-ci-evidence-v1',
    layer: options.layer,
    git_commit: gitValue(['rev-parse', 'HEAD']),
    git_tree: gitValue(['rev-parse', 'HEAD^{tree}']),
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: Number((process.hrtime.bigint() - startedNs) / 1000000n),
    command: { executable: options.executable, args: options.args },
    result: { exit_code: result.code, signal: result.signal, spawn_error: result.error },
    log: {
      path: path.basename(logPath),
      size: fs.statSync(logPath).size,
      sha256: sha256File(logPath)
    },
    runner: {
      os: process.platform,
      arch: process.arch,
      node: process.version,
      github_run_id: process.env.GITHUB_RUN_ID || null,
      github_run_attempt: process.env.GITHUB_RUN_ATTEMPT || null
    }
  };
  fs.writeFileSync(options.output, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  return result.code;
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2));
  run(options)
    .then(code => process.exit(code))
    .catch(error => {
      process.stderr.write(`[ci-evidence] ${error && error.stack ? error.stack : error}\n`);
      process.exit(1);
    });
}

module.exports = { parseArgs, run, sha256File };
