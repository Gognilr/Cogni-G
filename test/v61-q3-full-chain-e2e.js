'use strict';

/*
 * V6.1 Q3 · 全链 E2E 与数据工厂验收（TC61-E2E-001～008 + NEG-1～7）。
 *
 * 目标是**一条链跑到底**：离线模板 → 受控事实回执 → 生产批次 → DCS/LIMS 回执 →
 * 稳态窗 → 稳态窗与生产批次链接 → 化验时滞配对 → 批次分组训练准入 → 任务。
 * 每一步都调真实服务入口，夹具只造前置条件（工艺、字段字典、位号映射、文件），
 * 不绕过服务直写目标表。
 *
 * ML 边界：`confirmWindows('ml_pool')` 与 `pairLabelsWithFeatures(commit)` 会真的调
 * Python ML 服务写训练池。本专项测的是**链路与闸门**，不是 Python 训练本身，
 * 因此对 `mlBridgeService.trainFromSamples` 做替身并**捕获真实入池样本**——
 * 样本内容仍是被断言对象（批次身份、去重、分组字段都在这里验），不是放行。
 *
 * 本专项发现并修复的断链（详见 src/services/steady-window-batch-link-service.ts）：
 *   `batch_process_windows.steady_state_window_id` 全仓只有一个写入点且硬编码 NULL，
 *   导致化验配对、六步状态、批次质量摘要、ML 就绪度四条下游链恒空。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...parts) => path.join(root, 'dist', ...parts);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-q3-'));

const PC = 'Q3-PC';
const DECLARED_AT = '2026-06-10T01:02:03.000Z';
const OPERATOR = 'Q3 导入管理员';

// ── 受控模板文件写手（与 B2 同口径：标题行 + 整理人行 + 说明行 + 表头 + 示例行 + 数据行）──
let HANDOVER_TEMPLATE_DEFINITIONS;
function writeTemplate(id, fileName, rows) {
  const definition = HANDOVER_TEMPLATE_DEFINITIONS.find(item => item.id === id);
  assert(definition, `缺少模板 ${id}`);
  const width = definition.headers.length;
  const sheet = XLSX.utils.aoa_to_sheet([
    [definition.title],
    ['整理人：', '现场整理人', '整理日期：', '2026-06-10', '数据覆盖起：', '', '数据覆盖止：'],
    ['填写说明：Q3 全链 E2E'],
    [...definition.headers],
    [...definition.example],
    ...rows.map(row => [...row, ...Array(Math.max(0, width - row.length)).fill('')]),
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '填报数据');
  const target = path.join(tempDir, fileName);
  XLSX.writeFile(book, target);
  return target;
}

function factInput(filePath, processCode) {
  return {
    filePath, processCode,
    sourceSystem: 'Q3_HANDOVER',
    sourceDeclaredAt: DECLARED_AT,
    operatorName: OPERATOR,
  };
}

async function commitFacts(service, filePath, processCode) {
  const preview = await service.preview(factInput(filePath, processCode));
  assert.strictEqual(preview.canCommit, true,
    `受控事实预览必须可提交：${JSON.stringify(preview.issues)}`);
  return service.commit({
    ...factInput(filePath, processCode),
    expectedSha256: preview.fileSha256,
    expectedPlanHash: preview.planHash,
    acceptedRows: preview.acceptedRows,
    operatorName: OPERATOR,
  });
}

/**
 * DCS 宽表：平稳 + 确定性小噪声。
 * 恒定值会被质量门的"传感器卡死"探测器判 major（实测降到 C 级），
 * 与现场真实平稳工况不符；这里用**确定性**噪声，既过质量门又不引入随机抖动。
 */
function writeDcsCsv(fileName, day) {
  const jitter = (i, period, step) => Math.round((((i * 37) % period) - (period - 1) / 2) * step * 100) / 100;
  const lines = ['time,TI-Q3.PV,PI-Q3.PV'];
  for (let i = 0; i <= 180; i++) {
    const h = 8 + Math.floor(i / 60);
    const m = String(i % 60).padStart(2, '0');
    lines.push(`${day} ${String(h).padStart(2, '0')}:${m}:00,${(420 + jitter(i, 11, 0.03)).toFixed(2)},${(1.8 + jitter(i, 7, 0.004)).toFixed(3)}`);
  }
  const target = path.join(tempDir, fileName);
  fs.writeFileSync(target, lines.join('\r\n'), 'utf8');
  return target;
}

/** LIMS 表格：一行一个化验项目（五项身份列齐全，否则预览就会被拒）。 */
function writeLimsCsv(fileName, rows) {
  const target = path.join(tempDir, fileName);
  fs.writeFileSync(target, [
    'sample_no,sampled_at,tested_at,review_status,method_no,item_name,value,unit',
    ...rows.map(([no, at, value]) => `${no},${at},${at},approved,Q3-METHOD,收率,${value},%`),
  ].join('\n'), 'utf8');
  return target;
}

let database = null;

async function main() {
  app.setPath('userData', tempDir);
  await app.whenReady();
  database = require(dist('main', 'database'));
  database.initDatabase(path.join(tempDir, 'q3.db'));
  const db = database.getDatabase();

  const { handoverTemplateService } = require(dist('services', 'handover-template-service'));
  ({ HANDOVER_TEMPLATE_DEFINITIONS } = require(dist('services', 'handover-template-service')));
  const { HandoverBatchIngestionService } = require(dist('services', 'handover-batch-ingestion-service'));
  const { historianImportService: hist } = require(dist('services', 'historian-import-service'));
  const { limsImportService } = require(dist('services', 'lims-import-service'));
  const { batchLineageService } = require(dist('services', 'batch-lineage-service'));
  const { productionBatchTaskService } = require(dist('services', 'production-batch-task-service'));
  const { graphRepository } = require(dist('repositories', 'graph-repository'));
  const { auditRepository } = require(dist('repositories', 'audit-repository'));
  const { assessQuality, persistAssessment, loadFieldMeta } = require(dist('services', 'data-quality-gate-service'));
  const { approveTrainingCandidate } = require(dist('services', 'training-admission-service'));
  const { linkSteadyWindowToProductionBatch } = require(dist('services', 'steady-window-batch-link-service'));
  const mlBridge = require(dist('services', 'ml-bridge-service')).mlBridgeService;
  const { dxfImportCommitService } = require(dist('services', 'dxf-import-commit-service'));
  const { createProcessHistorianReader } = require(dist('services', 'authorized-historian-reader'));

  // ML 替身：捕获真实入池样本供断言，不联网、不起 Python。
  const pooled = [];
  mlBridge.trainFromSamples = async (samples, processCode) => {
    pooled.push({ processCode, samples: JSON.parse(JSON.stringify(samples)) });
    return { ok: true, added: samples.length, total: pooled.reduce((n, p) => n + p.samples.length, 0) };
  };
  // V6.7 J28：`/train` 只保证入池，训练在侧车后台线程里跑，收据写的是**训练真实结果**。
  // 本专项测的是链路与闸门，不是 Python 训练本身，所以把"训练结果"也做成替身；
  // 下面另有一条用例专门验"训练失败时收据必须记 failed"（那才是 J28 守的东西）。
  let trainingOutcome = { trained: true, timedOut: false, status: 'idle', message: '', metrics: {}, modelLoaded: true, sampleCount: 1 };
  mlBridge.awaitTrainingOutcome = async () => trainingOutcome;
  mlBridge.getTrainStatus = async () => ({ status: 'idle', service_state: 'ready', progress: 100, message: '', sample_count: 1, model_loaded: true, targets: [], feature_count: 0, metrics: {}, ml_available: true, readiness_code: 'ML_READY', readiness_message: '', retryable: false, training_code: 'TRAINING_IDLE' });
  // J29：保留真实配置发布与版本回显校验；仅模拟侧车，不连接机器上的模型服务。
  const schemas = [];
  mlBridge.callMLService = async (endpoint, body) => {
    assert.strictEqual(endpoint, '/set_schema', '不得访问真实侧车或其他端点');
    schemas.push(body);
    return { ok:true, process_code:body.process_code, config_revision:body.config_revision };
  };
  mlBridge.trainingVersionFor = async () => null; // 合成训练结果没有真实模型工件

  const factService = new HandoverBatchIngestionService(db, {
    write(event) {
      auditRepository.writeAuditLog({
        action_code: event.actionCode, action_target_type: event.targetType,
        action_target_id: event.targetId, operator_name: event.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  });

  // ── 夹具：工艺、字段字典、位号映射、操作员 ────────────────────────────────
  db.prepare("INSERT INTO process_defs(process_code, process_name) VALUES (?, 'Q3 全链工艺')").run(PC);
  graphRepository.upsertField({ field_code: 'q3_temp', field_name: 'Q3炉温', unit: '℃', field_category: 'process' });
  graphRepository.upsertField({ field_code: 'q3_pres', field_name: 'Q3压力', unit: 'MPa', field_category: 'process' });
  graphRepository.upsertField({ field_code: 'q3_yield', field_name: 'Q3收率', unit: '%', field_category: 'product' });
  // 歧义对：两个字段共享同一个可匹配词元 → 自动映射必须阻断而不是任选其一。
  graphRepository.upsertField({ field_code: 'q3_amb_a', field_name: '歧义量', field_category: 'process' });
  graphRepository.upsertField({ field_code: 'q3_amb_b', field_name: 'Q3歧义备用', field_category: 'process' });
  db.prepare("UPDATE field_dictionary SET aliases_json=? WHERE field_code='q3_amb_b'")
    .run(JSON.stringify(['歧义量']));
  db.prepare(`UPDATE field_dictionary SET process_code=?
    WHERE field_code IN ('q3_temp','q3_pres','q3_yield','q3_amb_a','q3_amb_b')`).run(PC);
  db.prepare("UPDATE field_dictionary SET is_steady_key=1 WHERE field_code IN ('q3_temp','q3_pres')").run();
  db.prepare("UPDATE field_dictionary SET lag_minutes=0 WHERE field_code='q3_yield'").run();
  hist.upsertMapping({ tag_name: 'TI-Q3.PV', field_code: 'q3_temp' });
  hist.upsertMapping({ tag_name: 'PI-Q3.PV', field_code: 'q3_pres' });
  const userId = Number(db.prepare(
    "INSERT INTO users (username,display_name,password_hash,role,is_active) VALUES ('q3_admin','Q3 管理员','x','admin',1)"
  ).run().lastInsertRowid);

  // ── TC61-E2E-001：离线模板包导出 ────────────────────────────────────────────
  const templateDir = path.join(tempDir, 'templates');
  fs.mkdirSync(templateDir);
  const exported = handoverTemplateService.generateAll(templateDir);
  assert.deepStrictEqual(exported.files.map(file => path.basename(file).slice(0, 2)), ['01', '02', '03', '05', '06', '07'],
    '001: 只导出有入库实现的六张模板');
  for (const file of exported.files) {
    assert(fs.existsSync(file) && fs.statSync(file).size > 0, `001: 模板文件必须真实落盘 ${file}`);
  }
  assert(exported.fieldReferenceCount >= 5, '001: 模板必须带上字段字典参考页');
  console.log(`TC61-E2E-001 通过：离线模板包 ${exported.files.length} 个文件、${exported.fieldReferenceCount} 条字段参考`);

  // ── TC61-E2E-002：受控事实（02/05/06）→ 回执 + 生产批次谱系 ─────────────────
  const lotFile = writeTemplate('material-lots', '02_lot.xlsx', [
    ['RM-Q3-001', '催化油浆', 'SUP-Q3', '2026-05-28', 1500, 't', 'T-301', 'QC-Q3', ''],
  ]);
  const lotCommit = await commitFacts(factService, lotFile);
  assert.strictEqual(lotCommit.created, 1, '002: 原料批次必须落库');

  const cycleFile = writeTemplate('operation-cycles', '05_cycle.xlsx', [
    ['C-Q3A', 88, '生焦', '2026-06-01 06:00', '2026-06-01 18:00', 'RM-Q3-001', ''],
  ]);
  await commitFacts(factService, cycleFile, PC);
  const linkFile = writeTemplate('batch-links', '06_link.xlsx', [
    ['GC-Q3-088', 'C-Q3A', 88, 'DS-Q3-088', 'R-1', '2026-06-03 08:00', '2026-06-04 16:00',
      'NC-Q3-088', 'NC-1', '班长甲', ''],
  ]);
  await commitFacts(factService, linkFile, PC);

  const green = db.prepare("SELECT * FROM production_batches WHERE batch_no='GC-Q3-088'").get();
  assert(green, '002: 生焦批次必须由模板 06 受控升级产生');
  const cycleWindow = db.prepare(
    "SELECT * FROM batch_process_windows WHERE batch_id=? AND window_type='production_cycle'").get(green.id);
  assert(cycleWindow, '002: 生产周期窗必须随模板 05 落库');
  const lotId = db.prepare("SELECT id FROM material_lots WHERE material_code='RM-Q3-001'").get().id;
  const factReceipts = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
  assert.strictEqual(factReceipts, 3, '002: 三份受控事实文件必须各留一个回执');
  console.log(`TC61-E2E-002 通过：受控事实回执 3 份 → 生产批次 ${green.batch_no} + 生产周期窗`);

  // ── NEG-1 歧义：一个来源列命中多个字段候选，必须阻断而不是任选 ───────────────
  const ambFile = path.join(tempDir, 'DCS_Q3_AMB.csv');
  fs.writeFileSync(ambFile, 'time,歧义量\n2026-06-01 08:00:00,1\n2026-06-01 08:01:00,1\n', 'utf8');
  // 前置：已审批来源档案（无该列的精确映射）——否则决策在"来源档案未命中"就先阻断，
  // 根本走不到候选歧义那一步，这条反例就成了假绿。
  const { computeAutomaticMappingHeaderFingerprint } = require(dist('services', 'automatic-mapping-decision-service'));
  const nowIso = new Date().toISOString();
  db.prepare(`INSERT INTO source_profiles
    (profile_id,version,revision,source_system_code,source_system_name,plant_code,unit_code,process_code,
     file_name_regex,adapter_kind,layout,header_row,header_fingerprint_sha256,default_timezone,
     status,current_mapping_revision,created_by_user_id,created_by_name,created_at,updated_at)
    VALUES (?,1,1,'DCS-Q3','Q3 DCS','PLANT-Q3','UNIT-Q3',?,?, 'csv','wide',1,?,'Asia/Shanghai',
            'approved',0,1,?,?,?)`).run(
    '33333333-3333-4333-8333-000000000301', PC, '^DCS_Q3_AMB\\.csv$',
    computeAutomaticMappingHeaderFingerprint(['time', '歧义量']), OPERATOR, nowIso, nowIso);
  const ambPreview = await hist.previewFile(ambFile, {
    automaticMapping: { processCode: PC, layout: 'wide', sourceSystemCode: 'DCS-Q3' },
  });
  const ambDecision = ambPreview.automaticMapping.plan.decisions.find(d => d.raw_tag === '歧义量');
  assert(ambDecision, 'NEG-1: 歧义列必须出现在自动映射决策里');
  assert.strictEqual(ambDecision.disposition, 'BLOCKED', 'NEG-1: 歧义列必须阻断');
  assert.strictEqual(ambDecision.reason.code, 'AMBIGUOUS_MATCH', 'NEG-1: 阻断理由必须是候选歧义');
  assert.strictEqual(ambDecision.applied_mapping, null, 'NEG-1: 歧义列不得写入任何应用映射');
  assert(ambDecision.candidates.length > 1, 'NEG-1: 必须把全部候选摆给操作员消歧');
  console.log('NEG-1 通过：一列命中多个字段候选 → BLOCKED/AMBIGUOUS_MATCH，不自动选边');

  // ── TC61-E2E-003：DCS 宽表导入 → 回执 + 已映射样本 ──────────────────────────
  const dcsFile = writeDcsCsv('DCS_Q3_0601.csv', '2026-06-01');
  const dcsReport = await hist.importFile({ filePath: dcsFile, layout: 'wide', operatorName: OPERATOR });
  assert.ok(dcsReport.batchId, '003: DCS 导入必须返回回执');
  const dcsReader = createProcessHistorianReader(db, { processCode: PC, purpose: 'display' });
  const dcsSamples = dcsReader.readReceiptContribution({ batchId: dcsReport.batchId, pageSize: 500 }).points.length;
  assert.strictEqual(dcsSamples, 362, '003: 181 行 × 2 个位号必须全部落成样本');
  console.log(`TC61-E2E-003 通过：DCS 回执 #${dcsReport.batchId}，已映射样本 ${dcsSamples} 条`);

  // ── NEG-2 重复：同一文件再导必须被 SHA 去重，且只留一个回执 ──────────────────
  await assert.rejects(
    () => hist.importFile({ filePath: dcsFile, layout: 'wide', operatorName: OPERATOR }),
    error => /已于.*导入/.test(error.message),
    'NEG-2: 重复导入必须阻断');
  assert.strictEqual(
    db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE file_name=?').get(path.basename(dcsFile)).n, 1,
    'NEG-2: 同一文件只能有一个回执');
  console.log('NEG-2 通过：重复导入被 SHA 去重，回执不重复');

  // ── NEG-3 坏行：受控事实任一坏行阻断整文件，不留半截回执 ─────────────────────
  const receiptsBeforeBad = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
  const badFile = writeTemplate('material-lots', '02_bad.xlsx', [
    ['RM-Q3-BAD', '催化油浆', 'SUP-Q3', '2026-02-30', 'Infinity', 't', 'T-301', '', ''],
  ]);
  const badPreview = await factService.preview(factInput(badFile));
  assert.strictEqual(badPreview.canCommit, false, 'NEG-3: 含坏行的文件不得可提交');
  await assert.rejects(
    () => factService.commit({
      ...factInput(badFile), expectedSha256: badPreview.fileSha256,
      expectedPlanHash: badPreview.planHash, acceptedRows: badPreview.acceptedRows, operatorName: OPERATOR,
    }),
    error => error.errorCode === 'FACT_VALIDATION_FAILED',
    'NEG-3: 强行提交必须以校验失败拒绝');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, receiptsBeforeBad,
    'NEG-3: 坏行文件不得留下任何回执');
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM material_lots WHERE material_code='RM-Q3-BAD'").get().n, 0,
    'NEG-3: 坏行文件不得留下任何领域事实');
  console.log('NEG-3 通过：坏行整文件阻断，回执与领域事实零残留');

  // ── TC61-E2E-004：稳态窗识别 → 未过质量门时正式训练准入必须挡住 ───────────────
  const detected = hist.detectSteadyWindows(dcsReport.batchId, { windowHours: 1, stepMinutes: 30 }, PC);
  assert(detected.windows.length >= 1, `004: 必须识别出稳态窗，诊断：${JSON.stringify(detected.diagnostics)}`);
  const winId = detected.windows[0].window_id;
  const operator = { operatorName: OPERATOR, operatorUserId: userId };
  const countForProcess = table => db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE process_code=?').get(PC).n;
  const windowStatus = () => db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(winId).status;
  const assertNoTraining = () => {
    assert.strictEqual(pooled.length, 0, '004: 不得向训练池交样本');
    assert.strictEqual(schemas.length, 0, '004: 不得发布 schema');
    assert.strictEqual(countForProcess('ml_training_configs'), 0, '004: 不得写入空配置');
    assert.strictEqual(countForProcess('model_training_runs'), 0, '004: 不得产生训练收据');
  };

  // 同窗双对照：无标签时只确认、链接，以便后续化验配对。回滚这个分支后才试带标准入。
  db.exec('SAVEPOINT q3_without_labels');
  try {
    const saved = await hist.confirmWindows([winId], 'ml_pool', operator);
    assert.strictEqual(saved.confirmed, 1);
    assert.strictEqual(windowStatus(), 'confirmed');
    assert.deepStrictEqual(saved.batch_link.production_batch_ids, [green.id]);
    assert.strictEqual(saved.mlTotal, 0);
    assert.match(saved.warning || '', /没有产品质量标签.*未进入训练池/);
    assert.strictEqual(countForProcess('model_training_candidates'), 0, '004: 无标签不得冻结训练候选');
    assertNoTraining();
  } finally {
    db.exec('ROLLBACK TO q3_without_labels; RELEASE q3_without_labels');
  }
  assert.strictEqual(windowStatus(), 'candidate');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM batch_process_windows WHERE steady_state_window_id=?').get(winId).n, 0);

  // 真实导入链对三档压力序列给出 B 级（J21 回执×字段）。手工补标也必须有 H1 评估；
  // 用本地合成实测序列走公开质量门，不直接写等级，不拿 007 的 LIMS 配对充数。
  const manual = [{ts:'2026-06-01T09:00:00',value:91.1}, {ts:'2026-06-01T09:30:00',value:91.2}];
  const labelQuality = assessQuality({fieldCode:'q3_yield',unit:'%',points:manual}, loadFieldMeta(db,'q3_yield'));
  assert.ok(['A','B'].includes(labelQuality.grade));
  persistAssessment(db, labelQuality, {entityType:'field_series',entityId:'q3_yield',assessedBy:OPERATOR});
  const confirmLabeled = id => hist.confirmWindows([id], 'ml_pool', {
    ...operator, labels:{[id]:{q3_yield:manual[1].value}},
  });
  let blockedId;
  await assert.rejects(
    () => confirmLabeled(winId),
    error => {
      if (error.code !== 'TRAINING_ADMISSION_BLOCKED') return false;
      assert.strictEqual(error.grade, 'B', '004: 必须识别本回执的 B 级，不能用未评估代替');
      assert.strictEqual(error.decision, 'PENDING_APPROVAL', '004: B 级必须等待专家批准');
      blockedId = error.candidateId;
      return true;
    },
    '004: 未获专家批准的带标 B 级样本必须挡在正式训练之外');
  const frozen = db.prepare('SELECT status,dataset_snapshot_json FROM model_training_candidates WHERE id=? AND process_code=?').get(blockedId,PC);
  assert.strictEqual(frozen.status, 'ready', '004: 待批准候选未被消费');
  const entities = JSON.parse(frozen.dataset_snapshot_json).entities;
  for (const code of ['q3_temp','q3_pres']) {
    assert.ok(entities.some(ref=>ref.entityType==='import_receipt_field' && ref.entityId===dcsReport.batchId+'#'+code));
  }
  assert.ok(entities.some(ref=>ref.entityType==='field_series' && ref.entityId==='q3_yield'));
  assert.strictEqual(windowStatus(), 'candidate', '004: 准入阻断后窗不得被标记为已确认');
  assertNoTraining();
  console.log('TC61-E2E-004 通过：无标签仅确认供配对；带标 B 级未批准 → PENDING_APPROVAL，均零入池');

  // ── TC61-E2E-005：真实质量评估 → 定级 → （必要时专家批准）→ 确认入池 ──────────
  const grades = {};
  const assess = (fieldCode) => {
    const meta = loadFieldMeta(db, fieldCode);
    const points = createProcessHistorianReader(db, { processCode: PC, purpose: 'display' })
      .readFieldSeries({ fieldCode, pageSize: 1000 }).points.map(row => ({ ts: row.sampledAt, value: row.value }));
    assert(points.length > 0, `005: ${fieldCode} 必须已有真实样本才谈得上质量评估`);
    const assessment = assessQuality({ fieldCode, unit: meta.unit, points }, meta);
    persistAssessment(db, assessment, { entityType: 'field_series', entityId: fieldCode, assessedBy: OPERATOR });
    grades[fieldCode] = assessment.grade;
    return assessment.grade;
  };
  for (const fieldCode of ['q3_temp', 'q3_pres']) assess(fieldCode);
  assert(Object.values(grades).every(g => g === 'A' || g === 'B'),
    `005: 干净序列必须评为 A/B 级，实际 ${JSON.stringify(grades)}`);
  // B 级正式训练需要专家批准；A 级不需要（approveTrainingCandidate 会明确拒绝）。
  // 这一步落在"确认入池"之前，与现场流程一致。
  /**
   * B 级数据的正式训练必须经专家批准——这是准入真值表的一格，不是测试的绕行。
   * 因此这里**不预判**等级：先按常规调用，只有真的收到 PENDING_APPROVAL 才走批准再重试，
   * 且断言阻断理由确实是"待批准"（A 级若被误挡，这里会直接红）。
   */
  const withAdmissionApproval = async (run) => {
    try {
      return await run();
    } catch (error) {
      assert(error && error.code === 'TRAINING_ADMISSION_BLOCKED' && error.decision === 'PENDING_APPROVAL',
        `准入阻断理由非"待专家批准"：${error && error.message}`);
      assert(error.grade === 'B', `只有 B 级才可由专家批准放行，实际 ${error.grade}`);
      approveTrainingCandidate(db, {
        candidateId: error.candidateId, approvedBy: 'Q3 专家', note: 'Q3 全链验收：数据来源与质量事件已复核',
      });
      return run();
    }
  };
  const confirm = await withAdmissionApproval(() => confirmLabeled(winId));
  assert.strictEqual(confirm.confirmed, 1, '005: 稳态窗必须确认成功');
  assert.strictEqual(pooled.length, 1, '005: 确认必须真的把样本交给训练池');
  const formalRun = db.prepare(
    "SELECT * FROM model_training_runs WHERE source_reference LIKE 'candidate:%' ORDER BY id DESC LIMIT 1").get();
  assert(formalRun, '005: 入池必须留下正式训练收据');
  assert.strictEqual(formalRun.candidate_id, blockedId, '005: 放行的是原来被挡住的同一候选');
  assert.strictEqual(schemas.length, 1);
  assert.strictEqual(schemas[0].process_code, PC);
  assert.deepStrictEqual(schemas[0].label_cols, ['q3_yield']);
  assert.strictEqual(pooled[0].samples[0].q3_yield, manual[1].value);
  assert.strictEqual(pooled[0].samples[0]._steady_state_window_id, winId);
  assert.strictEqual(JSON.parse(formalRun.training_config_json).purpose, 'FORMAL', '005: 入池训练必须是正式训练');
  assert.strictEqual(formalRun.status, 'validated', '005: 训练真的成功时收据必须收口为已完成');
  console.log(`TC61-E2E-005 通过：质量定级 ${JSON.stringify(grades)} → 准入放行 → 训练收据 ${formalRun.training_run_id}`);

  // ── TC61-E2E-006：稳态窗 → 生产批次链接（本轮修复的断链）────────────────────
  assert.strictEqual(confirm.batch_link.linked, 1, '006: 确认必须把稳态窗链接到唯一包含它的生产批次');
  assert.deepStrictEqual(confirm.batch_link.production_batch_ids, [green.id], '006: 链接的必须是生焦批次');
  assert.strictEqual(confirm.batch_link.ambiguous, 0, '006: 单一生产周期不应出现归属歧义');
  const linkRow = db.prepare(
    "SELECT * FROM batch_process_windows WHERE steady_state_window_id=?").get(winId);
  assert(linkRow, '006: 链接必须落成真实的 batch_process_windows 行');
  assert.strictEqual(linkRow.batch_id, green.id, '006: 链接行必须指向生焦批次');
  assert.strictEqual(linkRow.window_type, 'steady', '006: 链接行必须标为 steady 类型');
  // 幂等：重复链接不得建第二行。
  assert.strictEqual(linkSteadyWindowToProductionBatch(db, winId).status, 'ALREADY_LINKED',
    '006: 重复链接必须复用既有行');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM batch_process_windows WHERE steady_state_window_id=?')
    .get(winId).n, 1, '006: 重复链接不得产生第二行');
  // 下游三条链现在真的能看到这条关联。
  const { pipelineStateService } = require(dist('services', 'pipeline-state-service'));
  const pstate = pipelineStateService.getState(dcsReport.batchId);
  assert.deepStrictEqual(pstate.linkedProductionBatches.map(b => b.id), [green.id],
    '006: 六步状态必须能从回执溯到生产批次');
  const { resolveScopeReceiptIds } = require(dist('services', 'batch-quality-summary'));
  assert.deepStrictEqual(resolveScopeReceiptIds(db, green.id), [dcsReport.batchId],
    '006: 批次质量摘要必须能从生产批次溯回 DCS 回执');
  console.log('TC61-E2E-006 通过：稳态窗 ↔ 生产批次链接落库，六步状态与质量摘要两条下游链恢复可用');

  // ── TC61-E2E-007：LIMS 化验导入 → 时滞配对 → 批次分组训练样本 ────────────────
  // 三条化验记录：一条落在已确认稳态窗内（应配对），两条落在任何窗之外（应留未配对）。
  const limsFile = writeLimsCsv('LIMS_Q3.csv', [
    ['S-Q3-001', '2026-06-01 09:30:00', 91.5],
    ['S-Q3-002', '2026-06-03 09:30:00', 90.8],
    ['S-Q3-003', '2026-06-04 09:30:00', 92.1],
  ]);
  const limsResult = await limsImportService.importFile({
    filePath: limsFile, mappings: { 收率: { field_code: 'q3_yield' } },
    operatorName: OPERATOR, processCode: PC,
  });
  assert.strictEqual(limsResult.inserted, 3, '007: LIMS 化验值必须落库');
  assert(['A', 'B'].includes(assess('q3_yield')), `007: 化验序列必须评为 A/B 级，实际 ${grades.q3_yield}`);

  const pairPreview = await hist.pairLabelsWithFeatures();
  assert.strictEqual(pairPreview.paired.length, 1,
    `007: 化验值必须配对到唯一稳态窗，未配对明细：${JSON.stringify(pairPreview.unpaired)}`);
  const pooledBefore = pooled.length;
  const paired = await withAdmissionApproval(() => hist.pairLabelsWithFeatures({ commit: true }));
  assert.strictEqual(paired.committed, 1, '007: 配对必须真的入池');
  assert.strictEqual(pooled.length, pooledBefore + 1, '007: 入池必须经过 ML 桥');
  const pairSample = pooled[pooled.length - 1].samples[0];
  assert.strictEqual(pairSample._production_batch_id, green.id,
    '007: 训练样本必须锚定唯一真实生产批次（group_batch 的分组依据）');
  assert.strictEqual(pairSample.q3_yield, 91.5, '007: 样本必须带上化验标签值');
  assert(typeof pairSample.q3_temp === 'number', '007: 样本必须带上窗特征');
  assert.strictEqual(pairSample._source_kind, 'historian_label_pairing', '007: 样本必须标明来源种类');
  console.log(`TC61-E2E-007 通过：LIMS → 时滞配对 → 入池样本锚定生产批次 ${green.batch_no}`);

  // ── NEG-5 批次泄漏：稳态窗同时落在两个生产批次周期内，必须拒绝归属 ─────────────
  const cycleFileB = writeTemplate('operation-cycles', '05_cycle_b.xlsx', [
    ['C-Q3B', 91, '生焦', '2026-06-02 06:00', '2026-06-02 18:00', 'RM-Q3-001', ''],
    ['C-Q3C', 92, '生焦', '2026-06-02 05:00', '2026-06-02 19:00', 'RM-Q3-001', ''],
  ]);
  await commitFacts(factService, cycleFileB, PC);
  const dcsFile2 = writeDcsCsv('DCS_Q3_0602.csv', '2026-06-02');
  const dcsReport2 = await hist.importFile({ filePath: dcsFile2, layout: 'wide', operatorName: OPERATOR });
  const detected2 = hist.detectSteadyWindows(dcsReport2.batchId, { windowHours: 1, stepMinutes: 30 }, PC);
  assert(detected2.windows.length >= 1, 'NEG-5: 第二个回执也应识别出稳态窗');
  const winId2 = detected2.windows[0].window_id;
  const poolCount = pooled.length;
  const confirm2 = await hist.confirmWindows([winId2], 'ml_pool', operator);
  assert.strictEqual(pooled.length, poolCount, 'NEG-5: 无标签的歧义窗不得交给训练池');
  assert.strictEqual(confirm2.batch_link.ambiguous, 1, 'NEG-5: 两个周期同时包含该窗 → 必须判为归属歧义');
  assert.strictEqual(confirm2.batch_link.linked, 0, 'NEG-5: 歧义时不得任选一个批次');
  assert.strictEqual(confirm2.batch_link.ambiguous_windows[0].candidate_batch_ids.length, 2,
    'NEG-5: 必须把两个候选批次都摆出来供人工消歧');
  assert(/多个生产批次/.test(confirm2.warning || ''), 'NEG-5: 必须给操作员可读的歧义告警');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM batch_process_windows WHERE steady_state_window_id=?')
    .get(winId2).n, 0, 'NEG-5: 歧义窗不得写入任何链接行');
  const limsFile2 = writeLimsCsv('LIMS_Q3_2.csv', [['S-Q3-011', '2026-06-02 09:30:00', 90.0]]);
  await limsImportService.importFile({
    filePath: limsFile2, mappings: { 收率: { field_code: 'q3_yield' } },
    operatorName: OPERATOR, processCode: PC,
  });
  const pair2 = await hist.pairLabelsWithFeatures();
  assert(pair2.unpaired.some(u => u.label_sampled_at.startsWith('2026-06-02')),
    'NEG-5: 归属歧义窗上的化验值必须留在未配对队列，不得以猜测批次进入训练池');
  assert.strictEqual(pair2.paired.length, 0, 'NEG-5: 除已配对者外不应凭空多出可配对样本');
  console.log('NEG-5 通过：跨批次归属歧义 fail-closed，泄漏样本不入池且有人工消歧待办');

  // ── TC61-E2E-008：生产批次确认 → 建任务 ────────────────────────────────────
  batchLineageService.confirm({
    batch_id: green.id, process_window_id: cycleWindow.id,
    material_lot_ids: [lotId], confidence: 0.95, note: 'Q3 全链确认',
  }, OPERATOR);
  assert(db.prepare('SELECT locked_at FROM production_batches WHERE id=?').get(green.id).locked_at,
    '008: 批次确认必须落锁');
  // V6.4 O64-3 收口时补：D1 之后建任务同事务发布权威快照，发布者身份要过
  // `governance_acl_grants`（fail-closed，无 admin 旁路）。§7 O64-2 的下游链路之一，
  // 走真实 grantAccess，不直插表。
  const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
  governanceService.grantAccess(
    { userId, name: OPERATOR, role: 'admin' }, userId, 'PROCESS_ENGINEER',
    { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: green.id,
      scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', green.id) },
  );
  const taskInput = {
    batch_id: green.id, task_name: 'Q3 全链任务', target_summary: '全链 E2E 目标',
    idempotency_key: 'q3-e2e-task-001', creator_name: OPERATOR,
    creator_user_id: userId, creator_role: 'admin',
    responsible_user_id: userId, executor_user_id: userId,
  };
  const task1 = productionBatchTaskService.create(taskInput);
  assert.ok(task1.task_id, '008: 建任务必须成功');
  assert.strictEqual(task1.reused, false, '008: 首次建任务不是复用');
  const taskRow = db.prepare('SELECT * FROM analysis_tasks WHERE id=?').get(task1.task_id);
  assert.strictEqual(taskRow.production_batch_id, green.id, '008: 任务必须锚定生产批次');
  console.log(`TC61-E2E-008 通过：批次确认 → 任务 #${task1.task_id}（锚定 ${green.batch_no}）`);

  // ── NEG-4 同批重复任务：重复点击只产生一个任务 ──────────────────────────────
  const task2 = productionBatchTaskService.create(taskInput);
  assert.strictEqual(task2.reused, true, 'NEG-4: 同批同用途重复建任务必须复用');
  assert.strictEqual(task2.task_id, task1.task_id, 'NEG-4: 必须返回同一个任务');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM analysis_tasks WHERE production_batch_id=?')
    .get(green.id).n, 1, 'NEG-4: 同一生产批次只能有一个当前优化任务');
  console.log('NEG-4 通过：同批重复建任务服务端去重，只留一个任务');

  // ── NEG-6 DXF 边提交失败：全回滚，且不污染已跑通的链路 ───────────────────────
  const chainSnapshot = () => ({
    receipts: db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n,
    batches: db.prepare('SELECT COUNT(*) n FROM production_batches').get().n,
    tasks: db.prepare('SELECT COUNT(*) n FROM analysis_tasks').get().n,
    links: db.prepare('SELECT COUNT(*) n FROM batch_process_windows WHERE window_type=\'steady\'').get().n,
    nodes: db.prepare('SELECT COUNT(*) n FROM cp_graph_nodes').get().n,
    edges: db.prepare('SELECT COUNT(*) n FROM cp_graph_edges').get().n,
  });
  const dxfPayload = {
    process_code: PC, file_handle: 'q3-handle-000000000000000000000000',
    confirmation_nonce: 'q3-nonce-0000000000000000000000000', confirmation_version: 1,
    expected_file_sha256: 'd'.repeat(64),
    nodes: [
      { temp_id: 'q3-n1', display_name: 'Q3反应器', node_type: 'reactor', x: 1, y: 2, z: 0 },
      { temp_id: 'q3-n2', display_name: 'Q3泵', node_type: 'pump', x: 3, y: 4, z: 0 },
    ],
    edges: [{ from_temp_id: 'q3-n1', to_temp_id: 'q3-n2', edge_type: 'material' }],
  };
  const beforeDxf = chainSnapshot();
  db.exec(`CREATE TRIGGER q3_fail_edge BEFORE INSERT ON cp_graph_edges
    BEGIN SELECT RAISE(ABORT, 'Q3_EDGE_FAILURE'); END`);
  const actor = { userId, username: 'q3_admin', name: 'Q3 管理员', role: 'admin', displayName: 'Q3 管理员' };
  assert.throws(() => dxfImportCommitService.commit(dxfPayload, actor), /Q3_EDGE_FAILURE/,
    'NEG-6: 注入的边写故障必须真的抛错');
  assert.deepStrictEqual(chainSnapshot(), beforeDxf,
    'NEG-6: 边提交失败必须全回滚，且不得动到回执/批次/任务/链接');
  db.exec('DROP TRIGGER q3_fail_edge');
  const dxfOk = dxfImportCommitService.commit(dxfPayload, actor);
  assert.strictEqual(dxfOk.inserted_edges, 1, 'NEG-6: 移除故障后同 payload 必须可无残留重试');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM cp_graph_nodes').get().n, beforeDxf.nodes + 2,
    'NEG-6: 重试后节点只落一份');
  console.log('NEG-6 通过：DXF 边提交失败整事务回滚、链路零污染、可无残留重试');

  // ── NEG-7 事务失败：导入中途失败无残留，重试同一文件成功 ─────────────────────
  const dcsFile3 = writeDcsCsv('DCS_Q3_0605.csv', '2026-06-05');
  const sha3 = crypto.createHash('sha256').update(fs.readFileSync(dcsFile3)).digest('hex');
  const beforeFail = {
    receipts: db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n,
    samples: db.prepare('SELECT COUNT(*) n FROM historian_observation_sources').get().n,
  };
  const ghost = '00000000-0000-4000-8000-000000000000';
  await assert.rejects(() => hist.importFile({
    filePath: dcsFile3, layout: 'wide', operatorName: OPERATOR,
    mappingPlan: {
      local_only: true, header_fingerprint_sha256: 'e'.repeat(64),
      source_profile: {
        profile_id: ghost, version: 1, process_code: PC, source_system_code: 'DCS-GHOST',
        source_system_name: '不存在的来源档案', current_mapping_revision: 99,
        header_fingerprint_sha256: 'e'.repeat(64),
      },
      source_profile_candidates: [], controlled_template: null,
      decisions: [{
        raw_tag: 'TI-Q3.PV', source_unit: null, method: 'APPROVED_PROFILE_EXACT',
        reason: { code: 'APPROVED_PROFILE_EXACT', message: '伪造的已审批映射' },
        evidence: [], candidates: [], disposition: 'AUTO_APPLY',
        applied_mapping: {
          field_code: 'q3_temp', scale_factor: 1, offset_value: 0, source_unit: null, target_unit: null,
          profile_id: ghost, profile_version: 1, mapping_revision: 99, template_id: null, template_version: null,
        },
      }],
      summary: { total: 1, auto_apply: 1, needs_confirmation: 0, blocked: 0, disposition: 'AUTO_APPLY' },
    },
  }), 'NEG-7: 注入的事务中途失败必须真的抛错');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, beforeFail.receipts,
    'NEG-7: 中途失败不得残留回执');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_sources').get().n, beforeFail.samples,
    'NEG-7: 中途失败不得残留规范观测来源');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches WHERE file_sha256=?').get(sha3).n, 0,
    'NEG-7: 失败文件的 SHA 不得被登记，否则重试会被误判为已导入而永久卡死');
  const retry = await hist.importFile({ filePath: dcsFile3, layout: 'wide', operatorName: OPERATOR });
  assert.ok(retry.batchId, 'NEG-7: 中途失败后重试同一文件必须成功');
  console.log('NEG-7 通过：导入事务中途失败零残留，同一文件可安全重试');

  // ── TC61-E2E-009（V6.7 J28）：训练收据必须写训练的真实结果 ──────────────────
  // `/train` 返回 ok 只代表**入池**成功；训练在侧车后台线程里跑，失败（样本不足、
  // 未配置 Schema…）此前只写在 ml.log 里——首客真机上因此出现「界面已确认 + 收据
  // validated + 审计成功」而模型根本不存在。本段把训练结果替身改成失败，
  // 断言收据如实记 failed 并带回侧车原话。
  // 放在全链最后：它会新确认一个稳态窗，早放会改变后续用例的对齐前提。
  {
    const previousOutcome = trainingOutcome;
    trainingOutcome = { trained: false, timedOut: false, status: 'failed', message: '有效样本不足（当前 1 条，至少需要 5 条）', metrics: {}, modelLoaded: false, sampleCount: 1 };
    const detectedAgain = hist.detectSteadyWindows(dcsReport.batchId, { windowHours: 1, stepMinutes: 45 }, PC);
    const failWin = (detectedAgain.windows || []).find(w => w.status === 'candidate') || detectedAgain.windows[0];
    assert.ok(failWin, "009: 需要一个候选窗来驱动训练失败路径");
    const failed = await withAdmissionApproval(() => confirmLabeled(failWin.window_id));
    assert.strictEqual(failed.training_shortfalls.length, 1, '009: 带标入池后的训练失败必须在回执上反映');
    const failedRun = db.prepare(
      "SELECT * FROM model_training_runs WHERE source_reference LIKE 'candidate:%' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(failedRun.status, 'failed',
      '009: 训练真的失败时收据必须记 failed——拿入池成功当训练成功，等于界面/数据/审计三侧一起说假话');
    assert.ok(/样本不足/.test(failedRun.failure_reason || ''),
      '009: 失败原因必须带回侧车原话，否则用户只看到"失败"却不知道差在哪');
    trainingOutcome = previousOutcome;
    console.log('TC61-E2E-009 通过：训练失败时收据记 failed 并带回原因，不把入池成功当训练成功');
  }

  // ── 收口：审计哈希链在全链跑完后仍完整 ──────────────────────────────────────
  assert.strictEqual(auditRepository.verifyChain().ok, true, '全链跑完后审计哈希链必须完整');
  console.log('V6.1 Q3 全链 E2E：9 条链路用例 + 7 类反例注入全部通过');
}

main()
  .then(() => { process.exitCode = 0; })
  .catch(error => { console.error('Q3 全链 E2E 失败:', error); process.exitCode = 1; })
  .then(() => {
    try { if (database) database.closeDatabase(); } catch { /* ignore */ }
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* 系统临时目录自行回收 */ }
    app.exit(process.exitCode || 0);
  });
