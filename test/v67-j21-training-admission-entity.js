'use strict';

/*
 * V6.7 J21 / J22 · 正式训练准入的可达性门（TC67-J21-ADMISSION-ENTITY-SCOPE）
 *
 * ── 现场（首客真机，三侧齐全）────────────────────────────────────────────
 * 13912 个样本点导入完成、质量门跑过、145 个实体逐条有等级、数据质量看板正常显示，
 * 点「确认为训练样本」得到的是：
 *   界面  「数据尚未过质量门（无评估记录），正式训练前须先完成数据质量评估」
 *   审计  TRAINING_RUN_BLOCKED · decision=RESEARCH_ONLY · grade=UNASSESSED
 *   数据  data_quality_assessments 里 entity_type='field_series' 的行数 = 0
 *
 * 两个独立缺陷叠在一起，结果是**正式训练在真实客户环境里永久不可达**：
 *
 * J21 实体口径分家：生产导入链把 H1 评估落成 `import_receipt_field` / `<回执>#<字段>`，
 *     而准入只查 `field_series` / `<字段>`。全仓库没有任何生产路径写过后者——
 *     唯一写它的是合成语料生成器（seed-factory 的 ensureTrainingQualityAssessments）。
 *     **随包语料把门喂饱了，于是这条缺陷从来没人撞见过。**
 *
 * J22 等级是死快照：定级规则是"有 critical→D／有 major→C"，而真实 DCS 数据必然有
 *     MAD 突跳（工况切换、开停车）⇒ 必然 major ⇒ 必然 C；C 既不能正式训练，
 *     也不在"可专家批准"之列（只有 B 可批准）。而 `data_quality_events` 的
 *     `resolved/resolved_by/resolved_at` 三列虽然有「标记已处理」入口，
 *     **处理完对准入零影响**——全仓没有任何重评入口。走进去就出不来。
 *
 * ── 守什么（能力，不是实现）──────────────────────────────────────────────
 * ① 走过生产导入链、质量门评过的数据，准入必须认得出等级（不得再报"未评估"）；
 * ② 但没评过的字段必须继续是 UNASSESSED（修法不是把找不到当放行）；
 * ③ 本数据集没用到的回执，其坏等级不得牵连（评的是这份数据，不是这个字段的一生）；
 * ④ 处理掉质量例外后，准入等级必须随之改善（否则客户没有任何出路）；
 * ⑤ 但未处理的 critical 必须继续 D 级全禁（处理是人工判断，不是自动放行）。
 */

const assert = require('assert');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const Module = require('module');

const root = path.resolve(__dirname, '..');

const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => root } };
  }
  return _origLoad.apply(this, arguments);
};

const {
  evaluateTrainingAdmission,
} = require(path.join(root, 'dist', 'services', 'training-admission-service'));
const {
  assessableEntitiesForFeatureKeys,
  importReceiptIdsForTask,
} = require(path.join(root, 'dist', 'services', 'formal-training-run-service'));
const {
  resolveQualityEvents,
} = require(path.join(root, 'dist', 'services', 'data-quality-event-service'));
const {
  getQualityDashboard,
} = require(path.join(root, 'dist', 'services', 'training-admission-service'));

let passed = 0;
const ok = () => { passed += 1; };

const FIELDS = ['fcc_rxn_temp', 'fcc_riser_outlet_temp', 'fcc_cat_to_oil'];

function database() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY, field_name TEXT, field_category TEXT,
      unit TEXT, lag_minutes INTEGER DEFAULT 0, process_code TEXT, test_method TEXT, precision_abs REAL);
    CREATE TABLE data_quality_assessments (
      id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, batch_id TEXT,
      grade TEXT NOT NULL, completeness_score REAL, consistency_score REAL, range_score REAL,
      timing_score REAL, balance_score REAL, overall_score REAL, gate_status TEXT,
      rule_version TEXT, assessed_at TEXT NOT NULL, assessed_by TEXT);
    CREATE TABLE data_quality_events (
      id TEXT PRIMARY KEY, assessment_id TEXT, batch_id TEXT, field_code TEXT,
      event_type TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0, resolved_by TEXT, resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE model_training_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, process_code TEXT, source_type TEXT,
      source_reference TEXT, dataset_snapshot_json TEXT, dataset_sha256 TEXT,
      status TEXT, created_by_name TEXT, created_at TEXT,
      reviewed_by TEXT, reviewed_at TEXT, review_note TEXT);
  `);
  for (const field of FIELDS) {
    db.prepare('INSERT INTO field_dictionary (field_code, field_name, field_category, process_code) VALUES (?,?,?,?)')
      .run(field, field, 'process', 'fcc');
  }
  return db;
}

/** 按**生产导入链的落库口径**写一条质量评估 + 若干例外。 */
function assess(db, receiptId, field, grade, events) {
  const id = `qa-${receiptId}-${field}`;
  db.prepare(`INSERT INTO data_quality_assessments
    (id, entity_type, entity_id, batch_id, grade, overall_score, gate_status, rule_version, assessed_at, assessed_by)
    VALUES (?, 'import_receipt_field', ?, NULL, ?, 0.95, ?, 'H2-v1', ?, '系统')`)
    .run(id, `${receiptId}#${field}`, grade,
      grade === 'D' ? 'BLOCKED' : (grade === 'C' ? 'RESTRICTED' : (grade === 'B' ? 'WARN' : 'PASS')),
      '2026-09-13T09:15:42.788Z');
  (events || []).forEach((event, index) => {
    db.prepare(`INSERT INTO data_quality_events
      (id, assessment_id, field_code, event_type, severity, message, resolved, created_at)
      VALUES (?,?,?,?,?,?,0,?)`)
      .run(`${id}-e${index}`, id, field, event.type, event.severity, event.message,
        '2026-09-13T09:15:42.788Z');
  });
  return id;
}

const admissionFor = (db, entities, purpose) => evaluateTrainingAdmission(db, {
  processCode: 'fcc', purpose: purpose || 'FORMAL', entities,
});

// ── ① 走过生产导入链的数据，准入必须认得出等级 ────────────────────────────
{
  const db = database();
  for (const field of FIELDS) assess(db, 5, field, 'B', [{ type: 'unit_missing', severity: 'minor', message: '单位缺失' }]);
  const entities = assessableEntitiesForFeatureKeys(db, [...FIELDS, 'fcc_rxn_temp__std', 'regime_index'], [5]);
  assert(entities.length >= FIELDS.length,
    `按回执解析出的实体只有 ${entities.length} 个（应 >= ${FIELDS.length}），本段会变成恒真断言`);
  assert(entities.every(e => e.entityType === 'import_receipt_field'),
    `质量门落的是 import_receipt_field，准入却去查 ${entities.map(e => e.entityType).join('/')}`);
  const admission = admissionFor(db, entities);
  assert.notStrictEqual(admission.grade, 'UNASSESSED',
    '质量门评过的数据仍被判为"未评估"——界面会让用户去做他已经做过的事');
  assert.strictEqual(admission.grade, 'B');
  assert.strictEqual(admission.decision, 'PENDING_APPROVAL', 'B 级正式训练应为"专家批准后放行"');
  db.close();
  ok();
}

// ── ② 没评过的字段必须继续是未评估（修法不是把找不到当放行）───────────────
{
  const db = database();
  assess(db, 5, FIELDS[0], 'A', []);
  const entities = assessableEntitiesForFeatureKeys(db, FIELDS, [5]);
  const missing = entities.filter(e => e.entityType === 'field_series');
  assert.strictEqual(missing.length, FIELDS.length - 1,
    '没有评估记录的字段必须退回 field_series 并保持未评估，不得凭空补一个等级');
  const admission = admissionFor(db, entities);
  assert.strictEqual(admission.grade, 'UNASSESSED', '只要有字段没评过，整份数据集就不能正式训练');
  assert.strictEqual(admission.allowed, false);
  assert(admission.unassessedCount >= 1);
  db.close();
  ok();
}

// ── ③ 本数据集没用到的回执，其坏等级不得牵连 ─────────────────────────────
{
  const db = database();
  for (const field of FIELDS) {
    assess(db, 2, field, 'D', [{ type: 'range_violation', severity: 'critical', message: '越过物理极值' }]);
    assess(db, 5, field, 'A', []);
  }
  const entities = assessableEntitiesForFeatureKeys(db, FIELDS, [5]);
  assert(entities.every(e => e.entityId.startsWith('5#')),
    `数据集只用了回执 5，却把 ${entities.map(e => e.entityId).join('、')} 也算了进来`);
  const admission = admissionFor(db, entities);
  assert.strictEqual(admission.grade, 'A',
    '另一份回执里的 D 级数据把本数据集拖垮了——评的应该是这份数据，不是这个字段的一生');
  assert.strictEqual(admission.allowed, true);
  db.close();
  ok();
}

// ── ④ 处理掉质量例外后，准入等级必须随之改善 ─────────────────────────────
{
  const db = database();
  const ids = [];
  for (const field of FIELDS) {
    assess(db, 5, field, 'C', [{ type: 'detector_mad_outlier', severity: 'major', message: '5 点稳健离群' }]);
    ids.push(`qa-5-${field}-e0`);
  }
  const entities = assessableEntitiesForFeatureKeys(db, FIELDS, [5]);
  const before = admissionFor(db, entities);
  assert.strictEqual(before.grade, 'C', '未处理的 major 例外必须仍判 C');
  assert.strictEqual(before.allowed, false, 'C 级不得正式训练');
  assert.strictEqual(before.decision, 'RESEARCH_ONLY');
  assert(before.blockers.length >= 1, '阻断时必须给出逐条例外，否则用户不知道该处理什么');

  const result = resolveQualityEvents(db, { eventIds: ids, resolvedBy: '李工' });
  assert.strictEqual(result.resolved, ids.length);
  const after = admissionFor(db, entities);
  assert.strictEqual(after.grade, 'A',
    '例外都处理完了，准入等级却没变——客户把能做的都做完仍然训不了，等于死路');
  assert.strictEqual(after.allowed, true, '处理完阻断级例外后必须可以正式训练');
  assert.strictEqual(after.entities[0].storedGrade, 'C', '评估快照的原等级必须原样保留可对照');
  db.close();
  ok();
}

// ── ⑤ 未处理的 critical 必须继续 D 级全禁 ────────────────────────────────
{
  const db = database();
  for (const field of FIELDS) {
    assess(db, 5, field, 'D', [
      { type: 'range_violation', severity: 'critical', message: '越过绝对物理极值 [400,560]（如 581）' },
      { type: 'detector_mad_outlier', severity: 'major', message: '5 点稳健离群' },
    ]);
  }
  const entities = assessableEntitiesForFeatureKeys(db, FIELDS, [5]);
  const admission = admissionFor(db, entities);
  assert.strictEqual(admission.grade, 'D', '未处理的 critical 例外必须判 D');
  assert.strictEqual(admission.allowed, false);
  assert.strictEqual(admissionFor(db, entities, 'RESEARCH').allowed, false,
    'D 级连研发训练都不许（"全面禁止"就是全面）');

  // 只处理 major、留着 critical：仍必须 D
  const majorIds = FIELDS.map(field => `qa-5-${field}-e1`);
  resolveQualityEvents(db, { eventIds: majorIds, resolvedBy: '李工' });
  assert.strictEqual(admissionFor(db, entities).grade, 'D',
    '只处理了 major 就放行到 C 是错的——critical 还在，必须继续全禁');
  db.close();
  ok();
}

// ── ⑥ 不传回执时保持旧口径（兼容随包语料库，不为过门而放宽）───────────────
{
  const db = database();
  for (const field of FIELDS) assess(db, 5, field, 'A', []);
  const entities = assessableEntitiesForFeatureKeys(db, FIELDS);
  assert(entities.every(e => e.entityType === 'field_series'),
    '未声明来源回执时必须保持 field_series 口径（合成语料库按这个口径落评估）');
  assert.strictEqual(admissionFor(db, entities).grade, 'UNASSESSED',
    '无法定位来源回执的数据集仍应 fail-closed');
  db.close();
  ok();
}

// ── ⑦ 质量看板：带工艺范围时必须认得出生产链的实体形态（J27）─────────────────
// 这一条是 J21 的第二个面：同样是"实体 id 口径分家"，只不过发作在看板的工艺过滤上。
// 生产导入链落的 entity_id 是 `<回执>#<字段>`，而看板按 `entity_id = field_code` 连字典，
// 于是**只要选了工艺范围，整块看板就空**——首客真机实测「判定依据 0 个实体」「尚无数据质量评估记录」，
// 而同一个库里躺着 145 条评估。
{
  const db = database();
  for (const field of FIELDS) {
    assess(db, 5, field, 'B', [{ type: 'unit_missing', severity: 'minor', message: '单位缺失' }]);
  }
  const scoped = getQualityDashboard(db, { processCode: 'fcc' });
  const unscoped = getQualityDashboard(db, { processCode: null });
  assert.strictEqual(unscoped.assessedEntities, FIELDS.length,
    '不带工艺范围时就统计不到评估，说明夹具没建对，本段会变成恒真断言');
  assert.strictEqual(scoped.assessedEntities, FIELDS.length,
    `带上工艺范围后只统计到 ${scoped.assessedEntities} 个实体（应 ${FIELDS.length}）——`
    + '生产导入链落的 `<回执>#<字段>` 实体被工艺过滤整类丢掉，看板会一片空白');
  assert.strictEqual(scoped.gradeDistribution.B, FIELDS.length, '等级分布同样不得因工艺过滤而清零');
  db.close();
  ok();
}

// ── ⑧ 工艺过滤仍要真的起作用（不许为了不丢数据而把过滤关掉）───────────────────
{
  const db = database();
  db.prepare('INSERT INTO field_dictionary (field_code, field_name, field_category, process_code) VALUES (?,?,?,?)')
    .run('alk_reactor_temp', '烷基化反应温度', 'process', 'alkylation');
  assess(db, 9, 'alk_reactor_temp', 'A', []);
  for (const field of FIELDS) assess(db, 5, field, 'A', []);
  const fcc = getQualityDashboard(db, { processCode: 'fcc' });
  assert.strictEqual(fcc.assessedEntities, FIELDS.length,
    '工艺过滤必须仍然只统计本工艺；把别的工艺也算进来等于过滤形同虚设');
  const alk = getQualityDashboard(db, { processCode: 'alkylation' });
  assert.strictEqual(alk.assessedEntities, 1, '另一个工艺应各算各的');
  db.close();
  ok();
}

// ── ⑨ J22 的重算只能"处理例外把等级变好"，不许在没有例外时凭空判 A ──────────────
// 缺陷背景（2026-09-14 被 v60-external-review-b2 当场抓出）：J22 按**未解决**例外重算等级，
// 第一版对"这份评估根本没有任何例外行"也照算——没有未解决的 ⇒ 判 A。
// 可 B/C 也可能是本函数看不见的判据打的（完整率、时标连续性…），于是一份 B 级快照
// 会被悄悄软化成 A，**绕过专家批准直接进正式训练**。注释当时写着"不允许把等级变差"，
// 代码却在反方向上凭空变好了。
{
  const db = database();
  for (const field of FIELDS) assess(db, 5, field, 'B', []);   // B 级快照，零例外行
  const entities = assessableEntitiesForFeatureKeys(db, [...FIELDS], [5]);
  const verdict = admissionFor(db, entities);
  assert.strictEqual(verdict.grade, 'B',
    '评估没有任何例外行时必须原样采信快照等级——没有例外可处理，就没有可重算的东西；判成 A 等于凭空放宽，B 级数据会绕过专家批准');
  assert.notStrictEqual(verdict.decision, 'ALLOW',
    'B 级未获批准前不得直接放行正式训练');

  // 反方向仍必须成立：确有例外、且都被人处理掉了 ⇒ 等级才允许变好（J22 的本意）。
  const db2 = database();
  const ids = FIELDS.map(field => assess(db2, 5, field, 'C',
    [{ type: 'mad_jump', severity: 'major', message: '工况切换突跳' }]));
  // assess() 给每条例外的 id 形如 <评估id>-e<下标>；这里每个评估各一条 major。
  resolveQualityEvents(db2, { eventIds: ids.map(id => id + '-e0'), resolvedBy: '李工' });
  const after = admissionFor(db2, assessableEntitiesForFeatureKeys(db2, [...FIELDS], [5]));
  assert.notStrictEqual(after.grade, 'C',
    '例外被人工处理后等级必须能变好，否则真实 DCS 数据永远出不去 C（J22 修的正是这条死路）');
  db.close(); db2.close();
  ok();
}

// ── ⑩ Z1 D1 装机实测：文件导入建 / 挂的任务（不绑生产批次）必须认得出来源回执 ────────────
// V6.8 R2 把导入改为批次事后关联，任务与回执的关联记在 task_import_handoff_links；样本装配原先只走
// 「生产批次 → 血缘 → 回执」，这类任务回执恒空 ⇒ 实体退回 field_series ⇒ 等级恒「未评估」。
// 回退 importReceiptIdsForTask 的交接表分支，本段即红在「交接关联的回执必须被认出」。
{
  const db = database();
  db.exec(`CREATE TABLE task_import_handoff_links (id TEXT PRIMARY KEY, batch_id INTEGER NOT NULL, task_id INTEGER NOT NULL)`);
  db.prepare("INSERT INTO task_import_handoff_links (id, batch_id, task_id) VALUES ('h1', 5, 7), ('h2', 5, 7)").run();
  for (const field of FIELDS) assess(db, 5, field, 'A', []);
  const receipts = importReceiptIdsForTask(db, 7, []);
  assert.deepStrictEqual(receipts, [5], '交接关联的回执必须被认出（且去重）');
  const verdict = admissionFor(db, assessableEntitiesForFeatureKeys(db, [...FIELDS], receipts));
  assert.notStrictEqual(verdict.grade, 'UNASSESSED', '文件导入任务的数据已逐字段评估，准入不得再报「未评估」');
  assert.strictEqual(verdict.grade, 'A');
  assert.deepStrictEqual(importReceiptIdsForTask(db, 8, []), [], '没有关联的任务不得凭空冒出回执（仍 fail-closed 为未评估）');
  assert.deepStrictEqual(importReceiptIdsForTask(db, 7, [3]), [3, 5], '批次血缘推出的回执与交接关联的回执须合并');
  db.close();
  ok();
}

console.log(`v67-j21-training-admission-entity: ${passed}/10 passed`);
// V6.7 J79：只打印「N/9」而不检查 N，等于允许"少跑几项也算过"。
// assert 抛出时 node 会非零退出，但**用例被跳过 / 提前 return / 分支没走到**时
// 这里曾经是静默通过的——那正是「夹具没逼出的路径」那类恒真。
if (passed !== 10) {
  console.error(`v67-j21-training-admission-entity: 期望 10 项，实到 ${passed} —— 有用例没有执行`);
  process.exitCode = 1;
}
