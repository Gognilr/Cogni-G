'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { assertSourceEntriesAllowed, createSourcePackage, crc32, forbiddenSourceReason } = require('../scripts/create-source-package');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-g-p1-05-'));
const fixture = path.join(temp, 'repository');
const realRoot = path.resolve(__dirname, '..');
const installerPath = 'build/installer.nsh';

function hash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function git(args) {
  return childProcess.execFileSync('git', args, { cwd: fixture, encoding: 'utf8' }).trim();
}

function treeEntries(treeId) {
  const raw = childProcess.execFileSync('git', ['ls-tree', '-r', '-z', treeId], { cwd: fixture });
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

function writeFixture() {
  fs.mkdirSync(path.join(fixture, 'src'), { recursive: true });
  fs.mkdirSync(path.join(fixture, 'build'));
  fs.copyFileSync(path.join(realRoot, installerPath), path.join(fixture, installerPath));
  fs.writeFileSync(path.join(fixture, 'package.json'), '{"name":"source-fixture","private":true}\n', 'utf8');
  fs.writeFileSync(path.join(fixture, 'src/index.js'), "'use strict';\nconsole.log('fixture');\n", 'utf8');
  childProcess.execFileSync('git', ['init', '--quiet'], { cwd: fixture });
  git(['config', 'user.name', 'Source Package Test']);
  git(['config', 'user.email', 'source-package-test@example.invalid']);
  git(['config', 'core.autocrlf', 'false']);
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'fixture']);
}

try {
  writeFixture();

  for (const forbiddenPath of [
    'build/win-unpacked/app.exe',
    'build/unapproved-macro.nsh',
    'CdpGateway/node_modules/electron/index.js',
    'CdpGateway/dist-build/win-unpacked/resources/app.asar',
    'release/工智策 Setup.exe',
    'output/client.msi',
    'CdpGateway/cdp-gateway-source.zip',
    'ml/build/ml_server/base_library.zip'
  ]) {
    assert(forbiddenSourceReason(forbiddenPath), `必须识别禁止进入源码包的产物：${forbiddenPath}`);
    assert.throws(
      () => assertSourceEntriesAllowed([{ path: forbiddenPath }]),
      /禁止交付/,
      `源码包必须阻断被跟踪的构建/依赖产物：${forbiddenPath}`
    );
  }
  assert.strictEqual(forbiddenSourceReason('scripts/create-source-package.js'), null, '真实源码不得被构建产物规则误伤');

  const realTracked = childProcess.execFileSync('git', ['ls-files', '-z'], { cwd: realRoot })
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map(filePath => ({ path: filePath }));
  assert(realTracked.length > 100, '真实仓库 Git 索引文件数异常');
  assertSourceEntriesAllowed(realTracked);
  for (const stray of [
    'scripts/license-tool.exe',
    'desensitization_report.docx',
    'prediction_report.docx',
    'i18n-audit-output.txt',
    '工智策应用图标生成1024x1024.html'
  ]) {
    assert(!realTracked.some(entry => entry.path === stray), `真实仓库 Git 索引不得跟踪构建二进制或过程杂物：${stray}`);
  }

  const statusBefore = git(['status', '--porcelain=v1']);
  const insideOutput = path.join(fixture, '.source-package-inside');
  assert.throws(
    () => createSourcePackage({ root: fixture, output: insideOutput }),
    /仓库外|仓库内/,
    '仓库内输出必须在写入前拒绝'
  );
  assert(!fs.existsSync(insideOutput), '拒绝仓库内输出时不得创建目录或工件');

  const sentinel = path.join(fixture, 'untracked.sentinel');
  fs.writeFileSync(sentinel, 'untracked source package sentinel\n', 'utf8');
  fs.writeFileSync(path.join(fixture, 'src/index.js'), "'use strict';\nconsole.log('working tree only');\n", 'utf8');
  const first = createSourcePackage({ root: fixture, output: path.join(temp, 'one') });
  const second = createSourcePackage({ root: fixture, output: path.join(temp, 'two') });
  assert.strictEqual(first.archive_sha256, second.archive_sha256, '同一 HEAD 连续两次生成的源码 ZIP SHA 必须一致');
  assert.strictEqual(first.manifest_sha256, second.manifest_sha256, '同一 HEAD 连续两次生成的 manifest SHA 必须一致');

  const manifest = JSON.parse(fs.readFileSync(first.manifestPath, 'utf8'));
  const archive = zipFiles(fs.readFileSync(first.archivePath));
  const tree = treeEntries(manifest.source_tree);
  const headTree = git(['rev-parse', 'HEAD^{tree}']);
  assert.strictEqual(manifest.source_ref, 'HEAD', '正式源码包来源必须明确为 HEAD');
  assert.strictEqual(manifest.source_tree, headTree, 'manifest source_tree 必须与 HEAD tree 一致');
  assert.strictEqual(manifest.head_tree, headTree, 'manifest 必须记录 HEAD tree');
  assert.strictEqual(archive.size, manifest.files.length, 'manifest 与 ZIP 的文件数量必须一致');
  assert.strictEqual(tree.size, manifest.files.length, 'manifest 必须精确对应 HEAD tree');
  assert(!archive.has('untracked.sentinel'), '未跟踪文件绝不能进入源码 ZIP');
  assert.deepStrictEqual(archive.get(installerPath), fs.readFileSync(path.join(fixture, installerPath)),
    '源码包必须携带字节完整的 NSIS 安装与卸载宏');
  const paths = manifest.files.map(file => file.path);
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
  assert.strictEqual(
    archive.get('src/index.js').toString('utf8'),
    "'use strict';\nconsole.log('fixture');\n",
    '源码包必须读取 HEAD blob，而不是未提交的工作树内容'
  );

  fs.writeFileSync(path.join(fixture, 'src/staged.js'), 'staged but not committed\n', 'utf8');
  git(['add', 'src/staged.js']);
  assert.throws(
    () => createSourcePackage({ root: fixture, output: path.join(temp, 'index-drift') }),
    /索引 tree.*HEAD tree.*不一致/,
    'Git index 与 HEAD 不一致时必须拒绝正式源码包'
  );
  git(['reset', '--quiet', 'HEAD', '--', 'src/staged.js']);

  fs.mkdirSync(path.join(fixture, 'dist-build'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'dist-build/app.asar'), 'forbidden', 'utf8');
  git(['add', '-f', 'dist-build/app.asar']);
  assert.throws(
    () => createSourcePackage({ root: fixture, output: path.join(temp, 'forbidden') }),
    /禁止交付.*dist-build\/app\.asar/,
    '即使被强制加入 Git index，构建产物也必须先于打包被阻断'
  );

  assert.strictEqual(statusBefore, '', '临时 Git fixture 的初始状态必须干净');
  console.log(`P1-05 source package passed (${manifest.files.length} HEAD files, ${first.archive_sha256})`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
