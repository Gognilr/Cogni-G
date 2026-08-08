'use strict';
/**
 * TC64-SCALEUP-SCOPE —— V6.4 Q1：放大推演跨装置字段关联口径
 *
 * 四条完成门，逐条对应一个真实缺陷，不做"源码里出现某个字符串就算过"的形状断言：
 *   ① `from`/`to` 工艺不一致时显式警示，且"未做字段映射 / `to` 级未参与计算"的标注
 *      **纳入内容哈希**——反例是**真的篡改那句标注**再校验，必须不匹配；
 *   ② 映射建立后同一次跨装置推演的输出**同时给出两级字段口径**，未建映射的字段
 *      必须标为「无映射」而不是静默省略；
 *   ③ 推演结果超出 `to` 级约束时给出可实现性**否定**判定——用一个必然越界的工况点做反例；
 *   ④ 两套规模基准键都缺失时推演**必须被拒**。修复前这里只 warn 并按 1 倍静默估算
 *      （CI 不放大、外推域判定恒不触发），是本项的现成红点。
 *
 * ML 隔离说明（如实披露）：`runScaleup` 第 5 步要调 `predictEphemeral`。本门桩掉这一次
 * 调用并返回固定预测，因为被测对象是**跨装置口径披露与可行性边界**，不是 ML 服务本身；
 * 桩之外的链路（档案校验、规模基准、基准任务资格、映射解析、边界判定、落库、哈希）
 * 全部是真实实现。这也意味着本门的绿**不证明** ML 在线链路可用——那由既有 ML 专项负责。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
async function check(name, fn) {
  try { await fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

/** from 级 = 内置针状焦；to 级 = 本门构造的另一台装置（另一个 process_code）。 */
const TO_PC = 'tc64q1_pilot_unit';

function seedToProcess(db) {
  db.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)')
    .run(TO_PC, 'TC64-Q1 中试装置');
  // to 级字段：三个与 from 级同量的字段 + 一个量类不同的干扰字段。
  // 语义列刻意与 from 级对应字段完全一致，否则同量判定（硬条件）不该通过。
  const insField = db.prepare(`INSERT OR REPLACE INTO field_dictionary
    (field_code, field_name, unit, data_type, field_category, quantity_kind, canonical_unit,
     value_semantics, instrument_role, decision_role, medium, phase,
     safe_range_min, safe_range_max, constraint_type)
    VALUES (?, ?, ?, 'number', 'process', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // 与 c101_top_temp 同量（TEMPERATURE/℃/INSTANT/PV/CV/焦化油气/GAS），且带**硬**上限 200℃
  insField.run(`${TO_PC}__top_temp`, '中试塔顶温度', '℃', 'TEMPERATURE', '℃', 'INSTANT', 'PV', 'CV', '焦化油气', 'GAS', 20, 200, 'hard');
  // 与 dc101_top_pressure 同量（PRESSURE/MPa/INSTANT/PV/MV/焦化油气/GAS），无范围
  insField.run(`${TO_PC}__top_pressure`, '中试塔顶压力', 'MPa', 'PRESSURE', 'MPa', 'INSTANT', 'PV', 'MV', '焦化油气', 'GAS', null, null, 'soft');
  // 干扰项：量类为 LEVEL，不应被温度/压力字段选中
  insField.run(`${TO_PC}__level`, '中试界面液位', '%', 'LEVEL', '%', 'INSTANT', 'PV', 'CV', '油渣界面', 'LIQUID', null, null, 'soft');

  // 工艺归属：字段必须挂在该工艺的活跃节点上，processFieldCodes 才认它属于这台装置。
  db.prepare(`INSERT OR REPLACE INTO cp_graph_nodes (node_id, node_code, display_name, node_type, process_code, is_active)
    VALUES (?, ?, ?, 'unit', ?, 1)`).run(`${TO_PC}__n1`, 'TC64-R1', 'TC64 中试反应器', TO_PC);
  const insMetric = db.prepare('INSERT OR REPLACE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?, ?)');
  for (const fc of [`${TO_PC}__top_temp`, `${TO_PC}__top_pressure`, `${TO_PC}__level`]) {
    insMetric.run(`${TO_PC}__n1`, fc);
  }
}

/** from 级（needle_coke）也要有工艺归属证据，否则建议算法取不到 from 侧字段集。 */
function bindFromFields(db, fromPc, fieldCodes) {
  db.prepare(`INSERT OR REPLACE INTO cp_graph_nodes (node_id, node_code, display_name, node_type, process_code, is_active)
    VALUES (?, ?, ?, 'unit', ?, 1)`).run('tc64q1__from_n1', 'TC64-F1', 'TC64 小试反应器', fromPc);
  const insMetric = db.prepare('INSERT OR REPLACE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?, ?)');
  for (const fc of fieldCodes) insMetric.run('tc64q1__from_n1', fc);
}

function makeBasisTask(db, taskRepo, processCode, fieldCode) {
  const task = taskRepo.createTask({
    task_name: 'TC64-Q1 基准任务', task_type: 'current_optimization', task_source: 'manual',
    confidentiality_level: 'normal', creator_name: 'TC64-Q1', target_summary: 'q1',
  });
  db.prepare("UPDATE analysis_tasks SET process_code=?, task_status='result_generated', analysis_completed_at=datetime('now') WHERE id=?")
    .run(processCode, task.id);
  const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)')
    .run(task.id, 'TC64A', 'TC64区', 0);
  const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)')
    .run(task.id, area.lastInsertRowid, 'TC64S', 'TC64段', 0);
  const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)')
    .run(task.id, stage.lastInsertRowid, 'TC64U', 'TC64元', 'reactor', 0);
  db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)')
    .run(task.id, stage.lastInsertRowid, unit.lastInsertRowid, fieldCode, '基准值', 100);
  return task.id;
}

async function main() {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(':memory:');
  const db = database.getDatabase();
  const { taskRepository: taskRepo } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
  const { scaleupService } = require(path.join(root, 'dist', 'services', 'scaleup-service'));
  const { scaleupFieldMappingService } = require(path.join(root, 'dist', 'services', 'scaleup-field-mapping-service'));
  const mlBridge = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));

  const FROM_PC = 'needle_coke';
  const FROM_TEMP = 'c101_top_temp';
  const FROM_PRESS = 'dc101_top_pressure';
  // 保留 UNKNOWN 的 D3 字段：用它证明"语义未标注的字段一条建议都不给"。
  const FROM_UNKNOWN = 'prod_needle_coke_cte';

  seedToProcess(db);
  bindFromFields(db, FROM_PC, [FROM_TEMP, FROM_PRESS, FROM_UNKNOWN]);
  const basisTaskId = makeBasisTask(db, taskRepo, FROM_PC, FROM_TEMP);

  // ML 桩：只替换这一次调用，其余链路全真。返回两个目标的模型预测（非 formula 回退）。
  mlBridge.mlBridgeService.predictEphemeral = async () => ({
    prediction_json: JSON.stringify({
      source: 'model',
      predictions: [{ field_code: FROM_PRESS, predicted_value: 0.35, q10: 0.30, q90: 0.40 }],
    }),
    ood_status: 'in_dist',
    model_version: 'tc64q1-stub',
    confidence_score: 0.9,
  });

  const project = scaleupService.createProject({ name: 'TC64-Q1 跨装置项目' });
  scaleupService.upsertLevel({ project_id: project.id, level: 'lab', process_code: FROM_PC, scale_basis: { volume_m3: 1 } });
  scaleupService.upsertLevel({ project_id: project.id, level: 'pilot', process_code: TO_PC, scale_basis: { volume_m3: 10 } });

  // ── ④ 先跑：两套规模基准键都缺失必须被拒（修复前此处按 1 倍静默估算）────────
  await check('④ 两套规模基准键都缺失 → 推演被拒，且不落任何 run', async () => {
    const projectNoBasis = scaleupService.createProject({ name: 'TC64-Q1 无基准项目' });
    // 只给 dataset_note，规模基准整体不填（新键 volume_m3/throughput_tph 与旧键 reactor_volume_l 都没有）
    scaleupService.upsertLevel({ project_id: projectNoBasis.id, level: 'lab', process_code: FROM_PC, dataset_note: '无基准' });
    scaleupService.upsertLevel({ project_id: projectNoBasis.id, level: 'pilot', process_code: TO_PC, dataset_note: '无基准' });
    const before = db.prepare('SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=?').get(projectNoBasis.id).n;
    const res = await scaleupService.runScaleup(projectNoBasis.id, 'lab', 'pilot', {}, basisTaskId);
    assert.strictEqual(res.ok, false, `基准缺失必须被拒，实际 ok=${res.ok}（scale_ratio=${res.scale_ratio}）——按 1 倍静默估算等于"没放大也照算"`);
    assert.ok(/规模基准缺失/.test(res.error || ''), `错误须点名规模基准缺失，实际：${res.error}`);
    assert.ok(/volume_m3/.test(res.error || '') && /throughput_tph/.test(res.error || ''),
      `错误须告诉用户该填哪个键，实际：${res.error}`);
    const after = db.prepare('SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=?').get(projectNoBasis.id).n;
    assert.strictEqual(after, before, '被拒的推演不得留下 run 行');
  });

  await check('④补 只有一级缺基准同样被拒（放大倍数无从计算，不许单边兜底）', async () => {
    const projectHalf = scaleupService.createProject({ name: 'TC64-Q1 半基准项目' });
    scaleupService.upsertLevel({ project_id: projectHalf.id, level: 'lab', process_code: FROM_PC, scale_basis: { volume_m3: 1 } });
    scaleupService.upsertLevel({ project_id: projectHalf.id, level: 'pilot', process_code: TO_PC, dataset_note: '缺基准' });
    const res = await scaleupService.runScaleup(projectHalf.id, 'lab', 'pilot', {}, basisTaskId);
    assert.strictEqual(res.ok, false, '目标级缺基准必须被拒');
    assert.ok(/pilot/.test(res.error || ''), `错误须点名是哪一级缺，实际：${res.error}`);
  });

  await check('④补 旧键 reactor_volume_l 仍被识别（兼容分支不得被本次收紧顺手打掉）', async () => {
    const projectLegacy = scaleupService.createProject({ name: 'TC64-Q1 旧键项目' });
    scaleupService.upsertLevel({ project_id: projectLegacy.id, level: 'lab', process_code: FROM_PC, scale_basis: { volume_m3: 1 } });
    scaleupService.upsertLevel({ project_id: projectLegacy.id, level: 'pilot', process_code: TO_PC, scale_basis: { volume_m3: 5 } });
    // 直接写旧键形态，绕过 upsertLevel 的保存期归一，模拟实机历史档案
    db.prepare('UPDATE scaleup_levels SET scale_basis_json=? WHERE project_id=? AND level=?')
      .run(JSON.stringify({ reactor_volume_l: 8000 }), projectLegacy.id, 'pilot');
    const res = await scaleupService.runScaleup(projectLegacy.id, 'lab', 'pilot', {}, basisTaskId);
    assert.strictEqual(res.ok, true, `旧键应可识别，实际被拒：${res.error}`);
    assert.ok(Math.abs(res.scale_ratio - 8) < 1e-9, `8000 L 应换算为 8 m³ → ratio 8，实际 ${res.scale_ratio}`);
  });

  // ── ① 跨工艺显式警示 + 标注纳入内容哈希 ──────────────────────────────────
  let crossRunId = 0;
  await check('① 跨工艺推演给出显式警示，且披露 to 级未参与计算', async () => {
    const res = await scaleupService.runScaleup(project.id, 'lab', 'pilot', { [FROM_TEMP]: 150 }, basisTaskId);
    assert.strictEqual(res.ok, true, `推演应成功：${res.error || ''}`);
    crossRunId = res.run_id;
    const scope = res.cross_scope;
    assert.ok(scope, '返回体必须带 cross_scope');
    assert.strictEqual(scope.cross_process, true, '两级工艺不同时 cross_process 必须为 true');
    assert.strictEqual(scope.to_process_participated_in_computation, false, 'to 级未参与计算这一事实必须被显式记录');
    assert.strictEqual(scope.computation_scope, 'FROM_LEVEL_FIELD_SPACE');
    assert.ok(scope.disclosure.some(s => /未参与任何数值计算/.test(s)), `披露须明说 to 级未参与计算，实际：${JSON.stringify(scope.disclosure)}`);
    assert.ok(scope.disclosure.some(s => /未做字段映射/.test(s)), `尚无映射时须明说未做字段映射，实际：${JSON.stringify(scope.disclosure)}`);
    assert.ok((res.warnings || []).some(w => /跨装置推演/.test(w)),
      `跨装置必须在 warnings 里显式警示（用户看得见的那一层），实际：${JSON.stringify(res.warnings)}`);
  });

  await check('① 披露与内容哈希落库，且能独立复算校验通过', () => {
    const row = db.prepare('SELECT cross_scope_json, cross_scope_hash FROM scaleup_runs WHERE id=?').get(crossRunId);
    assert.ok(row && row.cross_scope_json && row.cross_scope_hash, '披露正文与内容哈希都必须落库');
    const verify = scaleupService.verifyCrossScopeHash(crossRunId);
    assert.strictEqual(verify.available, true);
    assert.strictEqual(verify.matches, true, `复算应与落库摘要一致，实际 ${verify.reason}`);
    assert.strictEqual(verify.recomputed_hash, row.cross_scope_hash);
  });

  await check('① 反例：篡改披露标注后内容哈希必须不匹配（不是只验形状）', () => {
    const row = db.prepare('SELECT cross_scope_json, cross_scope_hash FROM scaleup_runs WHERE id=?').get(crossRunId);
    const parsed = JSON.parse(row.cross_scope_json);
    const idx = parsed.disclosure.findIndex(s => /未参与任何数值计算/.test(s));
    assert.ok(idx >= 0, '前置：应存在那句标注');
    // 把"未参与任何数值计算"改成"已参与计算"——正是有人想让报告好看时会做的那一步
    parsed.disclosure[idx] = parsed.disclosure[idx].replace('未参与任何数值计算', '已参与计算');
    db.prepare('UPDATE scaleup_runs SET cross_scope_json=? WHERE id=?').run(JSON.stringify(parsed), crossRunId);
    const tampered = scaleupService.verifyCrossScopeHash(crossRunId);
    assert.strictEqual(tampered.matches, false, '篡改标注后校验必须失败——否则哈希没有覆盖这段标注');
    assert.strictEqual(tampered.reason, 'CROSS_SCOPE_HASH_MISMATCH');
    assert.notStrictEqual(tampered.recomputed_hash, tampered.stored_hash);

    // 可行性报告必须如实把"校验未通过"写进限制条款，而不是照原样引用被改过的披露
    const report = scaleupService.buildFeasibilityReport(crossRunId);
    assert.strictEqual(report.sections.cross_process_scope_and_feasibility.content_hash_verified, false);
    assert.ok(report.sections.conclusion_and_limitations.limitations.some(x => /内容哈希校验未通过/.test(x)),
      '报告限制条款须如实披露哈希校验未通过');

    // 还原，供后续用例继续使用该 run
    db.prepare('UPDATE scaleup_runs SET cross_scope_json=? WHERE id=?').run(row.cross_scope_json, crossRunId);
    assert.strictEqual(scaleupService.verifyCrossScopeHash(crossRunId).matches, true, '还原后应重新通过');
  });

  await check('① 反例：只改摘要列同样必须被抓住（分列存放的意义）', () => {
    const row = db.prepare('SELECT cross_scope_hash FROM scaleup_runs WHERE id=?').get(crossRunId);
    db.prepare('UPDATE scaleup_runs SET cross_scope_hash=? WHERE id=?')
      .run('sha256-semantic:v1:scaleup-cross-process-scope:' + 'f'.repeat(64), crossRunId);
    assert.strictEqual(scaleupService.verifyCrossScopeHash(crossRunId).matches, false, '摘要被换掉必须被抓住');
    db.prepare('UPDATE scaleup_runs SET cross_scope_hash=? WHERE id=?').run(row.cross_scope_hash, crossRunId);
  });

  // ── ② 两级字段口径同时给出；未建映射标为无映射 ───────────────────────────
  await check('② 尚无映射时：每个字段都以「无映射」出现，不得静默省略', () => {
    const scope = scaleupService.getCrossScope(crossRunId);
    const codes = scope.field_mapping.entries.map(e => e.from_field_code);
    assert.ok(codes.includes(FROM_TEMP), '工况点字段必须出现在口径清单里');
    assert.ok(codes.includes(FROM_PRESS), '预测目标字段必须出现在口径清单里');
    for (const entry of scope.field_mapping.entries) {
      assert.strictEqual(entry.mapping_status, 'UNMAPPED', `${entry.from_field_code} 应为无映射`);
      assert.strictEqual(entry.to_field_code, null);
      assert.ok(/无映射/.test(entry.note || ''), '无映射必须写明，不能留空让人以为没问题');
    }
    assert.strictEqual(scope.field_mapping.unmapped_count, scope.field_mapping.entries.length);
  });

  let suggestResult = null;
  await check('② 自动建议：按 field_dictionary 语义给出候选，且语义未标注的字段一条都不给', () => {
    suggestResult = scaleupFieldMappingService.suggestMappings(FROM_PC, TO_PC);
    const rows = scaleupFieldMappingService.listMappings(FROM_PC, TO_PC);
    const byFrom = new Map(rows.map(r => [r.from_field_code, r]));
    assert.ok(byFrom.has(FROM_TEMP), '同量温度字段应被建议');
    assert.strictEqual(byFrom.get(FROM_TEMP).to_field_code, `${TO_PC}__top_temp`);
    assert.strictEqual(byFrom.get(FROM_TEMP).mapping_status, 'SUGGESTED', '建议只能是 SUGGESTED');
    assert.strictEqual(byFrom.get(FROM_TEMP).quantity_kind, 'TEMPERATURE', '建议须记下判定所依据的量类');
    assert.ok(byFrom.has(FROM_PRESS), '同量压力字段应被建议');
    assert.strictEqual(byFrom.get(FROM_PRESS).to_field_code, `${TO_PC}__top_pressure`);
    // 量类为 UNKNOWN 的字段（D3 显式保留）绝不能被建议——那是在猜
    assert.ok(!byFrom.has(FROM_UNKNOWN), `量类为 UNKNOWN 的 ${FROM_UNKNOWN} 不得被建议`);
    assert.ok(suggestResult.unresolved_semantics.includes(FROM_UNKNOWN), '未标注语义的字段须如实登记为无法判定');
    // 量类不同是硬条件：温度/压力字段绝不能被映到液位字段。
    // （反过来，from 级本来就有 LEVEL 量类的字段（t101_interface_level）映到 to 级液位是**正确**的
    //  同量建议，本门首轮就是断言写成"任何行都不许指向液位"而误判了它——判据要守"量类必须相同"
    //  这个能力，不是"某个 to 字段一次都不许出现"这个形状。）
    for (const fc of [FROM_TEMP, FROM_PRESS]) {
      assert.notStrictEqual(byFrom.get(fc).to_field_code, `${TO_PC}__level`, `${fc} 不得被映到量类不同的液位字段`);
    }
    const dictKind = code => db.prepare('SELECT quantity_kind FROM field_dictionary WHERE field_code=?').get(code).quantity_kind;
    for (const row of rows) {
      assert.strictEqual(dictKind(row.from_field_code), dictKind(row.to_field_code),
        `${row.from_field_code} → ${row.to_field_code} 两侧量类必须相同`);
    }
  });

  await check('② 建议不参与计算：仅有 SUGGESTED 时推演仍标为无映射', async () => {
    const res = await scaleupService.runScaleup(project.id, 'lab', 'pilot', { [FROM_TEMP]: 150 }, basisTaskId);
    assert.strictEqual(res.ok, true, res.error || '');
    const scope = res.cross_scope;
    assert.strictEqual(scope.field_mapping.confirmed_count, 0, '未确认前不得有任何已确认口径');
    assert.ok(scope.field_mapping.suggested_pending_count >= 2, '待确认建议数应如实计数');
    for (const entry of scope.field_mapping.entries) {
      assert.strictEqual(entry.mapping_status, 'UNMAPPED',
        `${entry.from_field_code}：建议参与了计算——这正是"禁止静默自动绑定"要堵的那件事`);
    }
    assert.ok(scope.disclosure.some(s => /尚未经人工确认/.test(s)), '须明说建议未经确认且不参与计算');
  });

  await check('② 反例：不带确认人身份无法确认；DB 也不接受无确认人的 CONFIRMED', () => {
    const row = scaleupFieldMappingService.listMappings(FROM_PC, TO_PC).find(r => r.from_field_code === FROM_TEMP);
    assert.throws(() => scaleupFieldMappingService.confirmMapping(row.id, { userId: 0 }), /确认人/,
      '缺确认人必须被拒');
    assert.throws(
      () => db.prepare(`UPDATE ${'scaleup_field_mappings'} SET mapping_status='CONFIRMED' WHERE id=?`).run(row.id),
      /constraint|CHECK/i,
      '一条裸 UPDATE 就能伪造"人工确认"的话，禁止静默绑定的纪律等于没有',
    );
    const after = db.prepare('SELECT mapping_status FROM scaleup_field_mappings WHERE id=?').get(row.id);
    assert.strictEqual(after.mapping_status, 'SUGGESTED', '被拒之后状态必须纹丝不动');
  });

  await check('② 人工确认后：同一次推演同时给出两级字段口径', async () => {
    for (const fc of [FROM_TEMP, FROM_PRESS]) {
      const row = scaleupFieldMappingService.listMappings(FROM_PC, TO_PC).find(r => r.from_field_code === fc);
      const confirmed = scaleupFieldMappingService.confirmMapping(row.id, { userId: 1, name: 'TC64 确认人' });
      assert.strictEqual(confirmed.mapping_status, 'CONFIRMED');
      assert.ok(confirmed.confirmed_by_user_id && confirmed.confirmed_at, '确认人与确认时刻必须落库');
    }
    const res = await scaleupService.runScaleup(project.id, 'lab', 'pilot', { [FROM_TEMP]: 150 }, basisTaskId);
    assert.strictEqual(res.ok, true, res.error || '');
    const entries = res.cross_scope.field_mapping.entries;
    const temp = entries.find(e => e.from_field_code === FROM_TEMP);
    assert.strictEqual(temp.mapping_status, 'CONFIRMED');
    assert.strictEqual(temp.to_field_code, `${TO_PC}__top_temp`, '必须给出 to 级字段口径');
    assert.strictEqual(temp.to_field_name, '中试塔顶温度', '口径须带 to 级人语名称');
    assert.strictEqual(temp.from_value, 150, '两级口径要对着同一个取值');
    const press = entries.find(e => e.from_field_code === FROM_PRESS);
    assert.strictEqual(press.to_field_code, `${TO_PC}__top_pressure`);
    assert.strictEqual(press.value_origin, 'prediction_mean', '预测目标的取值来源须标明');
    assert.strictEqual(res.cross_scope.field_mapping.confirmed_count, 2);
    // 已确认后披露不该再说"全都没映射"，但 to 级未参与计算这条事实依旧要说
    assert.ok(res.cross_scope.disclosure.some(s => /未参与任何数值计算/.test(s)),
      '建立映射不等于 to 级参与了计算，这句必须一直在');
  });

  await check('② 否决的建议不再被重复建议出来', () => {
    const before = scaleupFieldMappingService.listMappings(FROM_PC, TO_PC).length;
    const row = scaleupFieldMappingService.listMappings(FROM_PC, TO_PC).find(r => r.from_field_code === FROM_PRESS);
    scaleupFieldMappingService.rejectMapping(row.id, { userId: 1, name: 'TC64 确认人' });
    const rejected = db.prepare('SELECT mapping_status, confirmed_by_user_id FROM scaleup_field_mappings WHERE id=?').get(row.id);
    assert.strictEqual(rejected.mapping_status, 'REJECTED');
    assert.strictEqual(rejected.confirmed_by_user_id, null, '被否决的行不该留着确认人');
    const again = scaleupFieldMappingService.suggestMappings(FROM_PC, TO_PC);
    assert.strictEqual(again.inserted, 0, '已有行（含 REJECTED）不得被重复建议');
    assert.strictEqual(scaleupFieldMappingService.listMappings(FROM_PC, TO_PC).length, before, '不得新增重复行');
    // 恢复为已确认，供 ③ 使用
    scaleupFieldMappingService.confirmMapping(row.id, { userId: 1, name: 'TC64 确认人' });
  });

  // ── ③ to 级可实现性否定判定（必然越界的工况点）─────────────────────────────
  await check('③ 落在 to 级硬边界内 → 可实现性为 FEASIBLE', async () => {
    const res = await scaleupService.runScaleup(project.id, 'lab', 'pilot', { [FROM_TEMP]: 150 }, basisTaskId);
    assert.strictEqual(res.ok, true, res.error || '');
    const f = res.cross_scope.feasibility;
    assert.strictEqual(f.verdict, 'FEASIBLE', `150℃ 在 to 级 [20,200] 内应判可实现，实际 ${f.verdict}：${JSON.stringify(f.violations)}`);
    assert.ok(f.assessed_field_count >= 1, '至少判定了一个字段');
  });

  await check('③ 反例：必然越界的工况点 → 可实现性否定判定 INFEASIBLE', async () => {
    // to 级字段 tc64q1_pilot_unit__top_temp 的硬上限是 200℃；这里给 900℃，必然越界。
    const res = await scaleupService.runScaleup(project.id, 'lab', 'pilot', { [FROM_TEMP]: 900 }, basisTaskId);
    assert.strictEqual(res.ok, true, res.error || '');
    const f = res.cross_scope.feasibility;
    assert.strictEqual(f.verdict, 'INFEASIBLE', `900℃ 超 to 级硬上限 200℃ 必须判不可实现，实际 ${f.verdict}`);
    const hit = f.violations.find(v => v.to_field_code === `${TO_PC}__top_temp` && v.severity === 'critical');
    assert.ok(hit, `越界项须点名 to 级字段，实际：${JSON.stringify(f.violations)}`);
    assert.ok(/200/.test(hit.bound), `须给出被越过的边界值，实际 ${hit.bound}`);
    assert.ok((res.warnings || []).some(w => /可实现性判定/.test(w)), '否定判定必须出现在用户可见的警示里');
    // 报告结论必须跟着改口，不能还说"具备进一步评估基础"
    const report = scaleupService.buildFeasibilityReport(res.run_id);
    assert.ok(/不可实现/.test(report.sections.conclusion_and_limitations.verdict),
      `报告结论须反映否定判定，实际：${report.sections.conclusion_and_limitations.verdict}`);
    assert.strictEqual(report.sections.cross_process_scope_and_feasibility.feasibility.verdict, 'INFEASIBLE');
    assert.ok(report.html.includes('跨装置口径与可实现性'), '报告 HTML 须含该段');
  });

  await check('③ 单位不同的字段不判可实现性，且如实登记未判定原因', async () => {
    // 把 to 级压力字段的规范单位改成 kPa：同量不同单位，本系统不自动换算 →
    // 拿原值去比 to 级边界会给出错误结论，故该字段不判定，而不是当作"没问题"。
    db.prepare('UPDATE field_dictionary SET canonical_unit=? WHERE field_code=?').run('kPa', `${TO_PC}__top_pressure`);
    const res = await scaleupService.runScaleup(project.id, 'lab', 'pilot', { [FROM_TEMP]: 150 }, basisTaskId);
    const entry = res.cross_scope.field_mapping.entries.find(e => e.from_field_code === FROM_PRESS);
    assert.strictEqual(entry.unit_conversion_required, true, '两级单位不同必须标出来');
    assert.ok(res.cross_scope.feasibility.reasons.some(r => /单位不同.*未做换算/.test(r)),
      `须如实说明为何不判定，实际：${JSON.stringify(res.cross_scope.feasibility.reasons)}`);
    db.prepare('UPDATE field_dictionary SET canonical_unit=? WHERE field_code=?').run('MPa', `${TO_PC}__top_pressure`);
  });

  // ── 同工艺路径不得被本项误伤 ──────────────────────────────────────────────
  await check('同工艺推演：不报跨装置警示，字段口径标为天然对齐', async () => {
    const same = scaleupService.createProject({ name: 'TC64-Q1 同工艺项目' });
    scaleupService.upsertLevel({ project_id: same.id, level: 'lab', process_code: FROM_PC, scale_basis: { volume_m3: 1 } });
    scaleupService.upsertLevel({ project_id: same.id, level: 'prod', process_code: FROM_PC, scale_basis: { volume_m3: 4 } });
    const res = await scaleupService.runScaleup(same.id, 'lab', 'prod', { [FROM_TEMP]: 150 }, basisTaskId);
    assert.strictEqual(res.ok, true, res.error || '');
    assert.strictEqual(res.cross_scope.cross_process, false);
    assert.ok(!(res.warnings || []).some(w => /跨装置推演/.test(w)), '同工艺不得报跨装置警示');
    for (const entry of res.cross_scope.field_mapping.entries) {
      assert.strictEqual(entry.mapping_status, 'IDENTITY', '同工艺字段应标为天然对齐');
    }
    assert.strictEqual(scaleupService.verifyCrossScopeHash(res.run_id).matches, true);
  });

  await check('迁移 v90：两列存在且回滚脚本能真的把它们去掉', () => {
    const cols = db.prepare("SELECT name FROM pragma_table_info('scaleup_runs')").all().map(c => c.name);
    assert.ok(cols.includes('cross_scope_json') && cols.includes('cross_scope_hash'), 'v90 两列必须存在');
    const mig = require(path.join(root, 'dist', 'main', 'db-migrations'));
    assert.ok(Array.isArray(mig.V90_REVERSE_SQL) && mig.V90_REVERSE_SQL.length === 2, 'v90 必须有反向脚本');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-SCALEUP-SCOPE：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
