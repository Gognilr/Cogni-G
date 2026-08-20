'use strict';

// TC65-DEGENERACY-SCAN：用隔离 SQLite 夹具验证扫描器的红/绿/豁免语义，再把同一
// 只读脚本接到 test:v65-light；全量交付库的实际扫描由 R6 继续执行。
//
// R28 后本门检的是**按 schema 遍历**的判别力：夹具逐一制造五类退化（常量列 /
// 全空列 / 函数依赖 / 时间坍缩 / 从未更新）加归档密度，红态必须五类全报；绿态
// 同一形状消失后必须清零。另外验证豁免按 (check, table, column) 精确匹配——
// 列级豁免不能顺手把同表其它列一起放行。
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..');
const scanner = path.join(root, 'scripts', 'v65-degeneracy-scan.js');
const repoExemptions = path.join(root, 'scripts', 'v65-degeneracy-exemptions.json');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r26-'));

const ROWS = 200;
const DAY_MS = 86400000;

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * 夹具表 `demo_rows` 覆盖全部五类检查：
 *   defective=true  → plant_code 恒定 / note 全空 / operator 由 shift 决定 /
 *                     sampled_at 挤在一天内 / created_at == updated_at
 *   defective=false → 同结构但每一维各自独立取值
 */
function createFixture(dir, defective) {
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'chemical-decision.db');
  const archiveDbPath = path.join(dir, 'chemical-decision-archive.db');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE demo_rows (
      id INTEGER PRIMARY KEY, pack_id TEXT, plant_code TEXT, shift_code TEXT,
      operator_name TEXT, note TEXT, sampled_at TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  const insert = db.prepare('INSERT INTO demo_rows VALUES (?,?,?,?,?,?,?,?,?)');
  const shifts = ['A', 'B', 'C', 'D'];
  const operators = ['甲', '乙', '丙', '丁'];
  const base = Date.UTC(2023, 8, 1);
  db.transaction(() => {
    for (let i = 0; i < ROWS; i += 1) {
      const shift = shifts[i % shifts.length];
      // 缺陷态：operator 与 shift 同周期 → operator 完全由 shift 决定
      const operator = defective ? operators[i % shifts.length] : operators[Math.floor(i / shifts.length) % operators.length];
      const plant = defective ? 'NC-DEMO-PLANT' : `NC-PLANT-${(i % 3) + 1}`;
      const note = defective ? null : `第 ${i} 行`;
      const sampledAt = new Date(base + (defective ? i * 60_000 : i * 5 * DAY_MS)).toISOString();
      const createdAt = new Date(base + i * DAY_MS).toISOString();
      const updatedAt = defective ? createdAt : new Date(base + i * DAY_MS + 3_600_000).toISOString();
      insert.run(i + 1, 'v65-needle-coke-3y', plant, shift, operator, note, sampledAt, createdAt, updatedAt);
    }
  })();
  db.close();

  const archive = new Database(archiveDbPath);
  archive.exec('CREATE TABLE archived_audit_logs (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL);');
  const insertAudit = archive.prepare('INSERT INTO archived_audit_logs (id,created_at) VALUES (?,?)');
  archive.transaction(() => {
    let id = 1;
    for (let month = 0; month < 36; month += 1) {
      const perMonth = defective ? 1 : 4;
      for (let event = 0; event < perMonth; event += 1) {
        insertAudit.run(id, new Date(Date.UTC(2023, month, 1 + event * 7)).toISOString());
        id += 1;
      }
    }
  })();
  archive.close();
  return { dbPath, archiveDbPath };
}

function writeExemptions(dir, entries) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'exemptions.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, exemptions: entries }, null, 2), 'utf8');
  return file;
}

function runScanner(paths, exemptionsPath, extraArgs) {
  const result = spawnSync(process.execPath, [
    scanner,
    '--db-path', paths.dbPath,
    '--archive-db-path', paths.archiveDbPath,
    '--exemptions', exemptionsPath || repoExemptions,
    ...(extraArgs || []),
  ], { cwd: root, encoding: 'utf8', windowsHide: true });
  const lines = String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const receipt = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  return { ...result, receipt };
}

/** 缺陷夹具需要的豁免：pack_id 是隔离键，本就该单值。 */
const FIXTURE_EXEMPTIONS = [
  { id: 'fixture-pack-id', check: 'constant_column', table: 'demo_rows', column: 'pack_id',
    reason: 'pack_id 是演示包隔离键，同一 corpus 必须单值，不能当成业务多样性缺失。' },
];

try {
  // ── 红态：五类退化 + 归档密度必须全部报出 ──
  const redPaths = createFixture(path.join(tempDir, 'red'), true);
  const redExemptions = writeExemptions(path.join(tempDir, 'red'), FIXTURE_EXEMPTIONS);
  const red = runScanner(redPaths, redExemptions);
  assert.strictEqual(red.status, 1, `R26 红态退化夹具必须阻断：${red.stderr || red.stdout}`);
  assert.ok(red.receipt && red.receipt.gate === 'TC65-DEGENERACY-SCAN');
  assert.strictEqual(red.receipt.result, 'RED');

  const redChecks = red.receipt.finding_counts.by_check;
  for (const check of ['constant_column', 'all_null_column', 'functional_dependency', 'time_collapse', 'never_updated', 'archived_audit_density']) {
    assert.ok(Number(redChecks[check] || 0) > 0,
      `R26 红态缺少 ${check} 命中：${JSON.stringify(redChecks)}`);
  }
  const redHit = (table, column) => red.receipt.unresolved_findings.some(item => item.table === table && item.column === column);
  assert.ok(redHit('demo_rows', 'plant_code'), '常量列未报出');
  assert.ok(redHit('demo_rows', 'note'), '全空列未报出');
  assert.ok(redHit('demo_rows', 'sampled_at'), '时间坍缩未报出');
  assert.ok(red.receipt.unresolved_findings.some(item =>
    item.check === 'functional_dependency' && item.column === 'operator_name' && item.determinant === 'shift_code'),
  '「操作者完全由班次决定」这类函数依赖未报出');
  // pack_id 恒定必须落在豁免里，而不是未决项里
  assert.ok(red.receipt.exempted_findings.some(item => item.exemption_id === 'fixture-pack-id'), 'pack_id 恒定必须命中显式豁免');
  assert.ok(!redHit('demo_rows', 'pack_id'), '已豁免项不应再出现在未决列表');

  // ── 豁免必须按列精确匹配：给 plant_code 的豁免不得连带放行 note ──
  const preciseExemptions = writeExemptions(path.join(tempDir, 'precise'), [
    ...FIXTURE_EXEMPTIONS,
    { id: 'fixture-plant', check: 'constant_column', table: 'demo_rows', column: 'plant_code',
      reason: '演示包只建模一个装置，plant_code 单值是设计如此。' },
  ]);
  const precise = runScanner(redPaths, preciseExemptions);
  assert.ok(!precise.receipt.unresolved_findings.some(item => item.column === 'plant_code'), 'plant_code 豁免未生效');
  assert.ok(precise.receipt.unresolved_findings.some(item => item.column === 'note'),
    '列级豁免不得把同表其它列一起放行');

  // ── 豁免必须写理由 ──
  const noReason = writeExemptions(path.join(tempDir, 'noreason'), [{ id: 'x', check: 'constant_column', reason: '略' }]);
  const rejected = runScanner(redPaths, noReason);
  assert.strictEqual(rejected.status, 1, '缺少具体理由的豁免必须被拒绝');
  assert.ok(/reason/.test(String(rejected.stderr || '')), `未给出豁免理由不足的报错：${rejected.stderr}`);

  // ── 绿态：同一形状消失后必须清零，且扫描器只读 ──
  const greenPaths = createFixture(path.join(tempDir, 'green'), false);
  const greenExemptions = writeExemptions(path.join(tempDir, 'green'), FIXTURE_EXEMPTIONS);
  const greenBefore = [sha256(greenPaths.dbPath), sha256(greenPaths.archiveDbPath)];
  const green = runScanner(greenPaths, greenExemptions);
  assert.strictEqual(green.status, 0, `R26 绿态扫描失败：${green.stderr || green.stdout}`);
  assert.strictEqual(green.receipt.result, 'GREEN');
  assert.strictEqual(green.receipt.unresolved_findings.length, 0,
    `绿态仍有未决项：${JSON.stringify(green.receipt.unresolved_findings)}`);
  assert.deepStrictEqual([sha256(greenPaths.dbPath), sha256(greenPaths.archiveDbPath)], greenBefore, '扫描器必须只读');

  // ── 僵尸豁免：不再命中任何发现的豁免，在交付口径（--strict-exemptions）下必须判红 ──
  // 缺陷修好之后，当初那条"这是缺陷但暂时如此"的豁免就变成了假话；清单只增不减地烂下去，
  // 收口条件（未决=0）就名存实亡。本轮实测一次产生了四条这样的僵尸豁免。
  // 绿态夹具里 plant_code 已经是多值，这条"常量列"豁免就是修好之后留下的僵尸。
  const zombieExemptions = writeExemptions(path.join(tempDir, 'zombie'), [
    ...FIXTURE_EXEMPTIONS,
    { id: 'fixture-zombie', check: 'constant_column', table: 'demo_rows', column: 'plant_code',
      reason: '缺陷修好之前写下的豁免：装置编码曾经恒定，现在已经不是了。' },
    // 反向保护：指向从未被求值的目标（表不存在）不得判成僵尸——否则"表太小没扫"
    // 或"列基数超出 FD 上限"都会被误杀，逼人删掉仍然正确的判断。
    { id: 'fixture-not-evaluated', check: 'constant_column', table: 'no_such_table', column: 'no_such_column',
      reason: '这条豁免指向的表不存在，扫描器从未在它上面跑过任何检查。' },
  ]);
  const zombieLoose = runScanner(greenPaths, zombieExemptions);
  assert.strictEqual(zombieLoose.status, 0, '默认口径下未命中的豁免只报告、不阻断');
  assert.ok(zombieLoose.receipt.unused_exemptions.some(item => item.id === 'fixture-zombie'),
    `未命中的豁免必须出现在 unused_exemptions：${JSON.stringify(zombieLoose.receipt.unused_exemptions)}`);
  assert.ok(!zombieLoose.receipt.unused_exemptions.some(item => item.id === 'fixture-not-evaluated'),
    '指向从未被求值目标的豁免不得判成僵尸（否则小表/高基数列上的正确判断会被误杀）');
  const zombieStrict = runScanner(greenPaths, zombieExemptions, ['--strict-exemptions']);
  assert.strictEqual(zombieStrict.status, 1, '交付口径下僵尸豁免必须阻断');
  assert.strictEqual(zombieStrict.receipt.result, 'RED');
  assert.strictEqual(zombieStrict.receipt.finding_counts.unresolved, 0,
    '本反例必须只由僵尸豁免判红，不能掺入真实未决项');
  // 反向：把僵尸删掉后，同一口径必须转绿——否则这条断言测的是别的东西
  const cleanStrict = runScanner(greenPaths, greenExemptions, ['--strict-exemptions']);
  assert.strictEqual(cleanStrict.status, 0,
    `删掉僵尸豁免后交付口径应转绿：${JSON.stringify(cleanStrict.receipt && cleanStrict.receipt.unused_exemptions)}`);

  // ── 一条发现同时命中宽豁免与精确豁免时，必须归给精确的那条 ──
  // 反例来自真实交付：`production_evidence_snapshots.blocked_reason_code` /
  // `blocked_dims` 的全 NULL 发现被一条 `column:null` 的表级宽豁免抢先吸收，
  // 而那条宽豁免的理由逐列列举的是 invalidated_at / recommendation_id，与这两列
  // 无关。后果有两层：①收据把列归到一个说不通的理由上；②R43 专门为它们写的精确
  // 豁免永远不被命中，在 --strict-exemptions 下当成僵尸判红。
  // 宽豁免**故意排在前面**：按清单顺序取第一条的实现会在这里选中它而判负。
  const precedencePaths = createFixture(path.join(tempDir, 'precedence'), true);
  const precedenceExemptions = writeExemptions(path.join(tempDir, 'precedence'), [
    ...FIXTURE_EXEMPTIONS,
    { id: 'fixture-wide-null', check: 'all_null_column', table: 'demo_rows', column: null,
      reason: '表级宽豁免：本夹具里另有若干可选列天然为空，与 note 无关。' },
    { id: 'fixture-precise-note', check: 'all_null_column', table: 'demo_rows', column: 'note',
      reason: '针对 note 这一列写下的精确豁免，理由与该列一一对应。' },
  ]);
  const precedence = runScanner(precedencePaths, precedenceExemptions);
  const noteFinding = precedence.receipt.exempted_findings.find(
    item => item.check === 'all_null_column' && item.table === 'demo_rows' && item.column === 'note');
  assert.ok(noteFinding, 'note 全空的发现必须存在且被豁免');
  assert.strictEqual(noteFinding.exemption_id, 'fixture-precise-note',
    `同时命中时必须归给精确豁免，实际归给了 ${noteFinding.exemption_id}`);
  assert.ok(!precedence.receipt.unused_exemptions.some(item => item.id === 'fixture-precise-note'),
    '精确豁免被宽豁免盖住后会被误判成僵尸豁免');

  // ── 仓内豁免清单本身必须可加载且每条都有理由 ──
  const repoDocument = JSON.parse(fs.readFileSync(repoExemptions, 'utf8'));
  assert.ok(Array.isArray(repoDocument.exemptions), '仓内豁免清单格式无效');
  for (const entry of repoDocument.exemptions) {
    assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length >= 10,
      `仓内豁免 ${entry.id} 缺少足够具体的理由`);
  }

  console.log(JSON.stringify({
    gate: 'TC65-DEGENERACY-SCAN',
    red: { result: red.receipt.result, by_check: redChecks, unresolved: red.receipt.finding_counts.unresolved },
    green: { result: green.receipt.result, scanned: green.receipt.scan },
    exemption_precision: 'per (check, table, column)',
    zombie_exemption: { loose_exit: 0, strict_exit: 1 },
    repo_exemptions: repoDocument.exemptions.length,
    result: 'GREEN',
  }));
} finally {
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
}
