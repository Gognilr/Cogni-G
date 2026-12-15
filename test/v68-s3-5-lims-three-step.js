'use strict';

/**
 * V6.8 S3-5（复审 F5 后半）：化验文件纳入三步导入。
 *
 * ① 首份化验文件：服务端给出「化验项目 → 字段」逐项候选，操作员点选确认；第二份同格式文件零询问（同来源档案 + 映射版本）；
 *    同格式文件里新增的化验项目只问新增那一个。
 * ② 化验值按采样时间与 quality_lag_configs 时滞落到任务产品层（actual_value_number）：任务有证据时段 → 只取对应工况落在
 *    时段内的化验值；无证据时段 → 取最新一条；逐值 LAB_RESULT 血缘（来源 lims_import）经转换边连回文件行，可下钻；任务依据标为文件来源。
 * ②b 化验回执不套末段稳态选窗：不写证据窗、不写稳态窗、不发时序文件快照。
 * ③ 撤销映射版本后，受影响的回执与任务都被标记（任务经交接链接表找到）。
 * ④ 操作员不能新建字段定义：渲染层注入字段编码被 schema 拒；本工艺没有候选字段时只能阻断，字典与来源档案不变；
 *    仍有未确认项目时直接导入被服务端拒，库内零写入。
 * ⑤ 完成页「用这份数据建任务 / 补进已有任务」：服务端交接两种方式都通；时段内没有对应化验值时整体拒绝、不留残余。
 * ⑥ 原「导入 LIMS 化验文件」入口进入三步导入的化验分支（vm 加载真实页面脚本与真实面板脚本）。
 * 接线：化验导入提交后仍 nudge 编排器（S3-3）；三个新通道在 preload 有出口、确认通道用既有的严格 schema。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const norm = unit => String(unit || '').trim().toLowerCase();

const HEADER = '化验单号,采样时间,化验完成时间,审核状态,检测方法标准号,化验项目,检测值,单位';
function labCsv(rows) {
  return [HEADER, ...rows.map(r => [r.no, r.at, r.tested || r.at, '已审核', 'GB/T-S35', r.item, r.value, r.unit].join(','))].join('\n') + '\n';
}

/** 操作员按服务端候选逐项确认（第 0 个候选；ignore 里的化验项目选「不导入」）。 */
function choicesFor(plan, ignore = []) {
  return plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION').map(d => {
    if (ignore.includes(d.raw_tag)) return { raw_tag: d.raw_tag, skip: true };
    const cand = d.candidates[0];
    if (!cand.field_unit && !cand.requires_source_unit_confirmation) return { raw_tag: d.raw_tag, candidate_index: 0 };
    const unit = d.source_unit || cand.unit_options[0].unit_code;
    return { raw_tag: d.raw_tag, candidate_index: 0, source_unit: unit, unit_action: norm(unit) === norm(cand.field_unit) ? 'DIRECT' : 'CONVERT' };
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-5-'));
  let database;
  const originalRuntimeMode = process.env.COGNIG_RUNTIME_MODE;
  try {
    app.setPath('userData', dir);
    process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's35.db'));
    if (originalRuntimeMode === undefined) delete process.env.COGNIG_RUNTIME_MODE;
    else process.env.COGNIG_RUNTIME_MODE = originalRuntimeMode;
    const db = database.getDatabase();

    const { limsOperatorImportService } = require(path.join(root, 'dist', 'services', 'lims-operator-import-service'));
    const { taskImportHandoffService } = require(path.join(root, 'dist', 'services', 'task-import-handoff-service'));
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { persistTaskEvidenceWindow } = require(path.join(root, 'dist', 'services', 'task-evidence-window'));
    const { inspectTaskValueEvidence } = require(path.join(root, 'dist', 'services', 'task-value-evidence-service'));
    const { traceBack } = require(path.join(root, 'dist', 'services', 'data-provenance-service'));
    const { ConfirmOperatorMappingsSchema } = require(path.join(root, 'dist', 'services', 'operator-mapping-confirmation-service'));
    const { SourceMappingRevocationService } = require(path.join(root, 'dist', 'services', 'source-mapping-revocation-service'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));

    // ── 夹具：工艺、字段（别名 = 化验文件里的项目名）、图谱绑定、时滞策略、操作员 ──────────────
    const processCode = 's35proc';
    const emptyProcess = 's35empty';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S3-5 隔离回归工艺', 1)`).run(processCode);
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S3-5 无字段工艺', 1)`).run(emptyProcess);
    const actor = { userId: Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('v68-s3-5-operator','S3-5 操作员','x','admin',1)`).run().lastInsertRowid), operatorName: 'S3-5 操作员' };
    const field = { ron: 's35_ron', dens: 's35_dens', noise: 's35_noise', neo: 's35_neo', proc: 's35_proc_temp' };
    const addField = (code, name, unit, aliases, category = 'quality') => db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,data_type,field_category,process_code,aliases_json) VALUES (?,?,?,'number',?,?,?)`)
      .run(code, name, unit, category, processCode, JSON.stringify(aliases));
    addField(field.ron, 'S3-5 研究法辛烷值', '%', ['S35-RON']);
    addField(field.dens, 'S3-5 产品密度', '%', ['S35-DENS']);
    addField(field.noise, 'S3-5 杂项', '%', ['S35-OTHER']);
    addField(field.neo, 'S3-5 新增项', '%', ['S35-NEW']);
    addField(field.proc, 'S3-5 工艺温度', '%', ['S35-PROC'], 'process');
    const node = `s35-node-${Date.now()}`;
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,process_code,is_active) VALUES (?, 'sink', 'S3-5 回归节点', ?, 1)`).run(node, processCode);
    for (const code of [field.ron, field.dens, field.noise, field.neo]) {
      db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code) VALUES (?,?)').run(node, code);
    }
    // 辛烷值化验滞后 60–120 分钟；密度没有配置（时滞按 0）
    db.prepare(`INSERT INTO quality_lag_configs (quality_field_code,process_field_code,lag_minutes_min,lag_minutes_max,aggregation,enabled)
      VALUES (?,?,60,120,'mean',1)`).run(field.ron, field.proc);

    const files = {
      a: path.join(dir, 'lims-s35-a.csv'),
      b: path.join(dir, 'lims-s35-b.csv'),
      c: path.join(dir, 'lims-s35-c.csv'),
      empty: path.join(dir, 'lims-s35-empty.csv'),
    };
    fs.writeFileSync(files.a, labCsv([
      { no: 'S1', at: '2026-09-01 08:00:00', item: 'S35-RON', value: 92.1, unit: '%' },
      { no: 'S1', at: '2026-09-01 08:00:00', item: 'S35-DENS', value: 0.85, unit: '%' },
      { no: 'S1', at: '2026-09-01 08:00:00', item: 'S35-OTHER', value: 1.0, unit: '%' },
      { no: 'S2', at: '2026-09-01 12:00:00', item: 'S35-RON', value: 92.5, unit: '%' },
      { no: 'S2', at: '2026-09-01 12:00:00', item: 'S35-DENS', value: 0.86, unit: '%' },
    ]), 'utf8');
    fs.writeFileSync(files.b, labCsv([
      { no: 'S3', at: '2026-09-02 08:00:00', item: 'S35-RON', value: 93.0, unit: '%' },
      { no: 'S3', at: '2026-09-02 08:00:00', item: 'S35-DENS', value: 0.87, unit: '%' },
      { no: 'S3', at: '2026-09-02 08:00:00', item: 'S35-OTHER', value: 1.1, unit: '%' },
    ]), 'utf8');
    fs.writeFileSync(files.c, labCsv([
      { no: 'S4', at: '2026-09-03 08:00:00', item: 'S35-RON', value: 93.2, unit: '%' },
      { no: 'S4', at: '2026-09-03 08:00:00', item: 'S35-NEW', value: 5.5, unit: '%' },
    ]), 'utf8');
    fs.writeFileSync(files.empty, labCsv([
      { no: 'E1', at: '2026-09-04 08:00:00', item: 'S35-RON', value: 90, unit: '%' },
    ]), 'utf8');

    const decisionOf = (preview, rawTag) => preview.automaticMapping.plan.decisions.find(d => d.raw_tag === rawTag);
    const state = {};   // 跨用例共享：回执号 / 任务号

    // ═══ ① 首份询问对应、第二份零询问 ════════════════════════════════════════════
    await test('① 首份化验文件：逐项候选待确认；确认后同格式第二份零询问（已确认忽略的项目也不再问）', async () => {
      const first = await limsOperatorImportService.preview(files.a, processCode);
      assert.strictEqual(first.automaticMapping.status, 'READY');
      const plan = first.automaticMapping.plan;
      assert.strictEqual(plan.source_profile, null, '首份文件之前没有来源档案');
      assert.strictEqual(plan.summary.needs_confirmation, 3, '首份文件三个化验项目都要操作员确认');
      assert.strictEqual(plan.summary.auto_apply, 0);
      assert.strictEqual(plan.summary.blocked, 0);
      assert.ok(decisionOf(first, 'S35-RON').candidates.some(c => c.field_name === 'S3-5 研究法辛烷值'), '候选来自服务端字典');
      assert.deepStrictEqual({ records: first.summary.recordCount, items: first.summary.itemCount, samples: first.summary.sampleCount },
        { records: 5, items: 3, samples: 2 }, '文件概况计数');

      // 导入前必须先确认（服务端不放行未确认的计划）
      await assert.rejects(() => limsOperatorImportService.importFile({ filePath: files.a, processCode, operatorName: actor.operatorName, operatorUserId: actor.userId }),
        e => e.errorCode === 'LIMS_OPERATOR_MAPPING_PENDING');

      const confirmed = await limsOperatorImportService.confirmMappings({
        file_path: files.a, process_code: processCode, default_timezone: 'Asia/Shanghai', choices: choicesFor(plan, ['S35-OTHER']),
      }, actor);
      assert.strictEqual(confirmed.mapping_revision, 1);
      assert.strictEqual(confirmed.confirmed_columns, 2);
      assert.strictEqual(confirmed.ignored_columns, 1);
      assert.strictEqual(confirmed.preview.automaticMapping.plan.summary.needs_confirmation, 0, '确认后同一份文件不再有待确认项');

      const second = await limsOperatorImportService.preview(files.b, processCode);
      const s2 = second.automaticMapping.plan.summary;
      assert.deepStrictEqual({ needs: s2.needs_confirmation, auto: s2.auto_apply, ignored: s2.ignored, blocked: s2.blocked },
        { needs: 0, auto: 2, ignored: 1, blocked: 0 }, '第二份同格式文件：零询问，已确认的复用、已忽略的不再问');
      assert.strictEqual(second.automaticMapping.plan.source_profile.current_mapping_revision, 1);
    });

    await test('① 导入：回执 / 样本 / 逐值血缘同事务；冻结的映射版本就是驱动本次导入的那一版；忽略的项目不入库', async () => {
      const importedA = await limsOperatorImportService.importFile({ filePath: files.a, processCode, operatorName: actor.operatorName, operatorUserId: actor.userId });
      assert.strictEqual(importedA.inserted, 4, 'RON×2 + DENS×2；杂项被忽略');
      assert.strictEqual(importedA.lineageRecorded, 5, '四条字段值血缘及一条不导入项目的原值血缘');
      const ignoredRaw = db.prepare("SELECT original_value_json FROM data_lineage_records WHERE import_batch_id=? AND entity_type='lims_raw_record'").get(importedA.batchId);
      assert.strictEqual(JSON.parse(ignoredRaw.original_value_json).originalValue.itemName, 'S35-OTHER', '不导入也保留原始项目，供以后更正');
      state.batchA = importedA.batchId;
      const duplicatePreview=await limsOperatorImportService.preview(files.a,processCode);
      assert.equal(duplicatePreview.duplicate.batchId,importedA.batchId,'T12_LIMS_DUPLICATE_PREVIEW_ORIGINAL_RECEIPT');
      assert.equal(duplicatePreview.automaticMapping.plan,null,'T12_LIMS_DUPLICATE_NO_MAPPING_QUESTIONS');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_observation_contributions c JOIN historian_field_keys f USING(field_id) WHERE c.batch_id=? AND f.field_code=?').get(state.batchA, field.noise).n, 0, '被忽略的项目不得入库');
      const frozen = db.prepare('SELECT mapping_scope,mapping_revision,operator_user_id FROM historian_import_mapping_receipts WHERE batch_id=?').get(state.batchA);
      assert.deepStrictEqual({ scope: frozen.mapping_scope, rev: frozen.mapping_revision, uid: frozen.operator_user_id }, { scope: 'SCOPED', rev: 1, uid: actor.userId });
      const importedB = await limsOperatorImportService.importFile({ filePath: files.b, processCode, operatorName: actor.operatorName, operatorUserId: actor.userId });
      assert.strictEqual(importedB.inserted, 2, '第二份：零询问直接导入');
      state.batchB = importedB.batchId;
      await assert.rejects(() => limsOperatorImportService.importFile({ filePath: files.a, processCode, operatorName: actor.operatorName, operatorUserId: actor.userId }),
        e => e.errorCode === 'LIMS_FILE_ALREADY_IMPORTED' && e.duplicateBatchId === state.batchA, '重复文件被拒，并带回已有回执号供完成页接回');
    });

    // ═══ ② 落产品层 / 时滞 / 血缘可下钻；②b 不套末段稳态选窗 ═════════════════════════
    const actorHandoff = { user_id: actor.userId, name: actor.operatorName };
    await test('② 新建任务（无证据时段）：每个化验项目取最新一条落产品层 actual_value_number；任务依据为文件来源', () => {
      const created = taskImportHandoffService.handoff({ batch_id: state.batchA, process_code: processCode, mode: 'create', analysis_purpose: '化验对照', actor: actorHandoff });
      state.taskCreate = created.task_id;
      assert.strictEqual(created.source_kind, 'LIMS_LAB_RESULTS');
      assert.strictEqual(created.added_field_count, 2);
      assert.strictEqual(created.lab.basis, 'LATEST_SAMPLE');
      const rows = db.prepare('SELECT field_code,actual_value_number,current_value_number,data_source,sampled_at,unit FROM task_product_result_values WHERE task_id=? ORDER BY field_code')
        .all(created.task_id);
      assert.deepStrictEqual(rows.map(r => [r.field_code, r.actual_value_number]), [[field.dens, 0.86], [field.ron, 92.5]], '取最新一条，写在产品层 actual_value_number');
      assert.ok(rows.every(r => r.current_value_number === null && r.data_source === 'lab_report' && r.unit === '%'));
      for (const table of ['task_process_metric_values', 'task_raw_material_metric_values']) {
        assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE task_id=?`).get(created.task_id).n, 0, `${table} 不得有化验值`);
      }
      assert.strictEqual(inspectTaskValueEvidence(created.task_id, null).basis, 'file_source', '证据依据如实标为文件来源');
    });

    await test('② 逐值血缘（来源 lims_import）：LAB_RESULT / FILE，经转换边连回化验值自己的血缘，再下钻到文件行', () => {
      const rows = db.prepare('SELECT id,field_code FROM task_product_result_values WHERE task_id=? ORDER BY field_code').all(state.taskCreate);
      const batchSha = db.prepare('SELECT file_sha256 FROM historian_import_batches WHERE batch_id=?').get(state.batchA).file_sha256;
      for (const row of rows) {
        const cell = db.prepare(`SELECT id,source_system,acquisition_source,source_locator,import_batch_id,original_value_json FROM data_lineage_records
          WHERE entity_type='task_product_result_value' AND entity_id=?`).get(String(row.id));
        assert.ok(cell, `${row.field_code} 的任务格子必须有逐值血缘`);
        assert.strictEqual(JSON.parse(cell.original_value_json).dataClass, 'LAB_RESULT');
        assert.strictEqual(cell.source_system, 'LIMS_FILE_EXPORT');
        assert.strictEqual(cell.acquisition_source, 'FILE');
        const locator = JSON.parse(cell.source_locator);
        assert.strictEqual(locator.origin, 'lims_import');
        assert.strictEqual(locator.value_column, 'actual_value_number');
        assert.strictEqual(locator.target_row_id, row.id);
        const trace = traceBack(cell.id);
        assert.ok(trace.transformations.some(t => t.transformationType === 'lims_lag_alignment'), '必须经「化验时滞对齐」转换边连回样本血缘');
        assert.ok(trace.roots.some(r => r.sourceSystem === 'LIMS_FILE_EXPORT' && r.sourceFileSha256 === batchSha
          && r.importBatchId === state.batchA && String(r.sourceLocator).startsWith('lims-s35-a.csv#')),
        `${row.field_code}：必须能下钻到源文件那一行（文件 SHA + 行号）`);
        const consumption = db.prepare("SELECT 1 FROM data_usage_links WHERE lineage_id=? AND consumer_type='task' AND consumer_id=?").get(cell.id, String(state.taskCreate));
        assert.ok(consumption, '任务消费该血缘必须登记');
      }
    });

    await test('② 时滞：任务有证据时段 → 只取「对应工况落在时段内」的化验值（辛烷值滞后 60–120 分钟）', () => {
      const draft = taskRepository.createTask({
        task_name: 'S3-5 已有任务（带证据时段）', task_type: 'current_optimization', task_source: 'manual_create',
        confidentiality_level: 'normal', target_summary: 's35', creator_name: actor.operatorName, creator_user_id: actor.userId,
        process_code: processCode, production_batch_id: null,
      });
      state.taskAttach = Number(draft.id);
      assert.ok(persistTaskEvidenceWindow(db, state.taskAttach, '2026-09-01T06:00:00', '2026-09-01T07:00:00', 'file_import_range'));
      const result = taskImportHandoffService.handoff({ batch_id: state.batchA, process_code: processCode, mode: 'attach', task_id: state.taskAttach, analysis_purpose: '时滞对齐', actor: actorHandoff });
      assert.strictEqual(result.lab.basis, 'LAG_ALIGNED_TO_EVIDENCE_WINDOW');
      assert.strictEqual(result.added_field_count, 1, '只有辛烷值的对应工况落在 [06:00,07:00]');
      assert.deepStrictEqual(result.omitted_field_names, ['S3-5 产品密度'], '密度没有时滞，其化验时刻不在时段内 → 如实列为未补入');
      const ron = db.prepare('SELECT actual_value_number,sampled_at FROM task_product_result_values WHERE task_id=? AND field_code=?').get(state.taskAttach, field.ron);
      assert.deepStrictEqual({ v: ron.actual_value_number, at: ron.sampled_at }, { v: 92.1, at: '2026-09-01T08:00:00' }, '08:00 的化验反映 06:00–07:00 的工况');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_product_result_values WHERE task_id=? AND field_code=?').get(state.taskAttach, field.dens).n, 0);
      const link = db.prepare('SELECT mode FROM task_import_handoff_links WHERE batch_id=? AND task_id=?').get(state.batchA, state.taskAttach);
      assert.strictEqual(link.mode, 'attach');
    });

    await test('②b 化验回执不套末段稳态选窗：不写证据窗 / 稳态窗 / 时序文件快照；选窗预览对化验回执返回空', () => {
      const window = db.prepare('SELECT evidence_window_start AS s,evidence_window_end AS e,evidence_window_source AS src FROM analysis_tasks WHERE id=?').get(state.taskCreate);
      assert.deepStrictEqual({ s: window.s, e: window.e, src: window.src }, { s: null, e: null, src: null }, '新建任务不得被写入证据时段');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM steady_state_windows WHERE task_id=?').get(state.taskCreate).n, 0);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_file_evidence_snapshots WHERE task_id IN (?,?)').get(state.taskCreate, state.taskAttach).n, 0, '化验回执不发时序文件快照');
      assert.strictEqual(taskImportHandoffService.previewEvidenceWindow(state.batchA, processCode, 'auto'), null);
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED' AND action_target_id=? ORDER BY id DESC").get(state.taskAttach);
      const detail = JSON.parse(audit.detail_json);
      assert.strictEqual(detail.evidence_window, null);
      assert.strictEqual(detail.lab.basis, 'LAG_ALIGNED_TO_EVIDENCE_WINDOW');
    });

    // ═══ ⑤ 完成页建任务 / 补进已有任务：时段内无对应化验值 → 整体拒绝 ═════════════════════
    await test('⑤ 补进已有任务：证据时段内没有对应化验值 → 整体拒绝，任务与交接链接零残余；已有数据的字段不被覆盖', () => {
      const far = taskRepository.createTask({
        task_name: 'S3-5 远期证据时段任务', task_type: 'current_optimization', task_source: 'manual_create',
        confidentiality_level: 'normal', target_summary: 's35', creator_name: actor.operatorName, creator_user_id: actor.userId,
        process_code: processCode, production_batch_id: null,
      });
      persistTaskEvidenceWindow(db, Number(far.id), '2026-12-01T00:00:00', '2026-12-01T06:00:00', 'file_import_range');
      assert.throws(() => taskImportHandoffService.handoff({ batch_id: state.batchA, process_code: processCode, mode: 'attach', task_id: Number(far.id), analysis_purpose: '远期', actor: actorHandoff }),
        e => e.errorCode === 'B5_RECEIPT_HAS_NO_ANALYSIS_DATA');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_product_result_values WHERE task_id=?').get(Number(far.id)).n, 0);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links WHERE task_id=?').get(Number(far.id)).n, 0);
      // 已有化验值的任务（state.taskCreate 已有产品层数据）再补同回执 → 幂等回放；换另一个回执补同字段 → 冲突拒绝
      const replay = taskImportHandoffService.handoff({ batch_id: state.batchA, process_code: processCode, mode: 'create', analysis_purpose: '化验对照', actor: actorHandoff });
      assert.strictEqual(replay.idempotent_replay, true);
      assert.strictEqual(replay.task_id, state.taskCreate);
      assert.throws(() => taskImportHandoffService.handoff({ batch_id: state.batchB, process_code: processCode, mode: 'attach', task_id: state.taskCreate, analysis_purpose: '重复补入', actor: actorHandoff }),
        e => e.errorCode === 'B5_TASK_FIELD_CONFLICT', '任务里已有该字段的化验值：不得覆盖');
      assert.strictEqual(db.prepare('SELECT actual_value_number AS v FROM task_product_result_values WHERE task_id=? AND field_code=?').get(state.taskCreate, field.ron).v, 92.5);
    });

    // ═══ ④ 操作员不能新建字段定义 ════════════════════════════════════════════════════
    await test('④ 渲染层不得注入字段编码 / 新字段：确认入参 schema 严格拒绝', () => {
      const base = { file_path: files.a, process_code: processCode, default_timezone: 'Asia/Shanghai', choices: [{ raw_tag: 'S35-RON', candidate_index: 0, source_unit: '%', unit_action: 'DIRECT' }] };
      assert.strictEqual(ConfirmOperatorMappingsSchema.safeParse(base).success, true);
      assert.strictEqual(ConfirmOperatorMappingsSchema.safeParse({ ...base, field_code: 's35_ron' }).success, false);
      assert.strictEqual(ConfirmOperatorMappingsSchema.safeParse({ ...base, new_field: { field_name: '凭空新字段', unit: '%' } }).success, false);
      assert.strictEqual(ConfirmOperatorMappingsSchema.safeParse({ ...base, choices: [{ raw_tag: 'S35-RON', candidate_index: 0, field_name: '凭空新字段' }] }).success, false);
      const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'lims-import.ts'), 'utf8');
      assert.match(ipc, /'limsImport:confirmOperatorMappings'[\s\S]*?parseIpcInput\(ConfirmOperatorMappingsSchema, raw\)/, '化验确认通道必须用严格 schema');
      assert.ok(!/dict\.|field_dictionary|upsertField/i.test(ipc.slice(ipc.indexOf("'limsImport:previewOperator'"), ipc.indexOf("'limsImport:listForAlignment'"))),
        '三步导入的三个通道里不得出现写字段字典的调用');
    });

    await test('④ 本工艺没有候选字段：只能阻断，确认被服务端拒，字典 / 来源档案 / 映射版本不变（不会替操作员新建字段）', async () => {
      const dictBefore = db.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n;
      const profilesBefore = db.prepare('SELECT COUNT(*) AS n FROM source_profiles').get().n;
      const revisionsBefore = db.prepare('SELECT COUNT(*) AS n FROM source_profile_mapping_revisions').get().n;
      const preview = await limsOperatorImportService.preview(files.empty, emptyProcess);
      assert.strictEqual(preview.automaticMapping.status, 'READY');
      const decision = preview.automaticMapping.plan.decisions[0];
      assert.deepStrictEqual({ disposition: decision.disposition, code: decision.reason.code }, { disposition: 'BLOCKED', code: 'NO_CANDIDATE_FIELD' });
      await assert.rejects(() => limsOperatorImportService.confirmMappings({
        file_path: files.empty, process_code: emptyProcess, default_timezone: 'Asia/Shanghai', choices: [{ raw_tag: 'S35-RON', candidate_index: 0 }],
      }, actor), e => /^OPERATOR_MAPPING_/.test(e.errorCode));
      await assert.rejects(() => limsOperatorImportService.importFile({ filePath: files.empty, processCode: emptyProcess, operatorName: actor.operatorName, operatorUserId: actor.userId }),
        e => e.errorCode === 'LIMS_OPERATOR_MAPPING_PENDING');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, dictBefore);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM source_profiles').get().n, profilesBefore);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM source_profile_mapping_revisions').get().n, revisionsBefore);
    });

    await test('④ 同格式文件里新增的化验项目只问新增那一个；未确认前直接导入被服务端拒，库内零写入', async () => {
      const preview = await limsOperatorImportService.preview(files.c, processCode);
      const s = preview.automaticMapping.plan.summary;
      assert.deepStrictEqual({ needs: s.needs_confirmation, auto: s.auto_apply }, { needs: 1, auto: 1 }, '已确认的辛烷值复用，只问新增的那一项');
      assert.strictEqual(decisionOf(preview, 'S35-NEW').disposition, 'NEEDS_CONFIRMATION');
      const samplesBefore = db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n;
      const batchesBefore = db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n;
      await assert.rejects(() => limsOperatorImportService.importFile({ filePath: files.c, processCode, operatorName: actor.operatorName, operatorUserId: actor.userId }),
        e => e.errorCode === 'LIMS_OPERATOR_MAPPING_PENDING');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n, samplesBefore);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n, batchesBefore);
    });

    // ═══ ③ 撤销映射版本 → 受影响回执 / 任务被标记 ═══════════════════════════════════
    await test('③ 撤销映射版本：受影响回执与任务（经交接链接表找到）都被标记；撤销后同来源文件不再被自动复用', async () => {
      const profile = db.prepare(`SELECT profile_id,version,current_mapping_revision FROM source_profiles WHERE process_code=? AND status='approved'`).get(processCode);
      const revocation = new SourceMappingRevocationService(db, {
        write(event) {
          auditRepository.writeAuditLog({ action_code: event.actionCode, action_target_type: event.targetType, action_target_uuid: event.targetId,
            operator_name: event.actor.operatorName, detail_json: JSON.stringify(event.detail) });
        },
      }).revoke({ profile_id: profile.profile_id, profile_version: profile.version, mapping_revision: profile.current_mapping_revision, reason: 'S3-5 门：撤销首份确认的映射' }, actor);
      assert.strictEqual(revocation.affected_receipt_count, 2, '两份化验回执都用了这一版映射');
      assert.strictEqual(revocation.affected_task_count, 2, '建任务 / 补进已有任务的两个任务都要标出');
      const tasks = db.prepare('SELECT task_id FROM source_mapping_revision_revocation_tasks WHERE revocation_id=? ORDER BY task_id').all(revocation.revocation_id).map(r => r.task_id);
      assert.deepStrictEqual(tasks, [state.taskCreate, state.taskAttach].sort((a, b) => a - b));
      const receipts = db.prepare('SELECT batch_id FROM source_mapping_revision_revocation_receipts WHERE revocation_id=? ORDER BY batch_id').all(revocation.revocation_id).map(r => r.batch_id);
      assert.deepStrictEqual(receipts, [state.batchA, state.batchB].sort((a, b) => a - b));
      // V6.9 I3b（G7）：撤销后不得再自动复用已撤销的映射版本——档案退回上一有效版本（这里没有 ⇒ 0，未确认），
      // 同格式文件重新走确认；此前断言的「BLOCKED」正是撤销后该格式永久导不进的缺陷。
      assert.strictEqual(db.prepare('SELECT current_mapping_revision AS r FROM source_profiles WHERE profile_id=? AND version=?')
        .get(profile.profile_id, profile.version).r, 0, '没有更早的有效版本时档案应回到未确认');
      const afterFile=path.join(dir,'lims-s35-after-revocation.csv');
      fs.writeFileSync(afterFile,fs.readFileSync(files.b,'utf8')+'\n'); // New file receipt; same columns still require reconfirmation after revocation.
      const after = await limsOperatorImportService.preview(afterFile, processCode);
      assert.notStrictEqual(after.automaticMapping.status, 'BLOCKED', `撤销后同格式文件不得被阻断：${after.automaticMapping.blockReason || ''}`);
      assert.ok(!(after.automaticMapping.plan.decisions || []).some(d => d.disposition === 'AUTO_APPLY'), '撤销后不得再自动复用已撤销的映射版本');
      await assert.rejects(() => limsOperatorImportService.importFile({ filePath: afterFile, processCode, operatorName: actor.operatorName, operatorUserId: actor.userId }),
        e => e.errorCode === 'LIMS_OPERATOR_MAPPING_PENDING', '撤销后须先重新确认才能导入');
    });

    // ═══ 复核第一轮：⑦ 分层 / ⑧ 与时序交接同表 / ⑨ 台账实绩回填 ═══════════════════════════════
    const layerProc = 's35layer';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S3-5 分层回归工艺', 1)`).run(layerProc);
    const LF = { sample: 's35l_sample', source: 's35l_source', sink: 's35l_sink', dev: 's35l_dev', free: 's35l_free' };
    const layerNodeTypes = { sample: 'sample', source: 'source', sink: 'sink', dev: 'unit' };
    for (const [key, code] of Object.entries(LF)) {
      db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,data_type,field_category,process_code,aliases_json) VALUES (?,?,'%','number','quality',?,?)`)
        .run(code, 'S3-5 分层 ' + key, layerProc, JSON.stringify(['L-' + key.toUpperCase()]));
      if (layerNodeTypes[key]) {
        const nodeId = 's35l-node-' + key;
        db.prepare("INSERT INTO cp_graph_nodes (node_id,node_type,display_name,process_code,is_active) VALUES (?,?,?,?,1)").run(nodeId, layerNodeTypes[key], 'S3-5 分层节点 ' + key, layerProc);
        db.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code) VALUES (?,?)').run(nodeId, code);
      }
    }
    const layerFile = path.join(dir, 'lims-s35-layer.csv');
    fs.writeFileSync(layerFile, labCsv(['sample', 'source', 'sink', 'dev'].map((key, i) => (
      { no: 'L1', at: '2026-09-10 08:00:00', item: 'L-' + key.toUpperCase(), value: 10 + i, unit: '%' }))), 'utf8');   // free 没有图谱绑定：操作员流程里它是冲突候选，不会出现在文件里
    const TABLES = {
      task_process_metric_values: 'field_code', task_raw_material_metric_values: 'field_code',
      task_product_result_values: 'field_code', task_stage_result_values: 'result_code',
    };
    const tablesOf = (taskId, code) => Object.entries(TABLES)
      .filter(([table, key]) => db.prepare('SELECT 1 FROM ' + table + ' WHERE task_id=? AND ' + key + '=?').get(taskId, code)).map(([table]) => table);
    const ENTITY = { task_process_metric_values: 'task_process_metric_value', task_raw_material_metric_values: 'task_raw_material_metric_value',
      task_product_result_values: 'task_product_result_value', task_stage_result_values: 'task_stage_result_value' };
    const VALUE_COLUMN = { task_process_metric_values: 'actual_value', task_raw_material_metric_values: 'value_number',
      task_product_result_values: 'actual_value_number', task_stage_result_values: 'current_value_number' };
    await (async () => {
      const preview = await limsOperatorImportService.preview(layerFile, layerProc);
      assert.strictEqual(preview.automaticMapping.status, 'READY');
      await limsOperatorImportService.confirmMappings({
        file_path: layerFile, process_code: layerProc, default_timezone: 'Asia/Shanghai', choices: choicesFor(preview.automaticMapping.plan),
      }, actor);
      const imported = await limsOperatorImportService.importFile({ filePath: layerFile, processCode: layerProc, operatorName: actor.operatorName, operatorUserId: actor.userId });
      state.layerBatch = imported.batchId;
    })();

    await test('⑦ 化验落层与时序交接同规则：sample → 中间产物层（result_code / current_value_number），source → 原料层，sink 与未绑定 → 产品层，其余设备 → 工艺层', () => {
      const created = taskImportHandoffService.handoff({ batch_id: state.layerBatch, process_code: layerProc, mode: 'create', analysis_purpose: '分层', actor: actorHandoff });
      state.layerTask = created.task_id;
      const expected = { sample: 'task_stage_result_values', source: 'task_raw_material_metric_values', sink: 'task_product_result_values',
        dev: 'task_process_metric_values' };
      for (const [key, table] of Object.entries(expected)) {
        assert.deepStrictEqual(tablesOf(created.task_id, LF[key]), [table], key + ' 必须只落在 ' + table);
        assert.strictEqual(created.lab.tables[LF[key]], table);
        const keyColumn = TABLES[table];
        const row = db.prepare('SELECT id, ' + VALUE_COLUMN[table] + ' AS v FROM ' + table + ' WHERE task_id=? AND ' + keyColumn + '=?').get(created.task_id, LF[key]);
        assert.strictEqual(row.v, 10 + ['sample', 'source', 'sink', 'dev'].indexOf(key), key + ' 的值写在 ' + VALUE_COLUMN[table]);
        const cell = db.prepare('SELECT source_locator FROM data_lineage_records WHERE entity_type=? AND entity_id=?').get(ENTITY[table], String(row.id));
        assert.ok(cell, key + ' 的血缘 entityType 必须是目标表对应的类型');
        const locator = JSON.parse(cell.source_locator);
        assert.deepStrictEqual([locator.target_table, locator.value_column], [table, VALUE_COLUMN[table]], '定位里的表与列如实');
      }
      assert.strictEqual(require(path.join(root, 'dist', 'services', 'lims-lab-handoff')).labLayerFor(db, LF.free), 'product', '没有图谱绑定的化验项目落产品层');
      assert.strictEqual(inspectTaskValueEvidence(created.task_id, null).basis, 'file_source', '各层的化验值证据依据都是文件来源');
    });

    await test('⑧ 同一字段经时序交接与经化验交接落在同一张表（分层规则只有一份实现）', () => {
      const receiptService = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
      const crypto = require('crypto');
      const start = new Date('2026-09-20T00:00:00.000Z');
      const end = new Date(start.getTime() + 3_600_000);
      const sha = crypto.createHash('sha256').update('S3-5 layer timeseries').digest('hex');
      const tsBatch = receiptService.writeImportReceipt({
        fileName: 's35-layer-ts.csv', fileSha256: sha, rowCount: 12, timeFrom: start.toISOString(), timeTo: end.toISOString(), status: 'imported',
        importedBy: actor.operatorName, processCode: layerProc, sourceDeclaredBy: actor.operatorName, sourceDeclaredAt: new Date().toISOString(),
      }, db);
      const bound = ['sample', 'source', 'sink', 'dev'].map(key => LF[key]);
      const lineage = receiptService.recordAggregateFileLineage({
        batchId: tsBatch, fileName: 's35-layer-ts.csv', fileSha256: sha, sourceSystem: 'DCS_FILE_EXPORT', declaredBy: actor.operatorName,
        declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'B',
        fields: bound.map((code, i) => ({ fieldCode: code, tag: 'TS-' + i, firstTimestamp: start.toISOString() })),
      }, db);
      assert.strictEqual(lineage.records, 4);
      const raw = require(path.join(root,'dist/services/historian-raw-layer'));
      const byTag = new Map();
      bound.forEach((code,index) => { const tag='TS-'+index; byTag.set(tag,{field_code:code,scale:1,offset:0});
        raw.writeRawColumn(db,tsBatch,{tag,columnIndex:index},[1,2,3].map((value,i)=>({sampledAt:new Date(start.getTime()+i*20*60_000).toISOString().slice(0,19),value}))); });
      db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES(?,NULL,'IMPORT',?)").run(tsBatch,new Date().toISOString());
      db.transaction(()=>raw.deriveReceiptFields(db,tsBatch,{byTag,ignored:new Set()},new Set(bound)))();
      const ts = taskImportHandoffService.handoff({ batch_id: tsBatch, process_code: layerProc, mode: 'create', analysis_purpose: '时序对照', actor: actorHandoff, window_mode: 'whole_file' });
      assert.strictEqual(ts.source_kind, 'HISTORIAN_TIMESERIES');
      const seen = new Set();
      for (const code of bound) {
        const viaTs = tablesOf(ts.task_id, code);
        const viaLab = tablesOf(state.layerTask, code);
        assert.strictEqual(viaTs.length, 1);
        assert.deepStrictEqual(viaLab, viaTs, code + '：经时序交接与经化验交接必须落在同一张表');
        seen.add(viaTs[0]);
      }
      assert.strictEqual(seen.size, 4, '四个绑定字段正好覆盖四张值表');
      const placement = fs.readFileSync(path.join(root, 'src', 'services', 'task-layer-placement.ts'), 'utf8');
      const hist = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
      const lab = fs.readFileSync(path.join(root, 'src', 'services', 'lims-lab-handoff.ts'), 'utf8');
      assert.ok(/layerForBinding/.test(placement) && /layerForBinding\(bind\)/.test(hist) && /layerForBinding\(bind\)/.test(lab), '两条路径都调用同一个分层函数');
      assert.ok(!/node_type\s*===/.test(lab), '化验路径不得自带分层副本');
    });

    await test('⑨ 化验落值回填预测台账实绩（与 RV2 同口径）；取不到具名回录人时不回填', () => {
      // 台账行只要求模型注册行存在：最小夹具（关外键，训练证据行不是本门要验的东西）
      db.pragma('foreign_keys = OFF');
      db.prepare("INSERT INTO ml_model_registry(id,model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(35, 's35-gate', layerProc, 3535, 's35-run', 'd'.repeat(64), 'e'.repeat(64), '{}', '{}', '{}', 'candidate', 'S3-5 门');
      db.pragma('foreign_keys = ON');
      const { predictionObservationService } = require(path.join(root, 'dist', 'services', 'prediction-observation-service'));
      const labModule = require(path.join(root, 'dist', 'services', 'lims-lab-handoff'));
      const mkTask = name => Number(taskRepository.createTask({
        task_name: name, task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 's35',
        creator_name: actor.operatorName, creator_user_id: actor.userId, process_code: layerProc, production_batch_id: null }).id);
      const openObservation = (taskId, code) => predictionObservationService.recordPrediction(
        { model_registry_id: 35, task_id: taskId, target_field_code: code, predicted_value: 9, predicted_lower: 8, predicted_upper: 12 }, 'gate');
      const actualOf = id => db.prepare('SELECT actual_value,error_value FROM prediction_observations WHERE id=?').get(id);

      // 具名操作员（三步导入交接）：回填
      const named = mkTask('S3-5 台账回填');
      const obsSink = openObservation(named, LF.sink); const obsSample = openObservation(named, LF.sample);
      const result = taskImportHandoffService.handoff({ batch_id: state.layerBatch, process_code: layerProc, mode: 'attach', task_id: named, analysis_purpose: '台账', actor: actorHandoff });
      assert.deepStrictEqual(result.lab.ledger.filled.sort(), [LF.sample, LF.sink].sort(), '有未回填台账行的目标字段都要回填');
      assert.strictEqual(actualOf(obsSink.id).actual_value, 12);
      assert.strictEqual(actualOf(obsSample.id).actual_value, 10);
      assert.strictEqual(actualOf(obsSink.id).error_value, 3, '误差由服务端按预测现算');
      const audit = JSON.parse(db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED' AND action_target_id=? ORDER BY id DESC").get(named).detail_json);
      assert.deepStrictEqual(audit.lab.ledger.filled.sort(), [LF.sample, LF.sink].sort(), '审计里留回填结果');

      // 无具名操作员：值照写，台账不回填，原因如实列出
      const anonymous = mkTask('S3-5 台账不回填');
      const obsAnon = openObservation(anonymous, LF.sink);
      const selection = labModule.selectLabValues(db, state.layerBatch, layerProc, null);
      const receipt = db.prepare('SELECT batch_id,file_name,file_sha256 FROM historian_import_batches WHERE batch_id=?').get(state.layerBatch);
      const written = db.transaction(() => labModule.writeLabValuesToTask(db, { taskId: anonymous, processCode: layerProc, receipt, selection, actor: { user_id: actor.userId, name: '  ' } }))();
      assert.strictEqual(written.ledger.filled.length, 0);
      assert.ok(written.ledger.skipped.some(item => item.field_code === LF.sink && item.reason === 'ACTOR_UNKNOWN'));
      assert.strictEqual(actualOf(obsAnon.id).actual_value, null, '不拿别人顶替回录人');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_product_result_values WHERE task_id=? AND field_code=?').get(anonymous, LF.sink).n, 1, '任务值本身照常写入');
    });

    // ═══ ⑥ 入口与面板（vm 加载真实脚本）═══════════════════════════════════════════════
    function bootPage(role) {
      const page = { innerHTML: '' };
      const content = { innerHTML: '' };
      const store = {};
      const calls = { render: 0, pick: [], legacyPick: 0, legacyPreview: 0 };
      const env = loadRenderer(['src/renderer/pages/page-data-gateway.js'], {
        currentUserInfo: { role },
        getPageContentEl: () => page,
        showSkeleton: () => {},
        ensureFieldMeta: async () => {},
        document: { getElementById: id => (id === 'dgTabContent' ? content : (id === 'dgOperatorImportHost' && /dgOperatorImportHost/.test(content.innerHTML) ? {} : null)), querySelectorAll: () => [] },
        window: {
          localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
          api: {
            graph: { listProcesses: async () => ({ ok: true, data: [] }) }, process: { list: async () => ({ ok: true, data: [] }) },
            dict: { listFields: async () => ({ ok: true, data: [] }) },
            limsImport: { pickFile: async () => { calls.legacyPick++; return { ok: true, data: 'x.csv' }; }, preview: async () => { calls.legacyPreview++; return { ok: false }; } },
          },
          GwOperatorImport: { render: () => { calls.render++; }, pickFile: kind => { calls.pick.push(kind); } },
        },
      });
      return { env, page, content, store, calls };
    }
    const viewOf = env => env.context._dgPipelineView;
    const tabOf = env => env.context._dgActiveTab;

    await test('⑥ 入口：「导入 LIMS 化验文件」→ 回到三步导入视图（化验分支），不再走管理员专用的另一套 LIMS 预览', async () => {
      const s = bootPage('admin');
      s.env.window.dgShowAdvanced(); await settle();
      s.env.window.dgSwitchTab('import'); await settle();
      assert.ok(s.content.innerHTML.includes('data-act="dg.pipelinePickLims"') || tabOf(s.env) === 'import');
      s.env.window.dgPipelinePickLims(); await settle();
      assert.strictEqual(tabOf(s.env), 'pipeline');
      assert.strictEqual(viewOf(s.env), 'operator');
      assert.strictEqual(s.store['gw.dataGateway.pipelineView'], 'operator');
      assert.ok(s.content.innerHTML.includes('dgOperatorImportHost'), '三步导入容器应已渲染');
      assert.ok(s.calls.render >= 1);
      assert.strictEqual(s.calls.legacyPick + s.calls.legacyPreview, 0, '不得再走旧的管理员 LIMS 预览会话');
      // 已经在三步导入视图上再点：直接打开化验文件选择器（化验分支），不重绘
      const renders = s.calls.render;
      s.env.window.dgPipelinePickLims(); await settle();
      assert.deepStrictEqual(s.calls.pick, ['lims']);
      assert.strictEqual(s.calls.render, renders);
      const op = bootPage('operator');
      op.env.window.dgPipelinePickLims(); await settle();
      assert.deepStrictEqual([tabOf(op.env), viewOf(op.env)], ['pipeline', 'operator'], '操作员同样进入三步导入');
      const source = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
      assert.ok(/window\.dgPipelinePickLims = function[\s\S]*?GwOperatorImport\.pickFile\('lims'\)/.test(source));
    });

    async function loadPanel(options = {}) {
      const calls = { pick: 0, preview: [], confirm: [], import: [], handoff: [], windowPreview: 0, token: 0 };
      const actions = {};
      const container = { innerHTML: '' };
      const store = {};
      const plan = (needs, auto) => ({
        header_fingerprint_sha256: 'f', source_profile: needs ? null : { source_system_name: '操作员确认的文件来源', current_mapping_revision: 1 },
        source_profile_candidates: [], controlled_template: null,
        summary: { total: needs + auto, auto_apply: auto, needs_confirmation: needs, blocked: 0, ignored: 0, disposition: needs ? 'NEEDS_CONFIRMATION' : 'AUTO_APPLY' },
        decisions: needs ? [{
          raw_tag: '辛烷值', source_unit: '%', method: 'FIELD_ALIAS', reason: { code: 'NAME_OR_ALIAS_CANDIDATE', message: '名称相符' }, evidence: [],
          disposition: 'NEEDS_CONFIRMATION', applied_mapping: null,
          candidates: [{ field_code: 'SECRET_FIELD_CODE_1', field_name: '研究法辛烷值', field_unit: '%', requires_source_unit_confirmation: false, conflicts: [], unit_options: [], recommended_reason: '名称相符', sample_values: [92] }],
        }] : [],
      });
      const view = (needs, auto, status = 'READY') => ({
        fileName: '化验.csv', adapterKind: 'lims', headerRowIndex: 0,
        summary: { recordCount: 4, itemCount: 2, sampleCount: 2, timeRange: { from: '2026-09-01T08:00:00', to: '2026-09-01T12:00:00' } },
        warnings: [], automaticMapping: { status, layout: 'table', plan: status === 'READY' ? plan(needs, auto) : null, blockReason: status === 'READY' ? null : '缺少必需列', errorCode: null },
      });
      const winObj = {
        _dgProcess: 's35proc',
        localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
        api: {
          graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 's35proc', process_name: '演示工艺' }] }) },
          historian: { getBatchDetail: async () => ({ ok: true, data: { batch: { batch_id: 77, process_code: 's35proc', file_name: '化验.csv' }, fields: [{ sample_count: 4 }], unmapped_count: 0 } }) },
          limsImport: {
            pickFile: async () => { calls.pick++; return { ok: true, data: 'C:\\data\\化验.csv' }; },
            previewOperator: async input => { calls.preview.push(input); return { ok: true, data: options.blocked ? view(0, 0, 'BLOCKED') : view(1, 0) }; },
            confirmOperatorMappings: async (input, token) => { calls.confirm.push({ input, token }); return { ok: true, data: { mapping_revision: 1, confirmed_columns: 1, reused_columns: 0, ignored_columns: 0, preview: view(0, 1) } }; },
            importOperator: async (input, token) => { calls.import.push({ input, token }); return { ok: true, data: { batchId: 77, inserted: 4, lineageRecorded: 4 } }; },
          },
          sourceProfile: { confirmOperatorMappings: async () => { throw new Error('化验分支不得调用时序的确认通道'); } },
          task: {
            list: async () => ({ tasks: [] }),
            previewImportWindow: async () => { calls.windowPreview++; return { ok: false }; },
            handoffImportedReceipt: async input => { calls.handoff.push(input); return { ok: true, data: { task_id: 9, task_name: '化验 · 文件分析', added_field_count: 2, linked_only: false, evidence_window: null, omitted_field_names: [], lab: { written: 2, basis: 'LATEST_SAMPLE', evidence_window: null } } }; },
          },
        },
      };
      const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const gwAction = (name, ...args) => `data-act="${name}" data-arg="${esc(args.join(','))}"`;
      gwAction.on = (evt, name, ...args) => `data-on-${evt}="${name}" data-arg="${esc(args.join(','))}"`;
      const sandbox = {
        window: winObj, console,
        t: (key, params) => String(key).replace(/\{(\w+)\}/g, (_, k) => (params && params[k] != null ? params[k] : '')),
        escapeHtml: esc, gwAction,
        gwRegisterActions: map => Object.assign(actions, map),
        gwSelect: o => `<select id="${esc(o.id)}" data-value="${esc(o.value)}" ${o.attrs || ''}>` +
          (o.options || []).map(opt => `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`).join('') + '</select>',
        gwEmpty: o => `<div>${esc(o.title)}</div>`,
        gwApiErr: (r, fallback) => fallback, icon: () => '', requestCapabilityToken: async () => { calls.token++; return 'tok'; },
        showToast: () => {}, document: { getElementById: () => null },
      };
      winObj.window = winObj;
      vm.createContext(sandbox);
      vm.runInContext(fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8'), sandbox, { filename: 'operator-import-panel.js' });
      await sandbox.window.GwOperatorImport.render(container, { processCode: 's35proc' });
      return { calls, actions, container, api: sandbox.window.GwOperatorImport };
    }

    await test('⑥ 面板：第一步有「选择化验文件」；化验分支走 previewOperator → 逐项确认（走化验确认通道）→ 确认导入（带令牌）→ 完成页', async () => {
      const panel = await loadPanel();
      assert.ok(panel.container.innerHTML.includes('data-act="op.pickLimsFile"'), '第一步必须有化验文件入口');
      await panel.actions['op.pickLimsFile'](); await settle();
      assert.strictEqual(panel.calls.pick, 1);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(panel.calls.preview[0])), { file_path: 'C:\\data\\化验.csv', process_code: 's35proc' });
      let html = panel.container.innerHTML;
      assert.ok(html.includes('确认化验项目对应的字段和单位') && html.includes('研究法辛烷值') && html.includes('辛烷值'), '逐项候选以人话显示');
      assert.ok(html.includes('文件共 4 条化验记录，涉及 2 个化验项目、2 个样品'), '文件概况');
      assert.ok(!html.includes('SECRET_FIELD_CODE_1') && !/field_code|scale_factor|offset_value/.test(html), '不得露字段编码 / 换算系数');
      assert.ok(!html.includes('op.confirmLimsImport'), '仍有待确认项时不得出现确认导入');
      await panel.actions['op.confirmOperatorMappings'](); await settle();
      assert.strictEqual(panel.calls.confirm.length, 1, '必须走化验确认通道（时序通道会抛错）');
      assert.strictEqual(panel.calls.confirm[0].token, 'tok');
      assert.deepStrictEqual(JSON.parse(JSON.stringify(panel.calls.confirm[0].input.choices)), [{ raw_tag: '辛烷值', candidate_index: 0, source_unit: '%', unit_action: 'DIRECT' }]);
      assert.ok(!('field_code' in panel.calls.confirm[0].input), '渲染层不传字段编码');
      html = panel.container.innerHTML;
      assert.ok(html.includes('data-act="op.confirmLimsImport"'), '确认完毕后出现确认导入');
      await panel.actions['op.confirmLimsImport'](); await settle();
      assert.strictEqual(panel.calls.import.length, 1);
      assert.strictEqual(panel.calls.import[0].token, 'tok');
      assert.deepStrictEqual(Object.keys(panel.calls.import[0].input).sort(), ['file_path', 'process_code', 'source_declared_at']);
      html = panel.container.innerHTML;
      assert.ok(html.includes('导入完成（回执 #77）') && html.includes('入库化验记录 4 条'));
    });

    await test('⑤ 完成页：「用这份数据建任务 / 补进已有任务」；化验回执不预览证据时段、提交不带 window_mode、结果说明落产品层', async () => {
      const panel = await loadPanel();
      await panel.actions['op.pickLimsFile'](); await settle();
      await panel.actions['op.confirmOperatorMappings'](); await settle();
      await panel.actions['op.confirmLimsImport'](); await settle();
      let html = panel.container.innerHTML;
      assert.ok(html.includes('用这份数据建任务') && html.includes('补进已有任务'));
      assert.ok(html.includes('data-act="op.openTaskHandoff" data-arg="create,77,LIMS"') && html.includes('data-arg="attach,77,LIMS"'));
      await panel.actions['op.openTaskHandoff']('create', 77, 'LIMS'); await settle();
      assert.strictEqual(panel.calls.windowPreview, 0, '化验回执不得预览证据时段');
      html = panel.container.innerHTML;
      assert.ok(html.includes('不取末段稳态时段，也不会创建稳态窗') && !html.includes('opHandoffWindow'));
      panel.actions['op.setHandoffPurpose']({ value: '化验对照' });
      await panel.actions['op.submitTaskHandoff'](77, 'LIMS'); await settle();
      assert.deepStrictEqual(JSON.parse(JSON.stringify(panel.calls.handoff[0])), { batch_id: 77, process_code: 's35proc', mode: 'create', analysis_purpose: '化验对照' });
      html = panel.container.innerHTML;
      assert.ok(html.includes('已按采样时间与时滞把 2 个化验项目落入任务产品层'));
      assert.ok(html.includes('开始分析'));
    });

    await test('⑥ 面板：阻断（缺必需列等）→ 给人话原因，不出现确认导入；GwOperatorImport.pickFile(\'lims\') 进化验选择器', async () => {
      const panel = await loadPanel({ blocked: true });
      await panel.api.pickFile('lims'); await settle();
      assert.strictEqual(panel.calls.pick, 1);
      const html = panel.container.innerHTML;
      assert.ok(html.includes('本次文件暂无法自动处理：缺少必需列'));
      assert.ok(!html.includes('op.confirmLimsImport') && !html.includes('op.confirmOperatorMappings'));
    });

    // ═══ 接线 ═════════════════════════════════════════════════════════════════════
    await test('接线：三步导入继续触发编排器，旧预览和直写通道已退役', () => {
      const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
      for (const channel of ['previewOperator', 'confirmOperatorMappings', 'importOperator']) {
        assert.ok(preload.includes(`'limsImport:${channel}'`), `preload 缺 limsImport:${channel}`);
      }
      const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'lims-import.ts'), 'utf8');
      const nudges = ipc.match(/mlEngineOrchestrator\.nudge\([^)]*'lims_import'\)/g) || [];
      assert.strictEqual(nudges.length, 1, '三步导入只触发一次');
      for (const channel of ['preview', 'importFile']) {
        assert.ok(!preload.includes(`'limsImport:${channel}'`) && !ipc.includes(`'limsImport:${channel}'`));
      }
      assert.match(ipc, /'limsImport:importOperator'[\s\S]*?nudge\(parsed\.data\.process_code, 'lims_import'\)/);
      const panelSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');
      assert.ok(/importOperator\([\s\S]{0,300}\},\s*token\)/.test(panelSource), '导入必须带令牌');
    });
  } finally {
    if (originalRuntimeMode === undefined) delete process.env.COGNIG_RUNTIME_MODE;
    else process.env.COGNIG_RUNTIME_MODE = originalRuntimeMode;
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S3-5 化验文件纳入三步导入：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
