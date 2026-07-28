'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSourcePackage, crc32 } = require('../scripts/create-source-package');

const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-g-p1-05-'));
const sentinel = path.join(root, `.p1-source-package-untracked-${crypto.randomBytes(12).toString('hex')}.sentinel`);

function hash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function git(args) {
  return childProcess.execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function treeEntries(treeId) {
  const raw = childProcess.execFileSync('git', ['ls-tree', '-r', '-z', treeId], { cwd: root });
  return new Map(raw.toString('utf8').split('\0').filter(Boolean).map(record => {
    const tab = record.indexOf('\t');
    const [mode, type, objectId] = record.slice(0, tab).split(' ');
    return [record.slice(tab + 1), { mode, type, objectId }];
  }));
}

function zipFiles(zip) {
  const files = new Map();
  let offset = 0;
  while (offset + 4 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const flags = zip.readUInt16LE(offset + 6);
    const method = zip.readUInt16LE(offset + 8);
    const expectedCrc = zip.readUInt32LE(offset + 14);
    const size = zip.readUInt32LE(offset + 22);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    assert.strictEqual(flags, 0x0800, 'ZIP 条目必须只使用 UTF-8 标志');
    assert.strictEqual(method, 0, '源码包必须使用 store 模式以保证跨环境确定性');
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const dataStart = offset + 30 + nameLength + extraLength;
    const content = zip.subarray(dataStart, dataStart + size);
    assert.strictEqual(crc32(content), expectedCrc, `ZIP CRC 错误：${name}`);
    files.set(name, content);
    offset = dataStart + size;
  }
  return files;
}

try {
  const statusBefore = git(['status', '--porcelain=v1']);
  assert(!fs.existsSync(sentinel), '专项测试生成的唯一 sentinel 不得覆盖已有文件');
  const insideOutput = path.join(root, `.p1-source-package-inside-${crypto.randomBytes(8).toString('hex')}`);
  assert.throws(
    () => createSourcePackage({ root, output: insideOutput }),
    /仓库外|仓库内/,
    '映射盘或 UNC 别名下的仓库内输出必须在写入前拒绝',
  );
  assert(!fs.existsSync(insideOutput), '拒绝仓库内输出时不得创建任何目录或工件');
  fs.writeFileSync(sentinel, 'untracked source package sentinel\n', 'utf8');
  const first = createSourcePackage({ root, output: path.join(temp, 'one') });
  const second = createSourcePackage({ root, output: path.join(temp, 'two') });
  assert.strictEqual(first.archive_sha256, second.archive_sha256, '同一 Git 索引连续两次生成的源码 ZIP SHA 必须一致');
  assert.strictEqual(first.manifest_sha256, second.manifest_sha256, '同一 Git 索引连续两次生成的 manifest SHA 必须一致');

  const manifest = JSON.parse(fs.readFileSync(first.manifestPath, 'utf8'));
  const archive = zipFiles(fs.readFileSync(first.archivePath));
  const tree = treeEntries(manifest.source_tree);
  assert.strictEqual(archive.size, manifest.files.length, 'manifest 与 ZIP 的文件数量必须一致');
  assert.strictEqual(tree.size, manifest.files.length, 'manifest 必须精确对应冻结的 index tree');
  assert(!archive.has(path.basename(sentinel)), '未跟踪文件绝不能进入源码 ZIP');
  assert(!manifest.files.some((file) => file.path === path.basename(sentinel)), '未跟踪文件绝不能进入 manifest');
  const paths = manifest.files.map((file) => file.path);
  assert.deepStrictEqual(paths, [...paths].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))), 'manifest 路径必须按字节序固定排序');
  for (const file of manifest.files) {
    const content = archive.get(file.path);
    assert(content, `ZIP 缺少 manifest 文件：${file.path}`);
    assert.strictEqual(content.length, file.size, `ZIP 长度与 manifest 不一致：${file.path}`);
    assert.strictEqual(hash(content), file.sha256, `ZIP SHA-256 与 manifest 不一致：${file.path}`);
    const treeEntry = tree.get(file.path);
    assert(treeEntry && treeEntry.type === 'blob', `manifest 文件不属于 source_tree：${file.path}`);
    assert.strictEqual(treeEntry.objectId, file.object_id, `manifest blob 与 source_tree 不一致：${file.path}`);
  }
  const packageJson = manifest.files.find((file) => file.path === 'package.json');
  assert(packageJson, 'Git 索引中的 package.json 必须在源码包内');
  const indexedPackageJson = childProcess.execFileSync('git', ['cat-file', 'blob', tree.get('package.json').objectId], { cwd: root });
  assert.strictEqual(hash(indexedPackageJson), packageJson.sha256, '源码包必须读取冻结 tree blob，而不是工作树 package.json');
  assert(fs.existsSync(sentinel), '源码包生成不得删除或回收用户未跟踪文件');
  fs.unlinkSync(sentinel);
  const statusAfter = git(['status', '--porcelain=v1']);
  assert.strictEqual(statusAfter, statusBefore, '源码包生成与测试不得污染工作树');
  console.log(`P1-05 source package passed (${manifest.files.length} indexed files, ${first.archive_sha256})`);
} finally {
  try { if (fs.existsSync(sentinel)) fs.unlinkSync(sentinel); } catch (_) { /* test cleanup only */ }
  fs.rmSync(temp, { recursive: true, force: true });
}
