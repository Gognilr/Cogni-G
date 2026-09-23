'use strict';

/*
 * V6.7 J14 · 真实导入的血缘来源门（TC67-J14-IMPORT-DATA-ORIGIN）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 首客验收真机导入 3478 个样本点之后查库：批次与全部样本的 `data_origin` 都是
 * `LEGACY_EXISTING`（"来源不明的历史遗留"）。继续普查，全库 7 张带该列且非空的表
 * **没有一张被正确写过**——列建好了、`human-labels.js` 的枚举里连
 * `IMPORTED: '导入数据'` 都定义好了、渲染层也在 V6.7 E1 接了角标，
 * **唯独没有任何写入方写过它**，全部吃列默认值。
 *
 * 这对真实导入尤其严重：那批数据经过了完整治理链（来源档案 + 表头强指纹 +
 * 已审批映射版本 + 导入回执 + 文件 SHA256），`pack_id` 为 NULL，
 * `data_origin` 是**唯一**能表达它来源的地方——而它说的是"来源不明"。
 * **把证据最充分的数据标成了证据最少的那一类。**
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 真实导入回执必须写出非默认的来源；
 * ② 样本投影的来源必须**从回执继承**而不是自己抄一份字面量
 *    （本仓库刚在映射签名上犯过"两侧各写一份、迟早分家"的错误，见 K12）；
 * ③ 写出来的值必须落在渲染层已登记的枚举域里，否则界面只会显示裸英文码（J4 同型）。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const Module = require('module');

const root = path.resolve(__dirname, '..');

// `observation-ingestion-service` 的依赖链会拉到 `main/logger`，而它在模块加载时就读
// `app.isPackaged`。本门只测纯写库逻辑，没有任何一行需要真 Electron——
// 与其把整个门搬到 Electron 下跑（那一段本身就有既有的退出可靠性问题），
// 不如在这里给出一个最小桩。桩只提供日志所需的两个属性，不介入被测逻辑。
const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => root } };
  }
  return _origLoad.apply(this, arguments);
};
let passed = 0;
function ok() { passed += 1; }

const receiptSource = fs.readFileSync(path.join(root, 'src', 'services', 'import-receipt-service.ts'), 'utf8');
const obsSource = fs.readFileSync(path.join(root, 'src', 'services', 'observation-ingestion-service.ts'), 'utf8');
const labelsSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'human-labels.js'), 'utf8');
const historianSource = fs.readFileSync(
  path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
const limsImportSource = fs.readFileSync(path.join(root, 'src', 'services', 'lims-import-service.ts'), 'utf8');
const labReportSource = fs.readFileSync(path.join(root, 'src', 'services', 'lab-report-service.ts'), 'utf8');
const mappingRevisionSource = fs.readFileSync(path.join(root, 'src', 'repositories', 'mapping-revision-repository.ts'), 'utf8');

function executable(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(line => !/^\s*(\/\/|\*)/.test(line))
    .join('\n');
}

// J14-1 导入回执必须写 data_origin，且用的是具名常量而不是散落的字面量。
{
  const exec = executable(receiptSource);
  assert(/export const IMPORT_DATA_ORIGIN = '(\w+)'/.test(exec),
    'J14-1：缺少具名的导入来源常量');
  assert(/originArgs = hasOriginCol \? \[IMPORT_DATA_ORIGIN\]/.test(exec),
    'J14-1：回执创建没有把来源常量写进去');
  assert(/data_origin/.test(exec), 'J14-1：回执 INSERT 未涉及 data_origin 列');
  ok();
}

// J14-2 老库缺列时必须退化为不写，绝不因血缘缺失让导入整条链失败。
{
  const exec = executable(receiptSource);
  assert(/hasOriginCol = batchColumns\.includes\('data_origin'\)/.test(exec),
    'J14-2：没有检查列是否存在');
  assert(/hasOriginCol \? ', data_origin' : ''/.test(exec),
    'J14-2：列缺席时没有退化为不写——血缘是附加信息，不能成为导入的前置条件');
  ok();
}

// J14-3 样本投影的来源必须从回执**继承**，不得自己抄字面量。
{
  const exec = executable(obsSource);
  const stmt = exec.match(/upsertSample: db\.prepare\(`[\s\S]*?`\),/);
  assert(stmt, 'J14-3：未找到 upsertSample');
  assert(/SELECT data_origin FROM historian_import_batches WHERE batch_id = \?/.test(stmt[0]),
    'J14-3：样本的血缘来源没有从回执继承');
  assert(!/'IMPORTED'/.test(stmt[0]),
    'J14-3：投影里出现了写死的来源字面量——"这批数据什么来源"是回执的属性，'
    + '让投影抄一份迟早和回执分家（K12 就是这么来的）');
  assert(/DO UPDATE SET[\s\S]*?data_origin = excluded\.data_origin/.test(stmt[0]),
    'J14-3：冲突更新分支没有同步血缘，重跑映射后来源会停在旧值');
  ok();
}

// J14-4 继承用的子查询必须真的拿到了 batchId 参数（占位符与实参必须对上）。
{
  const exec = executable(obsSource);
  const call = exec.match(/upsertSample\.run\([^)]*\)/);
  assert(call, 'J14-4：未找到 upsertSample 调用');
  const argCount = call[0].split(',').length;
  assert.strictEqual(argCount, 5,
    `J14-4：upsertSample 需要 5 个实参（4 个列值 + 1 个用于继承血缘的 batchId），实际 ${argCount} 个`);
  ok();
}

// J14-5 写出的值必须在渲染层已登记的枚举域里，否则界面显示裸英文码。
{
  const value = executable(receiptSource).match(/export const IMPORT_DATA_ORIGIN = '(\w+)'/)[1];
  const enumBlock = labelsSource.match(/dataOrigin:\s*\{([\s\S]*?)\},/);
  assert(enumBlock, 'J14-5 夹具：未找到 dataOrigin 枚举');
  assert(new RegExp('\\b' + value + '\\s*:').test(enumBlock[1]),
    `J14-5：${value} 没有在 human-labels.js 的 dataOrigin 枚举里登记，界面会显示裸英文码`);
  ok();
}

/**
 * canonical 三表的 DDL **从 v066 迁移里现抽**，不在本门自带副本——
 * 手抄的夹具会和产品表结构慢慢分家（本轮就因为手抄漏了 existing_batch 列当场报错）。
 * 抽不到即断言失败，绝不退化成"跳过本组"的假绿。
 */
function canonicalDdl() {
  const src = fs.readFileSync(path.join(root, 'src', 'main', 'migrations', 'v066.ts'), 'utf8');
  const wanted = [
    'historian_observations', 'historian_observation_sources', 'historian_observation_conflicts',
  ];
  const out = [];
  for (const table of wanted) {
    const m = src.match(new RegExp('CREATE TABLE ' + table + ' \\([\\s\\S]*?\\n    \\)'));
    assert(m, `J14 夹具：无法从 v066.ts 抽取 ${table} 的建表语句`);
    out.push(m[0] + ';');
  }
  return out.join('\n');
}

/** 回执与样本两表：本门只用到血缘相关列，显式写出以便一眼看清被测面。 */
const SIDE_TABLES = `
  CREATE TABLE historian_import_batches (
    batch_id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT, file_sha256 TEXT,
    data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING'
  );
  CREATE TABLE historian_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, field_code TEXT NOT NULL,
    sampled_at TEXT NOT NULL, value REAL NOT NULL,
    data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING',
    UNIQUE(field_code, sampled_at)
  );
`;

function originHarness() {
  const db = new Database(':memory:');
  db.exec(SIDE_TABLES + canonicalDdl());
  return db;
}
// ════ 运行时：真实 SQLite 上验证继承确实生效 ═══════════════════════════════

// J14-6 批次写什么，样本就继承什么；批次缺失时退回默认值而不是报错。
{
  const { ingestObservations } = require(path.join(root, 'dist', 'services', 'observation-ingestion-service'));
  const db = originHarness();
  const mk = (origin) => Number(db.prepare(
    "INSERT INTO historian_import_batches (file_name, file_sha256, data_origin) VALUES ('f','s'||?,?)",
  ).run(String(Math.random()), origin).lastInsertRowid);

  const imported = mk('IMPORTED');
  ingestObservations(db, imported, [{ fieldCode: 'temp_a', sampledAt: '2026-06-01T00:00:00', value: 1 }]);
  const row = db.prepare("SELECT data_origin FROM historian_samples WHERE field_code='temp_a'").get();
  assert.strictEqual(row.data_origin, 'IMPORTED',
    `J14-6：样本没有继承回执的血缘来源，实际为 ${row.data_origin}`);

  const demo = mk('SYNTHETIC_DEMO');
  ingestObservations(db, demo, [{ fieldCode: 'temp_b', sampledAt: '2026-06-01T00:00:00', value: 2 }]);
  assert.strictEqual(
    db.prepare("SELECT data_origin FROM historian_samples WHERE field_code='temp_b'").get().data_origin,
    'SYNTHETIC_DEMO',
    'J14-6：继承必须如实照搬回执的值，不得写死成 IMPORTED');

  db.close();
  ok();
}

// J14-7 反向保证：不得把所有行一律标成 IMPORTED（那只是换了一种说谎）。
{
  const { ingestObservations } = require(path.join(root, 'dist', 'services', 'observation-ingestion-service'));
  const db = originHarness();
  // 老库形态：批次行本身就是 LEGACY_EXISTING（没有明确来源）
  const legacy = Number(db.prepare(
    "INSERT INTO historian_import_batches (file_name, file_sha256) VALUES ('old','sha-old')",
  ).run().lastInsertRowid);
  ingestObservations(db, legacy, [{ fieldCode: 'temp_c', sampledAt: '2026-06-01T00:00:00', value: 3 }]);
  assert.strictEqual(
    db.prepare("SELECT data_origin FROM historian_samples WHERE field_code='temp_c'").get().data_origin,
    'LEGACY_EXISTING',
    'J14-7：来源确实不明的行必须保持 LEGACY_EXISTING——把它们也说成"导入数据"只是换了个方向说谎');
  db.close();
  ok();
}

// J14-8 稳态窗的血缘同样必须从回执继承。
//       稳态窗是从样本派生的二级产物，样本标 IMPORTED 而窗标「来源不明」，
//       会让下游（训练样本池、分析任务）拿到一个自相矛盾的血缘链。
{
  const exec = executable(historianSource);
  const stmt = exec.match(/INSERT INTO steady_state_windows[\s\S]*?`\);/);
  assert(stmt, 'J14-8：未找到稳态窗 INSERT');
  assert(/data_origin/.test(stmt[0]), 'J14-8：稳态窗 INSERT 没有写 data_origin');
  assert(/SELECT data_origin FROM historian_import_batches WHERE batch_id = \?/.test(stmt[0]),
    'J14-8：稳态窗的血缘没有从回执继承');
  assert(!/'IMPORTED'/.test(stmt[0]),
    'J14-8：稳态窗 INSERT 里出现了写死的来源字面量——与 J14-3 同一理由，抄一份迟早分家');
  ok();
}

// H1：三个绕过 canonical observation 投影的文件写入方也必须从所属回执继承来源。
for (const [label, source] of [
  ['LIMS 化验导入', limsImportSource],
  ['实验室报表回录', labReportSource],
  ['映射回填', mappingRevisionSource],
]) {
  const exec = executable(source);
  const insert = exec.match(/INSERT(?: OR IGNORE)? INTO historian_samples[\s\S]*?(?:VALUES|SELECT)[\s\S]*?`/);
  assert(insert && /data_origin/.test(insert[0]), `H1：${label} 的 historian_samples 投影未写 data_origin`);
  assert(/SELECT data_origin FROM historian_import_batches WHERE batch_id\s*=\s*\?/.test(insert[0]),
    `H1：${label} 的样本来源未从所属导入回执继承`);
  ok();
}

// H1：映射回填运行时必须同样继承来源，而不是只靠源码形状断言。
{
  const { MappingRevisionRepository } = require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
  const db = originHarness();
  const batchId = Number(db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,data_origin)
    VALUES ('backfill.csv',?,'IMPORTED')`).run('b'.repeat(64)).lastInsertRowid);
  const repository = new MappingRevisionRepository(db);
  repository.insertSample({ batch_id: batchId, field_code: 'backfill_temp', sampled_at: '2026-06-02T00:00:00', value: 22 });
  const sample = db.prepare('SELECT data_origin FROM historian_samples WHERE field_code=?').get('backfill_temp');
  assert.strictEqual(sample.data_origin, 'IMPORTED', 'H1：映射回填必须沿用原导入回执来源');
  db.close();
  ok();
}

console.log(`TC67-J14/H1 通过：${passed}/12`);
