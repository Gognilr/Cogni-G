#!/usr/bin/env node
'use strict';

/**
 * Build a deterministic source package from the Git index, never from the
 * working tree.  The archive intentionally uses ZIP "store" entries: this
 * avoids compressor-version drift and keeps the package independently
 * reproducible on supported Windows build hosts.
 */
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ZIP_EPOCH = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
const DOS_TIME = 0;
const DOS_DATE = 33; // 1980-01-01

function fail(message) {
  const error = new Error(message);
  error.code = 'SOURCE_PACKAGE_ERROR';
  throw error;
}

function runGit(args, options = {}) {
  try {
    return childProcess.execFileSync('git', args, {
      cwd: options.cwd,
      encoding: options.encoding === 'buffer' ? undefined : 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    const detail = error.stderr ? String(error.stderr).trim() : error.message;
    fail(`Git 命令失败（git ${args.join(' ')}）：${detail}`);
  }
}

function repositoryRoot() {
  return String(runGit(['rev-parse', '--show-toplevel'])).trim();
}

function parseArgs(argv) {
  let output;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--output') {
      output = argv[index + 1];
      if (!output) fail('--output 必须指定目录。');
      index += 1;
    } else if (argv[index] === '--help' || argv[index] === '-h') {
      process.stdout.write('用法：node scripts/create-source-package.js [--output <仓库外目录>]\n');
      process.exit(0);
    } else {
      fail(`未知参数：${argv[index]}`);
    }
  }
  return { output };
}

function isWithin(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/**
 * Resolve a path through every existing ancestor.  On Windows this converts a
 * mapped drive (for example Y:) and its UNC spelling to the same filesystem
 * identity before a containment decision is made.  It also prevents an
 * existing junction in an output path from smuggling artifacts back into the
 * repository.
 */
function canonicalPathIdentity(inputPath) {
  const unresolved = [];
  let cursor = path.resolve(inputPath);
  while (true) {
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native(cursor) : fs.realpathSync(cursor);
      const joined = path.join(real, ...unresolved.reverse());
      return process.platform === 'win32' ? joined.toLowerCase() : joined;
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) throw error;
      unresolved.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function resolveOutput(root, requested) {
  if (!requested) return fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-g-source-package-'));
  const output = path.resolve(requested);
  const canonicalRoot = canonicalPathIdentity(root);
  if (isWithin(canonicalPathIdentity(output), canonicalRoot)) {
    fail('源码包输出目录必须位于仓库外，避免将构建工件混入工作树。');
  }
  fs.mkdirSync(output, { recursive: true });
  if (isWithin(canonicalPathIdentity(output), canonicalRoot)) {
    fail('源码包输出目录解析后位于仓库内，已拒绝写入构建工件。');
  }
  return output;
}

function readTree(root, treeId) {
  const raw = runGit(['ls-tree', '-r', '-z', treeId], { cwd: root });
  const records = String(raw).split('\0').filter(Boolean);
  const entries = [];
  const seen = new Set();
  for (const record of records) {
    const separator = record.indexOf('\t');
    if (separator < 0) fail(`无法解析 Git tree 记录：${record}`);
    const [mode, objectType, objectId] = record.slice(0, separator).split(' ');
    const filePath = record.slice(separator + 1);
    if (objectType !== 'blob') fail(`不支持的 Git tree 对象类型 ${objectType}：${filePath}`);
    if (!/^[0-9a-f]{40,64}$/i.test(objectId)) fail(`Git 索引对象 ID 非法：${filePath}`);
    if (!/^(100644|100755)$/.test(mode)) fail(`不支持的 Git 索引文件类型 ${mode}：${filePath}`);
    if (!filePath || filePath.includes('\\') || filePath.startsWith('/') || filePath.split('/').includes('..')) {
      fail(`Git 索引路径不安全：${filePath}`);
    }
    if (seen.has(filePath)) fail(`Git 索引路径重复：${filePath}`);
    seen.add(filePath);
    entries.push({ path: filePath, mode, object_id: objectId.toLowerCase() });
  }
  return entries.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
}

const FORBIDDEN_BINARY_EXTENSIONS = new Set(['.asar', '.exe', '.msi', '.msix', '.pkg', '.pyz', '.zip']);
const FORBIDDEN_BUILD_DIRECTORIES = new Set(['build', 'dist', 'dist-build', 'node_modules', 'out', 'release']);
// electron-builder 约定的 NSIS 安装/卸载宏脚本属于受版本控制的纯文本源码资产，非构建输出目录产物。
const ALLOWED_BUILD_SOURCE_FILES = new Set(['build/installer.nsh']);

function forbiddenSourceReason(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  if (ALLOWED_BUILD_SOURCE_FILES.has(normalized)) return null;
  const segments = normalized.split('/');
  const buildDirectory = segments.slice(0, -1).find(segment => FORBIDDEN_BUILD_DIRECTORIES.has(segment.toLowerCase()));
  if (buildDirectory) return `构建或依赖目录 ${buildDirectory}`;
  const extension = path.posix.extname(normalized).toLowerCase();
  if (FORBIDDEN_BINARY_EXTENSIONS.has(extension)) return `二进制构建产物 ${extension}`;
  if (/(?:^|\/)[^/]*source\.zip$/i.test(normalized)) return '历史源码 ZIP';
  return null;
}

function assertSourceEntriesAllowed(entries) {
  const forbidden = entries
    .map(entry => ({ path: entry.path, reason: forbiddenSourceReason(entry.path) }))
    .filter(entry => entry.reason);
  if (forbidden.length > 0) {
    const sample = forbidden.slice(0, 12).map(entry => `${entry.path}（${entry.reason}）`).join('、');
    const suffix = forbidden.length > 12 ? `，另有 ${forbidden.length - 12} 项` : '';
    fail(`Git 源码树含禁止交付的构建/依赖产物：${sample}${suffix}`);
  }
}

function readIndexBlobs(root, entries) {
  const result = childProcess.spawnSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: Buffer.from(`${entries.map((entry) => entry.object_id).join('\n')}\n`, 'utf8'),
    encoding: 'buffer',
    maxBuffer: 1024 * 1024 * 1024
  });
  if (result.error || result.status !== 0) {
    const detail = result.stderr ? String(result.stderr).trim() : (result.error && result.error.message) || '未知错误';
    fail(`Git 批量读取索引 blob 失败：${detail}`);
  }
  const output = result.stdout;
  let offset = 0;
  return entries.map((entry) => {
    const lineEnd = output.indexOf(0x0a, offset);
    if (lineEnd < 0) fail(`Git 批量输出缺少对象头：${entry.path}`);
    const header = output.subarray(offset, lineEnd).toString('utf8').split(' ');
    const [objectId, objectType, byteLength] = header;
    const size = Number.parseInt(byteLength, 10);
    if (objectId !== entry.object_id || objectType !== 'blob' || !Number.isSafeInteger(size) || size < 0) {
      fail(`Git 批量输出对象头非法：${entry.path}`);
    }
    const contentStart = lineEnd + 1;
    const contentEnd = contentStart + size;
    if (contentEnd >= output.length || output[contentEnd] !== 0x0a) fail(`Git 批量输出对象内容不完整：${entry.path}`);
    offset = contentEnd + 1;
    const content = output.subarray(contentStart, contentEnd);
    return { ...entry, content, sha256: sha256(content), size: content.length };
  });
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

let crcTable;
function crc32(content) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, index) => {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
      return value >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of content) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(value) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value, 0);
  return buffer;
}

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

function zipEntry(name, content, offset) {
  const nameBytes = Buffer.from(name, 'utf8');
  const checksum = crc32(content);
  const local = Buffer.concat([
    u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(DOS_TIME), u16(DOS_DATE),
    u32(checksum), u32(content.length), u32(content.length), u16(nameBytes.length), u16(0), nameBytes, content
  ]);
  const central = Buffer.concat([
    u32(0x02014b50), u16(0x031e), u16(20), u16(0x0800), u16(0), u16(DOS_TIME), u16(DOS_DATE),
    u32(checksum), u32(content.length), u32(content.length), u16(nameBytes.length), u16(0), u16(0),
    u16(0), u16(0), u32(0), u32(offset), nameBytes
  ]);
  return { local, central };
}

function writeDeterministicZip(destination, files) {
  let offset = 0;
  const locals = [];
  const centrals = [];
  for (const file of files) {
    if (file.content.length > 0xffffffff) fail(`文件超过 ZIP32 上限：${file.path}`);
    const entry = zipEntry(file.path, file.content, offset);
    locals.push(entry.local);
    centrals.push(entry.central);
    offset += entry.local.length;
  }
  const central = Buffer.concat(centrals);
  if (files.length > 0xffff || offset > 0xffffffff || central.length > 0xffffffff) {
    fail('源码包超过 ZIP32 上限；请在发布流水线中启用已审计的 ZIP64 实现。');
  }
  const ending = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(central.length), u32(offset), u16(0)
  ]);
  fs.writeFileSync(destination, Buffer.concat([...locals, central, ending]));
}

function createSourcePackage(options = {}) {
  const root = options.root ? path.resolve(options.root) : repositoryRoot();
  const output = resolveOutput(root, options.output);
  // 首先冻结 index tree；之后所有路径和 blob 都只从这个不可变 tree 读取，
  // 因而并发 git add 无法令 manifest 的 source_tree 与 ZIP 内容漂移。
  const headCommit = String(runGit(['rev-parse', 'HEAD'], { cwd: root })).trim();
  const headTree = String(runGit(['rev-parse', 'HEAD^{tree}'], { cwd: root })).trim();
  const sourceTree = String(runGit(['write-tree'], { cwd: root })).trim();
  const entries = readTree(root, sourceTree);
  if (entries.length === 0) fail('Git 索引为空，拒绝生成空源码包。');
  assertSourceEntriesAllowed(entries);
  if (sourceTree !== headTree) {
    fail(`Git 索引 tree（${sourceTree}）与 HEAD tree（${headTree}）不一致；正式源码包只允许从已提交的 HEAD 生成`);
  }
  const files = readIndexBlobs(root, entries);
  const manifest = {
    schema_version: 1,
    archive_format: 'zip-store-utf8',
    source_ref: 'HEAD',
    source_tree: sourceTree,
    head_tree: headTree,
    head_commit: headCommit,
    generated_at: ZIP_EPOCH.toISOString(),
    files: files.map(({ content, ...file }) => file)
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const archivePath = path.join(output, 'cogni-g-source.zip');
  const manifestPath = path.join(output, 'cogni-g-source.manifest.json');
  writeDeterministicZip(archivePath, files);
  fs.writeFileSync(manifestPath, manifestText, 'utf8');
  return {
    archivePath,
    manifestPath,
    archive_sha256: sha256(fs.readFileSync(archivePath)),
    manifest_sha256: sha256(Buffer.from(manifestText, 'utf8')),
    source_tree: sourceTree,
    file_count: files.length
  };
}

if (require.main === module) {
  try {
    const result = createSourcePackage(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`[source-package] ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { assertSourceEntriesAllowed, createSourcePackage, crc32, forbiddenSourceReason };
