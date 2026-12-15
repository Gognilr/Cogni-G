'use strict';

/**
 * TC64-MOVE-SAFETY：V6.4 R6 数据目录搬迁安全门。
 *
 * 本文件的第一组断言故意描述修复前的错误行为：旧实现会搬迁 Chromium
 * 运行时目录；在修复前运行本门必须失败，不能为了让旧实现变绿而放宽断言。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
// 纯 node 下 `require('electron')` 返回的是 exe 路径字符串，不是模块对象——用它区分宿主。
const electronModule = require('electron');
const layout = require(path.join(root, 'dist', 'main', 'user-data-layout'));
const location = require(path.join(root, 'dist', 'main', 'data-location'));

const failed = [];
const passed = [];
function check(name, fn) {
  try {
    fn();
    passed.push(name);
  } catch (error) {
    failed.push(`${name}: ${error && error.message}`);
  }
}

function tempPair(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cogni-r6-${label}-`));
  const from = path.join(dir, 'from');
  const to = path.join(dir, 'to');
  fs.mkdirSync(from, { recursive: true });
  fs.mkdirSync(to, { recursive: true });
  return { dir, from, to };
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

check('TC64-MOVE-SAFETY-1：缓存和运行时文件必须留在源目录', () => {
  const { dir, from, to } = tempPair('whitelist');
  try {
    for (const entry of ['Cache', 'GPUCache', 'Cookies', 'Network', 'Local Storage', 'lockfile']) {
      const file = path.join(from, entry, 'runtime.txt');
      writeFile(file, entry);
    }
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');
    writeFile(path.join(from, 'chemical-decision-archive.db'), 'ARCHIVE');
    writeFile(path.join(from, 'ml', 'models', 'model.json'), 'MODEL');
    writeFile(path.join(from, 'db-snapshots', 'snapshot.db'), 'SNAP');
    writeFile(path.join(from, 'backup-trust-anchor.v1.enc'), 'ANCHOR');
    writeFile(path.join(from, 'logs', 'main.log'), 'LOG');

    const skipped = layout.moveDirectoryContents(from, to);
    assert.deepStrictEqual(skipped, [], '白名单搬迁后 skipped 必须为空');
    for (const entry of ['Cache', 'GPUCache', 'Cookies', 'Network', 'Local Storage', 'lockfile']) {
      assert.ok(fs.existsSync(path.join(from, entry)), `${entry} 必须留在源目录`);
      assert.ok(!fs.existsSync(path.join(to, entry)), `${entry} 不得进入目标目录`);
    }
    for (const entry of [
      'chemical-decision.db',
      'chemical-decision-archive.db',
      'ml',
      'db-snapshots',
      'backup-trust-anchor.v1.enc',
      'logs',
    ]) {
      assert.ok(fs.existsSync(path.join(to, entry)), `${entry} 必须迁移到目标目录`);
    }
  } finally {
    cleanup(dir);
  }
});

check('TC64-MOVE-SAFETY-2：cpSync 第二项失败不得留下部分目标且必须完整回滚', () => {
  const { dir, from, to } = tempPair('partial');
  const realRename = fs.renameSync;
  const realCpSync = fs.cpSync;
  try {
    writeFile(path.join(from, 'chemical-decision-archive.db'), 'ARCHIVE');
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');
    writeFile(path.join(from, 'db-snapshots', 'snapshot.db'), 'SNAP');

    fs.renameSync = function (src, dst) {
      if (String(src).startsWith(from)) {
        const error = new Error('EXDEV: simulated cross-volume rename');
        error.code = 'EXDEV';
        throw error;
      }
      return realRename.call(fs, src, dst);
    };
    fs.cpSync = function (src, dst, options) {
      if (path.basename(src) === 'chemical-decision.db') {
        fs.mkdirSync(dst, { recursive: true });
        writeFile(path.join(dst, 'partial.tmp'), 'PARTIAL');
        const error = new Error('EIO: simulated copy failure on second item');
        error.code = 'EIO';
        throw error;
      }
      return realCpSync.call(fs, src, dst, options);
    };

    assert.throws(
      () => layout.moveDirectoryContents(from, to),
      /搬迁|copy|EIO|simulated/i,
      '第二项 cpSync 失败必须抛出'
    );
    for (const entry of [
      'chemical-decision-archive.db',
      'chemical-decision.db',
      'db-snapshots',
    ]) {
      assert.ok(fs.existsSync(path.join(from, entry)), `${entry} 必须回滚到源目录`);
    }
    assert.ok(!fs.existsSync(path.join(to, 'chemical-decision-archive.db')), '已完成项不得残留在目标目录');
    assert.ok(!fs.existsSync(path.join(to, 'chemical-decision.db')), '失败项的部分目标不得残留');
  } finally {
    fs.renameSync = realRename;
    fs.cpSync = realCpSync;
    cleanup(dir);
  }
});

check('TC64-MOVE-SAFETY-3：失败后重试必须真正迁移失败项，不能被残留目标静默跳过', () => {
  const { dir, from, to } = tempPair('retry');
  const realRename = fs.renameSync;
  const realCpSync = fs.cpSync;
  let injected = false;
  try {
    writeFile(path.join(from, 'chemical-decision-archive.db'), 'ARCHIVE');
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');

    fs.renameSync = function (src, dst) {
      if (String(src).startsWith(from)) {
        const error = new Error('EXDEV: simulated cross-volume rename');
        error.code = 'EXDEV';
        throw error;
      }
      return realRename.call(fs, src, dst);
    };
    fs.cpSync = function (src, dst, options) {
      if (!injected && path.basename(src) === 'chemical-decision.db') {
        injected = true;
        fs.mkdirSync(dst, { recursive: true });
        writeFile(path.join(dst, 'partial.tmp'), 'PARTIAL');
        const error = new Error('EIO: simulated retryable copy failure');
        error.code = 'EIO';
        throw error;
      }
      return realCpSync.call(fs, src, dst, options);
    };
    assert.throws(() => layout.moveDirectoryContents(from, to), /搬迁|copy|EIO|simulated/i);
  } finally {
    fs.renameSync = realRename;
    fs.cpSync = realCpSync;
  }

  try {
    const skipped = layout.moveDirectoryContents(from, to);
    assert.deepStrictEqual(skipped, [], '重试不得因失败残留而产生 skipped');
    assert.strictEqual(fs.readFileSync(path.join(to, 'chemical-decision.db'), 'utf8'), 'MAIN');
    assert.ok(!fs.existsSync(path.join(from, 'chemical-decision.db')), '重试后失败项必须从源目录移走');
    assert.strictEqual(fs.readFileSync(path.join(to, 'chemical-decision-archive.db'), 'utf8'), 'ARCHIVE');
  } finally {
    cleanup(dir);
  }
});

check('TC64-MOVE-SAFETY-4：changeDataDir 遇到白名单冲突必须 reject 并包含冲突路径', () => {
  const { dir, from, to } = tempPair('skipped');
  try {
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');
    writeFile(path.join(from, 'ml', 'models', 'model.json'), 'MODEL');
    writeFile(path.join(to, 'ml', 'existing.txt'), 'TARGET');

    let error = null;
    try {
      location.changeDataDir(from, from, to);
    } catch (caught) {
      error = caught;
    }
    assert.ok(error, 'skipped 非空时 changeDataDir 必须拒绝');
    assert.ok(error.message.includes(path.join(to, 'ml')), `错误必须包含冲突路径：${error.message}`);
    assert.ok(fs.existsSync(path.join(from, 'chemical-decision.db')), '拒绝后源数据必须保留');
    assert.ok(!fs.existsSync(path.join(to, 'chemical-decision.db')), '拒绝后目标不得留下已迁移主库');
  } finally {
    cleanup(dir);
  }
});

check('TC64-MOVE-SAFETY-5：目标清理失败的错误必须同时包含源、目标路径', () => {
  const { dir, from, to } = tempPair('cleanup-error');
  const realRename = fs.renameSync;
  const realCpSync = fs.cpSync;
  const realRmSync = fs.rmSync;
  try {
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');
    fs.renameSync = function () {
      const error = new Error('EXDEV: simulated cross-volume rename');
      error.code = 'EXDEV';
      throw error;
    };
    fs.cpSync = function (src, dst) {
      fs.mkdirSync(dst, { recursive: true });
      writeFile(path.join(dst, 'partial.tmp'), 'PARTIAL');
      const error = new Error('EIO: simulated copy failure');
      error.code = 'EIO';
      throw error;
    };
    fs.rmSync = function (target, options) {
      if (String(target).startsWith(to)) throw new Error('EPERM: simulated cleanup failure');
      return realRmSync.call(fs, target, options);
    };

    assert.throws(() => layout.moveDirectoryContents(from, to), (error) => {
      assert.ok(error.message.includes(from), `错误缺少源路径：${error.message}`);
      assert.ok(error.message.includes(to), `错误缺少目标路径：${error.message}`);
      return true;
    });
  } finally {
    fs.renameSync = realRename;
    fs.cpSync = realCpSync;
    fs.rmSync = realRmSync;
    cleanup(dir);
  }
});

// ── R64：WAL 三件套必须整体搬迁 ────────────────────────────────────────────────
// 2026-09-09 现场：A1 只搬走 `chemical-decision.db`，把 `-wal`/`-shm` 落在旧目录。库照常
// 打开、内容却退回上一次 checkpoint，没有任何报错；旧目录也因此 rmdir 不掉，此后每次启动
// 都打"新旧目录各自都有主库"。只断言"主库搬到了"会让这种实现继续通过。
check('TC64-MOVE-SAFETY-6：WAL 三件套整体搬迁且伴生文件先于主库', () => {
  const { dir, from, to } = tempPair('wal-triple');
  const realRename = fs.renameSync;
  const order = [];
  try {
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');
    writeFile(path.join(from, 'chemical-decision.db-wal'), 'MAIN-WAL');
    writeFile(path.join(from, 'chemical-decision.db-shm'), 'MAIN-SHM');
    writeFile(path.join(from, 'chemical-decision-archive.db'), 'ARCHIVE');
    writeFile(path.join(from, 'chemical-decision-archive.db-wal'), 'ARCHIVE-WAL');

    fs.renameSync = function (src, dst) {
      if (String(src).startsWith(from)) order.push(path.basename(String(src)));
      return realRename.call(fs, src, dst);
    };
    const skipped = layout.moveDirectoryContents(from, to);
    fs.renameSync = realRename;

    assert.deepStrictEqual(skipped, [], '三件套搬迁不得产生冲突');
    for (const [name, content] of [
      ['chemical-decision.db', 'MAIN'],
      ['chemical-decision.db-wal', 'MAIN-WAL'],
      ['chemical-decision.db-shm', 'MAIN-SHM'],
      ['chemical-decision-archive.db', 'ARCHIVE'],
      ['chemical-decision-archive.db-wal', 'ARCHIVE-WAL'],
    ]) {
      assert.strictEqual(fs.readFileSync(path.join(to, name), 'utf8'), content,
        `${name} 必须原样搬到目标目录——WAL 里是已提交但未 checkpoint 的事务，丢了不报错`);
      assert.ok(!fs.existsSync(path.join(from, name)), `${name} 不得留在源目录`);
    }
    const walAt = order.indexOf('chemical-decision.db-wal');
    const dbAt = order.indexOf('chemical-decision.db');
    assert.ok(walAt >= 0 && dbAt >= 0, `搬迁顺序未记录到：${order.join(',')}`);
    assert.ok(walAt < dbAt,
      `-wal 必须先于主库搬走：中途失败时"目标有主库却没有它的 WAL"是唯一会静默丢数据的中间态；实际顺序 ${order.join(',')}`);
  } finally {
    fs.renameSync = realRename;
    cleanup(dir);
  }
});

check('TC64-MOVE-SAFETY-7：目标目录只剩一个孤儿 -wal 也必须判为冲突', () => {
  const { dir, from, to } = tempPair('orphan-wal');
  try {
    writeFile(path.join(from, 'chemical-decision.db'), 'MAIN');
    writeFile(path.join(from, 'chemical-decision.db-wal'), 'MAIN-WAL');
    writeFile(path.join(to, 'chemical-decision.db-wal'), 'STRANGER-WAL');

    const skipped = layout.moveDirectoryContents(from, to);
    assert.deepStrictEqual(skipped, ['chemical-decision.db'],
      '目标已有伴生文件时必须按主库条目报冲突——拿陌生 WAL 配一个搬进来的主库比不搬更危险');
    assert.strictEqual(fs.readFileSync(path.join(from, 'chemical-decision.db'), 'utf8'), 'MAIN',
      '返回 skipped 时源目录必须一字未动');
    assert.strictEqual(fs.readFileSync(path.join(to, 'chemical-decision.db-wal'), 'utf8'), 'STRANGER-WAL',
      '目标现存伴生文件不得被覆盖');
    assert.ok(!fs.existsSync(path.join(to, 'chemical-decision.db')), '冲突时不得搬入主库');
  } finally {
    cleanup(dir);
  }
});

check('Q160 指针提交失败：按本次搬迁记录回滚，原指针及 WAL 不变，目标其他文件不动', () => {
  const { dir, from, to } = tempPair('commit');
  const original = fs.renameSync;
  try {
    const pointer = location.pointerFilePath(dir);
    const old = JSON.stringify({ data_dir: from, configured_at: 'fixture' });
    writeFile(pointer, old);
    const names = ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm', 'ml/file.txt'];
    names.forEach(name => writeFile(path.join(from, name), name));
    writeFile(path.join(to, 'logs/unrelated'), 'KEEP');
    fs.renameSync = (src, dst) => {
      if (dst === pointer) throw new Error('pointer commit denied');
      return original(src, dst);
    };
    assert.throws(() => location.changeDataDir(from, dir, to), /pointer commit denied/);
    assert.strictEqual(fs.readFileSync(pointer, 'utf8'), old);
    assert.strictEqual(location.canReopenDataDir(dir, from), true);
    for (const name of names) {
      assert.strictEqual(fs.readFileSync(path.join(from, name), 'utf8'), name);
      assert.ok(!fs.existsSync(path.join(to, name)));
    }
    assert.strictEqual(fs.readFileSync(path.join(to, 'logs/unrelated'), 'utf8'), 'KEEP');
  } finally { fs.renameSync = original; cleanup(dir); }
});

check('Q160 指针提交和回滚都失败：保留剩余文件和中断标记，拒绝开库与再次搬迁', () => {
  const { dir, from, to } = tempPair('rollback');
  const original = fs.renameSync;
  try {
    const db = 'chemical-decision.db';
    writeFile(path.join(from, db), 'KEEP');
    fs.renameSync = (src, dst) => {
      if (dst === location.pointerFilePath(from) || dst === path.join(from, db)) throw new Error('rename denied');
      return original(src, dst);
    };
    assert.throws(() => location.changeDataDir(from, from, to), /回滚未完成/);
    assert.strictEqual(fs.readFileSync(path.join(to, db), 'utf8'), 'KEEP');
    assert.strictEqual(location.canReopenDataDir(from, from), false);
    assert.throws(() => location.readPointer(from), /已停止开库/);
    assert.throws(() => location.changeDataDir(from, from, path.join(dir, 'retry')));
  } finally { fs.renameSync = original; cleanup(dir); }
});

check('Q160 主库移动中断：已经移动的 WAL 原样退回而非删掉', () => {
  const { dir, from, to } = tempPair('wal-failure');
  const original = fs.renameSync;
  try {
    const db = 'chemical-decision.db';
    writeFile(path.join(from, db), 'MAIN');
    writeFile(path.join(from, db + '-wal'), 'WAL');
    fs.renameSync = (src, dst) => {
      if (dst === path.join(to, db)) throw new Error('main locked');
      return original(src, dst);
    };
    assert.throws(() => location.changeDataDir(from, from, to), /main locked/);
    assert.strictEqual(fs.readFileSync(path.join(from, db + '-wal'), 'utf8'), 'WAL');
    assert.strictEqual(fs.readFileSync(path.join(from, db), 'utf8'), 'MAIN');
    assert.strictEqual(location.canReopenDataDir(from, from), true);
  } finally { fs.renameSync = original; cleanup(dir); }
});

console.log(`TC64-MOVE-SAFETY：通过 ${passed.length}，失败 ${failed.length}`);
for (const name of passed) console.log(`  PASS ${name}`);
for (const name of failed) console.log(`  FAIL ${name}`);
// ⚠ J79 第三种形态：本门 `require('dist/main/data-location')` 会**间接**把 electron 拉进来，
//   因此它可以被放进 Electron 主进程跑。而在主进程里 `process.exitCode` 只是记下一个数字，
//   `app` 把事件循环一直吊着，进程**不会退出**——调用方等到超时，而超时不等于失败，
//   收据就此变成"没有收据"。硬落退出码，两条路径都要落。
const electronApp = typeof electronModule === 'string' ? null : electronModule.app;
const exitCode = failed.length ? 1 : 0;
if (electronApp) electronApp.exit(exitCode);
else process.exitCode = exitCode;
