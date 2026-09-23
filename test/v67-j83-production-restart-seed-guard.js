'use strict';

/** TC67-J83：正式库连续重启不得因缺演示落款而被随包语料替换。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const seed = require(path.join(root, 'dist', 'main', 'seed-db-residue'));
const modeProbe = require(path.join(root, 'dist', 'main', 'existing-db-runtime-mode'));
const layout = require(path.join(root, 'dist', 'main', 'user-data-layout'));
const passed = [];
const failed = [];
function check(name, fn) {
  try { fn(); passed.push(name); } catch (error) { failed.push(`${name}: ${error.message}`); }
}
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function makeCorpus(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, layout.MAIN_DB_FILE_NAME), Buffer.alloc(256, 7));
  return dir;
}
function makeRuntimeDb(file, mode, marker) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE system_runtime_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE customer_marker (value TEXT NOT NULL);
  `);
  db.prepare('INSERT INTO system_runtime_profiles (mode,is_active) VALUES (?,1)').run(mode);
  db.prepare('INSERT INTO customer_marker (value) VALUES (?)').run(marker);
  db.close();
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-j83-'));
try {
  const corpus = makeCorpus(path.join(tmp, 'seed-db'));
  const productionDir = path.join(tmp, 'production');
  fs.mkdirSync(productionDir, { recursive: true });
  const productionDb = path.join(productionDir, layout.MAIN_DB_FILE_NAME);
  makeRuntimeDb(productionDb, 'PRODUCTION', 'CUSTOMER-DATA-MUST-SURVIVE');

  check('J83-A1 已有正式库的模式必须从库内权威表只读识别', () => {
    const result = modeProbe.probeExistingDatabaseRuntimeMode(productionDb);
    assert.deepStrictEqual(result, { exists: true, mode: 'PRODUCTION', error: null });
    assert.ok(!fs.existsSync(path.join(productionDir, seed.SEED_ORIGIN_FILE_NAME)),
      '夹具前提：正式库不得伪造演示语料落款');
  });

  const beforeHash = sha256(productionDb);
  for (let restart = 1; restart <= 2; restart += 1) {
    check(`J83-A${restart + 1} 第 ${restart} 次重启必须跳过演示植入且不列残留`, () => {
      const mode = modeProbe.probeExistingDatabaseRuntimeMode(productionDb).mode;
      const plan = seed.planSeedDatabaseAction({
        srcDir: corpus,
        dataDir: productionDir,
        appVersion: '1.1.5',
        keepExisting: false,
        existingRuntimeMode: mode,
      });
      assert.strictEqual(plan.action, 'skip_existing_production', `实得 ${plan.action}`);
      assert.deepStrictEqual(plan.residue, [], '正式库不得进入残留搬迁计划');
      assert.match(plan.reason, /PRODUCTION.*保留生产数据/);
      assert.strictEqual(sha256(productionDb), beforeHash, '只读判定不得改变主库哈希');
      assert.ok(!fs.readdirSync(productionDir).some(n => n.startsWith(seed.SUPERSEDED_DIR_PREFIX)),
        '正式库重启不得产生 superseded 封存目录');
    });
  }

  check('J83-A4 正式库里的客户行连续两次重启后仍原样存在', () => {
    const db = new Database(productionDb, { readonly: true, fileMustExist: true });
    const row = db.prepare('SELECT value FROM customer_marker').get();
    db.close();
    assert.strictEqual(row.value, 'CUSTOMER-DATA-MUST-SURVIVE');
  });

  check('J83-B1 同产物对照：已有 DEVELOPMENT 残留仍走 R65 重植', () => {
    const devDir = path.join(tmp, 'development');
    fs.mkdirSync(devDir, { recursive: true });
    const devDb = path.join(devDir, layout.MAIN_DB_FILE_NAME);
    makeRuntimeDb(devDb, 'DEVELOPMENT', 'OLD-DEMO');
    const mode = modeProbe.probeExistingDatabaseRuntimeMode(devDb).mode;
    const plan = seed.planSeedDatabaseAction({
      srcDir: corpus,
      dataDir: devDir,
      appVersion: '1.1.5',
      keepExisting: false,
      existingRuntimeMode: mode,
    });
    assert.strictEqual(mode, 'DEVELOPMENT');
    assert.strictEqual(plan.action, 'reseed', `DEVELOPMENT 对照应重植，实得 ${plan.action}`);
    assert.ok(plan.residue.some(e => e.rel === layout.MAIN_DB_FILE_NAME), '重植计划必须包含旧主库');
  });

  check('J83-C1 启动执行层必须传入库内模式并在搬迁前处理专用跳过动作', () => {
    const bootstrap = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf8');
    assert.match(bootstrap, /probeExistingDatabaseRuntimeMode\(mainDst\)/);
    assert.match(bootstrap, /existingRuntimeMode:\s*existingMode\.mode/);
    const skipAt = bootstrap.indexOf("plan.action === 'skip_existing_production'");
    const clearAt = bootstrap.indexOf('clearResidueForReseed(dataDir');
    assert.ok(skipAt > 0 && clearAt > skipAt, 'PRODUCTION 跳过必须发生在任何残留搬迁之前');
  });

  check('J83-C2 无法只读识别的已有库必须原地保留，不能把探测失败当成重植许可', () => {
    const unreadable = path.join(tmp, 'not-a-sqlite.db');
    fs.writeFileSync(unreadable, 'CUSTOMER-BYTES-NOT-SQLITE');
    const result = modeProbe.probeExistingDatabaseRuntimeMode(unreadable);
    assert.strictEqual(result.exists, true);
    assert.strictEqual(result.mode, null);
    assert.ok(result.error, '非法 SQLite 必须返回诊断，不能伪装成无模式旧库');

    const bootstrap = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf8');
    const errorAt = bootstrap.indexOf('if (existingMode.error)');
    const returnAt = bootstrap.indexOf('return;', errorAt);
    const planAt = bootstrap.indexOf('planSeedDatabaseAction({', errorAt);
    assert.ok(errorAt > 0 && returnAt > errorAt && planAt > returnAt,
      '探测失败必须在生成重植计划之前直接返回');
    assert.strictEqual(fs.readFileSync(unreadable, 'utf8'), 'CUSTOMER-BYTES-NOT-SQLITE');
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nTC67-J83-PRODUCTION-RESTART-SEED-GUARD：${passed.length} 通过 / ${failed.length} 失败`);
for (const name of passed) console.log(`  ✓ ${name}`);
if (failed.length) {
  console.error('\n失败项：');
  for (const line of failed) console.error(`  ✗ ${line}`);
  process.exit(1);
}
