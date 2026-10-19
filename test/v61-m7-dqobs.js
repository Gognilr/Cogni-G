'use strict';

/* V6.1 M7 · 质量门与观测版本接线专项（TC61-DQOBS-001～015）。
 *
 * 覆盖四条主线：
 *   A. 观测与回执解耦（canonical observation + 多来源 + 冲突版本）
 *   B. H1 质量门接入导入主链
 *   C. 按工艺必需稳态键（缺键 INSUFFICIENT_DATA）
 *   D. 批次质量取受控范围最差等级
 *
 * 防假绿纪律（本轮重写的首要理由）：首轮专项 10/10 全绿，但
 *   ① 006/007/008 把批次质量聚合 SQL **抄了一份到测试文件里**对手工插入的行执行，
 *      服务层那份被删光也照样通过——自证同义反复，零判别力；
 *   ② 「H1 接入导入主链」整条主线唯一的证据是一句 `assert(/runImportQualityAssessment/)`
 *      源码正则，于是导入侧评估写的 batch_id 恒为 NULL、与批次聚合完全不连通这件事
 *      一路绿灯通过；
 *   ③ 010 的夹具绕过正式摄入写入存储，恰好违反本服务自己定的
 *      「调用方不得直接写投影表」不变式，测试库从头就两表不同步而无人察觉。
 * 因此本文件的硬规矩：**质量聚合一律经 batch-quality-summary 真模块，
 * 导入侧一律经真实 importFile()，观测一律经 ingestObservations()。**
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const PROFILE_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_NAME = 'M7 接线测试员';
const ACTOR_USER_ID = 7;

app.whenReady().then(main).then(() => {
  console.log('\nV6.1 M7 专项 TC61-DQOBS-001～015 全部通过');
  app.exit(0);
}).catch(error => {
  console.error('M7 专项失败:', error);
  app.exit(1);
});

function writeCsv(dir, name, rows) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, rows.join('\n'), 'utf8');
  return p;
}

function buildPlan(fieldCode) {
  return {
    local_only: true,
    header_fingerprint_sha256: 'c'.repeat(64),
    source_profile: {
      profile_id: PROFILE_ID, version: 1, process_code: 'PROC-M7',
      source_system_code: 'DCS-M7', source_system_name: 'M7 测试 DCS',
      current_mapping_revision: 0, header_fingerprint_sha256: 'c'.repeat(64),
    },
    source_profile_candidates: [],
    controlled_template: null,
    decisions: [{
      raw_tag: 'T1', source_unit: null, method: 'APPROVED_PROFILE_EXACT',
      reason: { code: 'APPROVED_PROFILE_EXACT', message: '已审批精确映射' },
      evidence: [], candidates: [], disposition: 'AUTO_APPLY',
      applied_mapping: {
        field_code: fieldCode, scale_factor: 1, offset_value: 0,
        source_unit: null, target_unit: null,
        profile_id: PROFILE_ID, profile_version: 1, mapping_revision: 0,
        template_id: null, template_version: null,
      },
    }],
    summary: { total: 1, auto_apply: 1, needs_confirmation: 0, blocked: 0, disposition: 'AUTO_APPLY' },
  };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m7-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'm7.db'));
  const db = database.getDatabase();

  // ── 静态契约断言（源码级，只作行为用例的补充，不替代行为用例）──────────────
  const importSrc = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
  assert(!/INSERT OR IGNORE INTO historian_samples/i.test(importSrc),
    'M7：导入主链不得再用 INSERT OR IGNORE 吞观测冲突');
  const rawSrc = fs.readFileSync(path.join(root, 'src', 'services', 'historian-raw-layer.ts'), 'utf8');
  const compactWriterSrc = fs.readFileSync(path.join(root, 'src', 'services', 'historian-compact-observation-writer.ts'), 'utf8');
  assert(/deriveReceiptFields/.test(importSrc) && /ingestObservations/.test(rawSrc) && /export function ingestObservations/.test(compactWriterSrc),
    'M7：导入主链必须经原值推导和 compact canonical writer 写观测');
  // B5 有界内存门：暂存样本必须分页取出，常驻行数封顶。
  // 对整张暂存表 .all() 会一次物化 50 万行；.iterate() 则会与同连接的写入互斥。
  assert(/WHERE col = \? AND rowid > \? ORDER BY rowid LIMIT \$\{STAGE_PAGE_ROWS\}/.test(importSrc),
    'M7：导入提交阶段必须按 rowid 分页读暂存样本，不得全量物化（B5 内存门）');
  assert(!/FROM \$\{attachment\}\.samples`\s*\)\s*\.all\(\)/.test(importSrc),
    'M7：不得对整张暂存样本表 .all()');
  assert(/is_steady_required/.test(importSrc), 'M7：稳态检测必须读按工艺必需键');
  assert(/insufficient_data/.test(importSrc), 'M7：缺必需键必须生成 insufficient_data 状态');

  // 迁移已按版本拆到 src/main/migrations/vNNN.ts。除了查 v66 模块本身，还要查 registry
  // 真的装了它——只查模块存在会漏掉"文件建了但没进登记表"，那种情况迁移根本不会跑。
  const migSrc = fs.readFileSync(path.join(root, 'src', 'main', 'migrations', 'v066.ts'), 'utf8');
  assert(/migrateV66ObservationDecoupling/.test(migSrc), 'M7：v66 迁移必须登记');
  assert(/is_steady_required/.test(migSrc), 'M7：按工艺必需稳态键列必须建立');
  const g11MigSrc = fs.readFileSync(path.join(root, 'src', 'main', 'migrations', 'v117.ts'), 'utf8');
  assert(/migrateV117ObservationContributions/.test(g11MigSrc), 'M7：G11贡献事实迁移必须存在');
  const registrySrc = fs.readFileSync(path.join(root, 'src', 'main', 'migrations', 'registry.ts'), 'utf8');
  assert(/^\s*v066,$/m.test(registrySrc), 'M7：v66 未装进迁移登记表');

  const { ingestObservations, resolveObservationConflict } = require(
    path.join(root, 'dist', 'services', 'observation-ingestion-service'));
  const createReader = require(path.join(root, 'dist', 'services', 'authorized-historian-reader')).createProcessHistorianReader;
  const { computeBatchQualitySummary, UNASSESSED } = require(
    path.join(root, 'dist', 'services', 'batch-quality-summary'));
  const { HistorianImportService, historianImportService } = require(
    path.join(root, 'dist', 'services', 'historian-import-service'));
  const { batchAssemblyService } = require(path.join(root, 'dist', 'services', 'batch-assembly-service'));
  function canonical(fieldCode, sampledAt, processCode='P1') {
    return createReader(db,{processCode,purpose:'display'}).readFieldSeries({fieldCode,start:sampledAt,end:sampledAt,pageSize:10}).points[0] || null;
  }
  function canonicalRange(fieldCode,start,end,processCode='P1') {
    return createReader(db,{processCode,purpose:'display'}).readFieldSeries({fieldCode,start,end,pageSize:100}).points;
  }
  function bindReceipt(batchId) {
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)")
      .run(batchId,now);
  }

  // ── 夹具：回执 + 字段 ────────────────────────────────────────────────────
  const now = '2026-07-31T00:00:00.000Z';
  db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES ('P1','M7 测试工艺')`).run();
  db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, imported_at,process_code,data_origin)
    VALUES ('a.csv', 'sha-a', ?,'P1','IMPORTED')`).run(now);
  db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, imported_at,process_code,data_origin)
    VALUES ('b.csv', 'sha-b', ?,'P1','IMPORTED')`).run(now);
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, process_code, is_steady_key, is_steady_required)
    VALUES ('T101', '温度1', 'P1', 1, 1)`).run();
  const batchA = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('sha-a').batch_id;
  const batchB = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('sha-b').batch_id;
  bindReceipt(batchA); bindReceipt(batchB);

  // ── TC61-DQOBS-001：同键同值复用 canonical 并追加来源 ────────────────────
  const r1 = ingestObservations(db, batchA, [{ fieldCode: 'T101', sampledAt: '2026-07-01T08:00:00', value: 100 }]);
  assert.strictEqual(r1.created, 1, '001: 首次写入应新建 canonical');
  assert.strictEqual(r1.created + r1.reused + r1.conflicts + r1.rejected, 1, '001: 每条有效输入只能落入一个结果类别');
  const r2 = ingestObservations(db, batchB, [{ fieldCode: 'T101', sampledAt: '2026-07-01T08:00:00', value: 100 }]);
  assert.strictEqual(r2.reused, 1, '001: 同键同值应复用 canonical');
  assert.strictEqual(r2.created + r2.reused + r2.conflicts + r2.rejected, 1, '001: 同值来源输入不可重复计数');
  assert.strictEqual(r2.conflicts, 0, '001: 同键同值不应产生冲突');
  assert.strictEqual(canonical('T101', '2026-07-01T08:00:00').sources.length, 2,
    '001: 两个回执都应登记来源关系');
  console.log('TC61-DQOBS-001 通过：同键同值复用 canonical 并追加来源');

  // ── TC61-DQOBS-002：同键异值进冲突队列，canonical 不被静默改写；重复入队去重 ──
  const r3 = ingestObservations(db, batchB, [{ fieldCode: 'T101', sampledAt: '2026-07-01T08:00:00', value: 105 }]);
  assert.strictEqual(r3.conflicts, 1, '002: 同键异值应进冲突队列');
  assert.strictEqual(r3.created + r3.reused + r3.conflicts + r3.rejected, 1, '002: 异值输入只能计为冲突');
  // 回灌可对同一批暂存行反复重跑；同一件事不得把裁决队列刷成成百上千条。
  ingestObservations(db, batchB, [{ fieldCode: 'T101', sampledAt: '2026-07-01T08:00:00', value: 105 }]);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM historian_observation_conflicts WHERE status='OPEN'").get().n, 1,
    '002: 同一 (字段,时刻,新值,来源) 的未裁决冲突只应有一条');
  const conflict = db.prepare('SELECT * FROM historian_observation_conflicts WHERE status = ?').get('OPEN');
  assert.strictEqual(conflict.existing_value, 100, '002: 冲突记录应保留原值');
  assert.strictEqual(conflict.incoming_value, 105, '002: 冲突记录应保留新值');
  assert.strictEqual(
    canonical('T101', '2026-07-01T08:00:00').value, 100,
    '002: canonical 值不应被静默改写');
  console.log('TC61-DQOBS-002 通过：同键异值进冲突队列并去重，canonical 不被静默改写');

  // ── TC61-DQOBS-003：REPLACE 同步 canonical/投影、摘除旧来源、写审计 ──────
  resolveObservationConflict(db, conflict.conflict_id, 'RESOLVED_REPLACE', 'admin', '新值为准');
  assert.strictEqual(
    canonical('T101', '2026-07-01T08:00:00').value, 105, '003: REPLACE 后 canonical 应更新');
  // 只提供过旧值的回执必须摘除来源：留着等于让它为一个从未上报过的值背书，血缘成伪证。
  const srcBatches = canonical('T101', '2026-07-01T08:00:00').sources.map(source=>source.receiptId);
  assert.ok(!srcBatches.includes(batchA), '003: 只提供过旧值的回执必须从来源中摘除');
  assert.ok(srcBatches.includes(batchB), '003: 新值来源必须登记');
  // 裁定 20：人工改写测量事实必须留痕。
  const auditRow = db.prepare(`SELECT * FROM audit_logs
    WHERE action_code='OBSERVATION_CONFLICT_RESOLVED' AND action_target_id=?`).get(conflict.conflict_id);
  assert.ok(auditRow, '003: 冲突裁决必须写审计');
  assert.strictEqual(auditRow.operator_name, 'admin', '003: 审计必须记录裁决人');
  assert.ok(JSON.parse(auditRow.detail_json).incoming_value === 105, '003: 审计详情应含改写后的值');
  console.log('TC61-DQOBS-003 通过：REPLACE 同步 canonical/投影、摘除旧来源、写审计');

  // ── TC61-DQOBS-004：重复裁决与空裁决人被拒绝 ────────────────────────────
  assert.throws(() => resolveObservationConflict(db, conflict.conflict_id, 'RESOLVED_KEEP', 'admin'),
    /已裁决/, '004: 重复裁决应被拒绝');
  const c2 = ingestObservations(db, batchA, [{ fieldCode: 'T101', sampledAt: '2026-07-01T08:00:00', value: 111 }]);
  assert.strictEqual(c2.conflicts, 1, '004: 应能再产生一条待裁决冲突');
  const open2 = db.prepare("SELECT conflict_id FROM historian_observation_conflicts WHERE status='OPEN'").get();
  assert.throws(() => resolveObservationConflict(db, open2.conflict_id, 'RESOLVED_KEEP', '   '),
    /裁决人/, '004: 空裁决人应被拒绝');
  resolveObservationConflict(db, open2.conflict_id, 'RESOLVED_KEEP', 'admin', '保留原值');
  console.log('TC61-DQOBS-004 通过：重复裁决与空裁决人被拒绝');

  // ── TC61-DQOBS-005：非有限值显式拒绝入库并如实计数 ──────────────────────
  const r5 = ingestObservations(db, batchA, [
    { fieldCode: 'T101', sampledAt: '2026-07-01T09:00:00', value: NaN },
    { fieldCode: 'T101', sampledAt: '2026-07-01T10:00:00', value: Infinity },
    { fieldCode: 'T101', sampledAt: '2026-07-01T11:00:00', value: 200 },
  ]);
  assert.strictEqual(r5.created, 1, '005: 只有有限值应入库');
  assert.strictEqual(r5.rejected, 2, '005: 被拒条数必须如实上报，不得静默丢弃');
  console.log('TC61-DQOBS-005 通过：非有限值显式拒绝入库并如实计数');

  // ── TC61-DQOBS-006：受控范围最差等级（**调用真模块**，非测试内抄一份 SQL）──
  db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, created_at, updated_at)
    VALUES ('PB1', 'B-001', 'P1', 'process', 'draft', ?, ?)`).run(now, now);
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
    VALUES ('qa1', 'production_batch', 'PB1', 'PB1', 'A', 'PASS', ?)`).run(now);
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
    VALUES ('qa2', 'production_batch_2', 'PB1', 'PB1', 'C', 'RESTRICTED', ?)`).run(now);
  let s6 = computeBatchQualitySummary(db, 'PB1');
  assert.strictEqual(s6.worstGrade, 'C', '006: 批次质量应取最差等级 C');
  assert.strictEqual(s6.assessmentCount, 2, '006: 应聚合两条当前评估');
  console.log('TC61-DQOBS-006 通过：批次质量聚合取受控范围最差等级（经服务层真模块）');

  // ── TC61-DQOBS-007：无评估记 UNASSESSED，且真的阻断确认 ─────────────────
  db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, created_at, updated_at)
    VALUES ('PB2', 'B-002', 'P1', 'process', 'draft', ?, ?)`).run(now, now);
  const s7 = computeBatchQualitySummary(db, 'PB2');
  assert.strictEqual(s7.worstGrade, UNASSESSED, '007: 无评估批次应记 UNASSESSED');
  assert.strictEqual(s7.assessmentCount, 0, '007: 无评估批次计数为 0');
  const pre7 = batchAssemblyService.preflightConfirm('PB2');
  assert.ok(pre7.missing.some(m => m.field === 'quality_gate'),
    '007: 未评估必须经组装服务真实阻断确认，而不只是聚合函数返回 UNASSESSED');
  console.log('TC61-DQOBS-007 通过：无评估记 UNASSESSED 并真实阻断确认');

  // ── TC61-DQOBS-008：未解决 critical 事件进入聚合 ────────────────────────
  db.prepare(`INSERT INTO data_quality_events (id, assessment_id, batch_id, field_code, event_type, severity, message, resolved, created_at)
    VALUES ('ev1', 'qa2', 'PB1', 'T101', 'OUT_OF_RANGE', 'critical', '超量程', 0, ?)`).run(now);
  assert.strictEqual(computeBatchQualitySummary(db, 'PB1').unresolvedCriticalEvents, 1,
    '008: 未解决 critical 事件应被聚合');
  console.log('TC61-DQOBS-008 通过：未解决 critical 事件进入批次质量聚合');

  // ── TC61-DQOBS-009：v66/v117 观测结构校验 ──────────────────────────────
  assert.deepStrictEqual(
    db.prepare('PRAGMA table_info(historian_observations)').all().map(c => c.name),
    ['field_id', 'sampled_second', 'value'], '009: historian_observations 复合键结构');
  assert.deepStrictEqual(
    db.prepare('PRAGMA table_info(historian_observation_sources)').all().map(c => c.name),
    ['field_id', 'sampled_second', 'batch_id'], '009: historian_observation_sources 复合键结构');
  const cftCols = db.prepare('PRAGMA table_info(historian_observation_conflicts)').all().map(c => c.name);
  assert.ok(cftCols.includes('status') && cftCols.includes('existing_value') && cftCols.includes('incoming_value'),
    '009: historian_observation_conflicts 关键列存在');
  assert.deepStrictEqual(db.prepare('PRAGMA table_info(historian_observation_contributions)').all().map(c => c.name),
    ['field_id', 'sampled_second', 'batch_id', 'candidate_value'], '009: G11贡献事实复合键结构');
  assert.deepStrictEqual(db.prepare('PRAGMA foreign_key_list(historian_observation_conflicts)').all(), [],
    '009: 冲突审计保留原receipt编号，不受receipt外键级联/阻断');
  assert.ok(db.prepare('PRAGMA table_info(field_dictionary)').all().map(c => c.name).includes('is_steady_required'),
    '009: field_dictionary.is_steady_required 存在');
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get(),
    '009: G8退役后不得残留样本投影表');
  console.log('TC61-DQOBS-009 通过：v66/v117/v119 canonical结构校验');

  // ── TC61-DQOBS-010：稳态窗缺必需键生成 insufficient_data ────────────────
  // 夹具一律经 ingestObservations——绕过摄入服务会让规范事实从头不同步，
  // 那正是首轮这条用例的问题（它自己违反了本服务定的不变式）。
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, process_code, is_steady_key, is_steady_required)
    VALUES ('T102', '温度2', 'P1', 1, 0)`).run();
  db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, imported_at,process_code,data_origin)
    VALUES ('c.csv', 'sha-c', ?,'P1','IMPORTED')`).run(now);
  const batchC = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('sha-c').batch_id;
  bindReceipt(batchC);
  const t0 = new Date('2026-07-01T00:00:00').getTime();
  const cRows = [];
  for (let i = 0; i < 50; i++) {
    cRows.push({
      fieldCode: 'T102',
      sampledAt: new Date(t0 + i * 60000).toISOString().replace(/\.\d{3}Z$/, ''),
      value: 100 + Math.sin(i / 10) * 0.1,
    });
  }
  ingestObservations(db, batchC, cRows);
  historianImportService.detectSteadyWindows(batchC, { windowHours: 0.5, stepMinutes: 15 }, 'P1');
  const insWin = db.prepare("SELECT * FROM steady_state_windows WHERE batch_id=? AND status='insufficient_data'").get(batchC);
  assert.ok(insWin, '010: 缺必需键应生成 insufficient_data 状态窗');
  assert.deepStrictEqual(JSON.parse(insWin.stats_json).__meta.missing_required_keys, ['T101'],
    '010: insufficient_data 窗必须写明缺了哪些必需键');
  assert.strictEqual(
    db.prepare("SELECT COUNT(*) n FROM steady_state_windows WHERE batch_id=? AND status='candidate'").get(batchC).n, 0,
    '010: 缺必需键不得生成 candidate 窗');
  console.log('TC61-DQOBS-010 通过：缺必需稳态键生成 insufficient_data，不生成 candidate');

  // ── TC61-DQOBS-011 ★：删回执后重导，canonical key 仅保留有效贡献 ──────────
  db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, imported_at,process_code,data_origin)
    VALUES ('d.csv', 'sha-d', ?,'P1','IMPORTED')`).run(now);
  const batchD = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('sha-d').batch_id;
  bindReceipt(batchD);
  const dRows = [];
  for (let i = 0; i < 5; i++) dRows.push({ fieldCode: 'T102', sampledAt: `2026-08-01T0${i}:00:00`, value: 300 + i });
  ingestObservations(db, batchD, dRows);
  const dStart='2026-08-01T00:00:00', dEnd='2026-08-01T23:59:59';
  const beforeDelete = canonicalRange('T102',dStart,dEnd).length;
  assert.strictEqual(beforeDelete, 5, '011: 前置条件——首次写入应有 5 个规范读数');
  historianImportService.deleteBatch(batchD);
  assert.strictEqual(canonicalRange('T102',dStart,dEnd).length,0,
    '011: 删除最后来源回执后，已无贡献的规范键必须回收');
  db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, imported_at,process_code,data_origin)
    VALUES ('d.csv', 'sha-d2', ?,'P1','IMPORTED')`).run(now);
  const batchD2 = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('sha-d2').batch_id;
  bindReceipt(batchD2);
  const redo = ingestObservations(db, batchD2, dRows);
  assert.strictEqual(redo.created, 5, '011: 重导必须真正新建 5 条观测（而非复用残留 canonical）');
  assert.strictEqual(canonicalRange('T102',dStart,dEnd).length,5,
    '011: 重导后 canonical reader 必须重新读取 5 个规范事实');
  console.log('TC61-DQOBS-011 通过：删回执后重导，规范事实可重新读取');

  // ── TC61-DQOBS-012 ★：真实 importFile 产出逐字段评估，并经血缘纳入批次受控范围 ──
  // 首轮此处只有一句源码正则，于是「导入侧评估 batch_id 恒为 NULL、与批次聚合完全不连通」
  // 一路绿灯。本用例走真实导入链，并断言这些评估确实进入生产批次的受控范围。
  db.prepare(`INSERT INTO field_dictionary (field_code, field_name, process_code) VALUES ('temp_m7','反应温度','PROC-M7')`).run();
  db.prepare(`INSERT INTO process_defs(process_code, process_name) VALUES ('PROC-M7','M7 导入工艺')`).run();
  db.prepare(`INSERT INTO source_profiles (
      profile_id, version, revision, source_system_code, source_system_name, process_code,
      file_name_regex, adapter_kind, layout, header_row, default_timezone, status,
      current_mapping_revision, created_by_user_id, created_by_name, created_at, updated_at
    ) VALUES (?,1,1,'DCS-M7','M7 测试 DCS','PROC-M7','^dcs-m7-.*\\.csv$','csv','wide',1,
      'Asia/Shanghai','approved',0,?,?,?,?)`).run(PROFILE_ID, ACTOR_USER_ID, ACTOR_NAME, now, now);
  const lines = ['ts,T1'];
  for (let i = 0; i < 12; i++) lines.push(`2026-09-01T${String(i).padStart(2, '0')}:00:00,${20 + i * 0.1}`);
  const service = new HistorianImportService(() => db);
  const report = await service.importFile({
    filePath: writeCsv(dir, 'dcs-m7-001.csv', lines),
    layout: 'wide', operatorName: ACTOR_NAME, operatorUserId: ACTOR_USER_ID,
    mappingPlan: buildPlan('temp_m7'),
  });
  assert.strictEqual(report.insertedSamples, 12, '012: 导入应写入 12 条观测');
  const impAssessments = db.prepare(
    "SELECT * FROM data_quality_assessments WHERE entity_type='import_receipt_field'").all();
  assert.ok(impAssessments.length >= 1, '012: importFile 必须为每个已映射字段产出 H1 评估');
  assert.strictEqual(impAssessments[0].entity_id, `${report.batchId}#temp_m7`,
    '012: 评估身份必须逐字段区分（<回执ID>#<字段码>），否则同回执多字段互相覆盖');
  // 经「生产批次 → 工艺窗 → 稳态窗 → 导入回执」血缘把回执评估纳入批次受控范围。
  db.prepare(`INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
    VALUES (?, '2026-09-01T00:00:00', '2026-09-01T11:00:00', '{}', 'confirmed', 'PROC-M7')`).run(report.batchId);
  const winId = db.prepare('SELECT window_id FROM steady_state_windows ORDER BY window_id DESC LIMIT 1').get().window_id;
  db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, created_at, updated_at)
    VALUES ('PB3', 'B-003', 'PROC-M7', 'process', 'draft', ?, ?)`).run(now, now);
  db.prepare(`INSERT INTO batch_process_windows (id, batch_id, process_code, window_start, window_end, window_type, steady_state_window_id, created_at)
    VALUES ('BPW3', 'PB3', 'PROC-M7', '2026-09-01T00:00:00', '2026-09-01T11:00:00', 'steady', ?, ?)`).run(winId, now);
  const s12 = computeBatchQualitySummary(db, 'PB3');
  assert.ok(s12.scopeReceiptIds.includes(report.batchId),
    '012: 生产批次的受控范围必须溯源到其工艺窗所依赖的导入回执');
  assert.ok(s12.assessmentCount >= 1,
    '012: 导入链产出的 H1 评估必须进入批次质量聚合——否则该批次永远表现为「未评估」而无法确认');
  assert.notStrictEqual(s12.worstGrade, UNASSESSED, '012: 受控范围内已有评估，不得记为未评估');
  console.log('TC61-DQOBS-012 通过：真实导入链的 H1 评估经血缘纳入批次受控范围');

  // ── TC61-DQOBS-013 ★：同实体重评取最新，整改后阻断可解除 ─────────────────
  // 「取全部历史评估的最差」会让一次 D 级永久留在聚合里，整改重评为 A 也解除不了阻断。
  db.prepare(`INSERT INTO production_batches (id, batch_no, process_code, batch_type, status, created_at, updated_at)
    VALUES ('PB4', 'B-004', 'P1', 'process', 'draft', ?, ?)`).run(now, now);
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
    VALUES ('qa4a', 'production_batch', 'PB4', 'PB4', 'D', 'BLOCKED', '2026-07-31T01:00:00.000Z')`).run();
  let s13 = computeBatchQualitySummary(db, 'PB4');
  assert.strictEqual(s13.worstGrade, 'D', '013: 整改前应为 D');
  assert.ok(batchAssemblyService.preflightConfirm('PB4').missing.some(m => m.field === 'quality_exceptions'),
    '013: D 级必须阻断确认');
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
    VALUES ('qa4b', 'production_batch', 'PB4', 'PB4', 'A', 'PASS', '2026-07-31T02:00:00.000Z')`).run();
  s13 = computeBatchQualitySummary(db, 'PB4');
  assert.strictEqual(s13.worstGrade, 'A', '013: 同一实体重评后应取最新一条，整改必须能解除阻断');
  assert.strictEqual(s13.assessmentCount, 1, '013: 同一实体的历史评估不得重复计入');
  assert.ok(!batchAssemblyService.preflightConfirm('PB4').missing.some(m => m.field === 'quality_exceptions'),
    '013: 整改后确认门必须放行');
  console.log('TC61-DQOBS-013 通过：同实体重评取最新，整改后阻断可解除');

  // ── TC61-DQOBS-014 ★：逐字段身份互不覆盖，最差字段不被抹掉 ───────────────
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
    VALUES ('qa5a', 'import_receipt_field', ?, NULL, 'A', 'PASS', '2026-07-31T03:00:00.000Z')`)
    .run(`${report.batchId}#fieldGood`);
  db.prepare(`INSERT INTO data_quality_assessments (id, entity_type, entity_id, batch_id, grade, gate_status, assessed_at)
    VALUES ('qa5b', 'import_receipt_field', ?, NULL, 'C', 'RESTRICTED', '2026-07-31T04:00:00.000Z')`)
    .run(`${report.batchId}#fieldBad`);
  const s14 = computeBatchQualitySummary(db, 'PB3');
  assert.strictEqual(s14.worstGrade, 'C',
    '014: 同回执不同字段是不同实体，晚评的好字段不得覆盖早评的差字段');
  console.log('TC61-DQOBS-014 通过：逐字段身份互不覆盖，最差字段不被抹掉');

  // ── TC61-DQOBS-015 ★：ingestObservations 接受迭代器（B5 有界内存契约）─────
  // 入参一旦被收窄成数组，导入主链就只能先 .all() 物化整份暂存样本。
  const genRows = (function* () {
    for (let i = 0; i < 4; i++) yield { fieldCode: 'T102', sampledAt: `2026-10-0${i + 1}T00:00:00`, value: 500 + i };
  })();
  const s15 = ingestObservations(db, batchC, genRows);
  assert.strictEqual(s15.created, 4, '015: 必须接受生成器/迭代器，不得要求数组');
  console.log('TC61-DQOBS-015 通过：ingestObservations 接受迭代器（B5 有界内存契约）');

  database.closeDatabase();
  // 临时目录清理是尽力而为：Windows 上导入用的暂存库句柄可能尚未被 GC 释放，
  // ENOTEMPTY 不代表任何一条断言失败，不能让它把退出码顶成非 0。
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 系统临时目录自行回收 */ }
}
