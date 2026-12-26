'use strict';

/** V6.3 Q1：V6.0 O1b 外发来源白名单领域。 */
async function run({
  R, testDir, path, db, dbMod, processRepo, taskRepo, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SO1B · V6.0 O1b 外发来源白名单（build() 只出三维+source_class · 位号/系统名禁出 · 脱敏兜底剔除）');
  {
    let ctxO1b = null, desensO1b = null, projFn = null, tscFn = null, o1bTid = null, o1bDetail = null;
    try {
      ({ taskContextBuilder: ctxO1b, projectOutboundProvenance: projFn, toSourceClass: tscFn } = require(path.join(R, 'dist/services/task-context-builder')));
      ({ desensitizationPipeline: desensO1b } = require(path.join(R, 'dist/services/desensitization-pipeline')));
    } catch (e) { /* skip below */ }

    // SB3 用 initDatabase 把单例 db 指向了随后关闭的 fixture 库；复位到主测试库，
    // 使 getDatabase()（仓库/构建器内部用）与直插用的 db 句柄一致且开启。
    try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); } catch (e) { /* keep old handle */ }

    if (!ctxO1b || !desensO1b || !projFn || !processRepo || !taskRepo || !graphRepo || !db) { skip('SO1B 依赖缺失（dist 未编译）'); }
    else {
      // 字段字典（data_lineage_records.field_code → field_dictionary FK）
      for (const [fc, nm, cat] of [
        ['O1B_TEMP', '反应温度', 'process'], ['O1B_LAB', '化验纯度', 'process'],
        ['O1B_SENT', '敏感温度', 'process'], ['O1B_NOPROV', '无源温度', 'process'],
        ['O1B_BLOCKED', '机密产品纯度', 'product'],
      ]) { graphRepo.upsertField({ field_code: fc, field_name: nm, unit: '', field_category: cat }); }

      // 血缘行直插（INTERNAL 无 FILE/MANUAL 证据完备性 CHECK）；O1B_NOPROV 故意无血缘
      const insLin = db.prepare(`INSERT INTO data_lineage_records
        (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status, quality_grade, source_system, source_tag, timestamp, created_at)
        VALUES (?, 'task', 'o1b', ?, ?, 'INTERNAL', ?, ?, ?, ?, ?, datetime('now'))`);
      insLin.run('o1b-lin-temp', 'O1B_TEMP', 'OBSERVED', 'VERIFIED', 'A', 'PHD_HISTORIAN_QD', 'TI-9001', '2026-07-26T00:00:00Z');
      insLin.run('o1b-lin-lab', 'O1B_LAB', 'CALCULATED', 'APPROVED', 'B', 'LIMS_SINOPEC_QD', 'AI-2201', '2026-07-26T00:00:00Z');
      insLin.run('o1b-lin-sent', 'O1B_SENT', 'OBSERVED', 'VERIFIED', 'A', 'SENTINEL_SYS_9F', 'SENTINEL_TAG_9F', '2026-07-26T00:00:00Z');
      insLin.run('o1b-lin-blk', 'O1B_BLOCKED', 'OBSERVED', 'VERIFIED', 'A', 'LIMS_SECRET', 'FIC-SECRET-01', '2026-07-26T00:00:00Z');
      // C 类：O1B_BLOCKED external_send_allowed=0 → 来源画像一并不外发
      db.prepare("INSERT OR REPLACE INTO field_classification (field_code, classification, restore_whitelist, external_send_allowed) VALUES ('O1B_BLOCKED','C',0,0)").run();

      const findL3 = (p, fc) => (p.layer3_process_dynamic || [])
        .flatMap(a => a.stages || []).flatMap(s => s.units || []).flatMap(u => u.metrics || []).find(m => m.field_code === fc);
      const findL5 = (p, fc) => (p.layer5_product_quality || []).find(x => x.field_code === fc);
      const FORBIDDEN_PROV_KEYS = ['source_tag', 'source_system', 'lineage_id', 'transformation_history', 'timestamp', 'acquisition_source'];

      await t('SO1B-0 构造带外发字段的任务', () => {
        const tr = taskRepo.createTask({ task_name: 'O1b外发来源测试', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'O1b', target_summary: '验证来源白名单' });
        o1bTid = tr.id;
        processRepo.saveTaskDeviceAreas(o1bTid, [{ area_code: 'OA', area_name: '区', area_index: 0, constraint_summary: null, expert_note: null }]);
        const areaId = processRepo.getTaskDetail(o1bTid).device_areas[0].id;
        processRepo.saveTaskProcessStages(o1bTid, areaId, [{ stage_code: 'OS', stage_name: '段', stage_index: 0, stage_goal: null, stage_constraint: null, stage_note: null }]);
        const stageId = processRepo.getTaskDetail(o1bTid).process_stages[0].id;
        processRepo.saveTaskProcessUnits(o1bTid, stageId, [{ unit_code: 'OU', unit_name: '单元', unit_type: 'reactor', unit_index: 0, is_key_unit: true, constraint_summary: null }]);
        const unitId = processRepo.getTaskDetail(o1bTid).process_units[0].id;
        processRepo.saveTaskProcessMetricValues(o1bTid, stageId, unitId, [
          { field_code: 'O1B_TEMP', field_name: '反应温度', setpoint_value: 80, actual_value: 82, average_value: 81, max_value: 83, min_value: 79, fluctuation_value: 1, unit: '℃', is_external_send: true, expert_comment: null },
          { field_code: 'O1B_LAB', field_name: '化验纯度', setpoint_value: 99, actual_value: 98, average_value: 98, max_value: 99, min_value: 97, fluctuation_value: 1, unit: '%', is_external_send: true, expert_comment: null },
          { field_code: 'O1B_SENT', field_name: '敏感温度', setpoint_value: 200, actual_value: 205, average_value: 202, max_value: 210, min_value: 198, fluctuation_value: 3, unit: '℃', is_external_send: true, expert_comment: null },
          { field_code: 'O1B_NOPROV', field_name: '无源温度', setpoint_value: 60, actual_value: 61, average_value: 60, max_value: 62, min_value: 59, fluctuation_value: 1, unit: '℃', is_external_send: true, expert_comment: null },
        ]);
        processRepo.saveTaskProductResultValues(o1bTid, [{ field_code: 'O1B_BLOCKED', field_name: '机密产品纯度', current_value_number: 0.9, target_value_number: 0.95, actual_value_number: 0.92, current_value_text: null, target_value_text: null, actual_value_text: null, deviation_value: null, grade_result: null, conclusion_flag: null, unit: '' }]);
        o1bDetail = processRepo.getTaskDetail(o1bTid);
        assertNotNull(o1bDetail);
      });

      let pkg = null;
      await t('SO1B-1 build() 为可外发字段挂 provenance，且只含白名单五键（三维+source_class+is_unknown）', () => {
        pkg = ctxO1b.build(o1bDetail);
        const m = findL3(pkg, 'O1B_TEMP');
        assertNotNull(m && m.provenance, 'O1B_TEMP 应带 provenance');
        assertEq(JSON.stringify(Object.keys(m.provenance).sort()),
          JSON.stringify(['is_unknown', 'quality_grade', 'source_class', 'value_kind', 'verification_status']),
          'provenance 只能有白名单五键');
        // 正向：三维取值属封闭枚举
        assert(['A', 'B', 'C', 'BLOCKED'].includes(m.provenance.quality_grade), 'quality_grade 属封闭枚举');
        assert(['OBSERVED', 'CALCULATED', 'PREDICTED', 'SIMULATED', 'RECOMMENDED', 'ASSUMED'].includes(m.provenance.value_kind), 'value_kind 属封闭枚举');
        assert(['UNVERIFIED', 'VERIFIED', 'APPROVED'].includes(m.provenance.verification_status), 'verification_status 属封闭枚举');
        assertEq(m.provenance.quality_grade, 'A', 'O1B_TEMP 质量等级透传');
      });

      await t('SO1B-2 强断言：provenance 禁出五键（位号/系统名/血缘ID/变换史/时间戳）不得出现', () => {
        for (const fc of ['O1B_TEMP', 'O1B_LAB', 'O1B_SENT']) {
          const prov = findL3(pkg, fc).provenance;
          for (const k of FORBIDDEN_PROV_KEYS) assert(!(k in prov), `${fc}.provenance 不得含 ${k}`);
        }
      });

      await t('SO1B-3 source_class 泛化：历史库→DCS_HISTORIAN，LIMS→LAB_LIMS，未知系统→UNKNOWN_SOURCE', () => {
        assertEq(findL3(pkg, 'O1B_TEMP').provenance.source_class, 'DCS_HISTORIAN', 'PHD_HISTORIAN → DCS_HISTORIAN');
        assertEq(findL3(pkg, 'O1B_LAB').provenance.source_class, 'LAB_LIMS', 'LIMS → LAB_LIMS');
        assertEq(findL3(pkg, 'O1B_SENT').provenance.source_class, 'UNKNOWN_SOURCE', '未知系统名 → UNKNOWN_SOURCE');
      });

      await t('SO1B-4 哨兵注入强断言：build() 全文不得含真实位号/系统名探针串', () => {
        const json = JSON.stringify(pkg);
        assert(!json.includes('SENTINEL_'), 'build() 外发全文不得含 SENTINEL_ 探针');
        assert(!json.includes('PHD_HISTORIAN_QD') && !json.includes('LIMS_SINOPEC_QD'), '不得含真实系统名');
        assert(!json.includes('TI-9001') && !json.includes('AI-2201'), '不得含真实位号');
      });

      await t('SO1B-5 field_classification.external_send_allowed=0（C类）字段来源一并不外发', () => {
        const b = findL5(pkg, 'O1B_BLOCKED');
        assertNotNull(b, 'layer5 应含 O1B_BLOCKED');
        assert(!('provenance' in b), 'C 类字段（external_send_allowed=0）不得挂 provenance');
      });

      await t('SO1B-6 无血缘命中字段不强挂 provenance（零泄漏现状不变）', () => {
        const n = findL3(pkg, 'O1B_NOPROV');
        assert(!('provenance' in n), '无血缘命中的字段不应携带 provenance');
      });

      await t('SO1B-7 契约不回退：剥掉 provenance 后 metric 键集与无源字段逐键一致', () => {
        const withProv = Object.keys(findL3(pkg, 'O1B_TEMP')).filter(k => k !== 'provenance').sort();
        const noProv = Object.keys(findL3(pkg, 'O1B_NOPROV')).sort();
        assertEq(JSON.stringify(withProv), JSON.stringify(noProv), '剥掉 provenance 后键集不变（ML predict 载荷形状不变）');
      });

      await t('SO1B-8 投影函数纯函数：FILE→FILE_IMPORT / MANUAL→MANUAL_ENTRY / is_unknown→UNKNOWN_SOURCE', () => {
        const base = { quality_grade: 'A', value_kind: 'OBSERVED', verification_status: 'VERIFIED', is_unknown: false, source_tag: 'SENTINEL_TAG_9F', source_system: 'SENTINEL_SYS_9F', lineage_id: 'x', transformation_history: [{ type: 't' }], timestamp: '2026-07-26T00:00:00Z' };
        assertEq(projFn({ ...base, acquisition_source: 'FILE', source_system: 'whatever.csv' }).source_class, 'FILE_IMPORT');
        assertEq(projFn({ ...base, acquisition_source: 'MANUAL', source_system: 'someone' }).source_class, 'MANUAL_ENTRY');
        assertEq(projFn({ ...base, acquisition_source: 'INTERNAL', is_unknown: true }).source_class, 'UNKNOWN_SOURCE');
        const proj = projFn({ ...base, acquisition_source: 'INTERNAL' });
        assert(!JSON.stringify(proj).includes('SENTINEL_'), '投影结果绝不含位号/系统名探针');
        assertEq(JSON.stringify(Object.keys(proj).sort()), JSON.stringify(['is_unknown', 'quality_grade', 'source_class', 'value_kind', 'verification_status']), '投影只产白名单五键');
      });

      await t('SO1B-9 脱敏兜底：残留含位号/系统名的 provenance 块被整块剔除（防御纵深）', () => {
        const leaky = {
          task_summary: { task_code: 'x', task_name: 'x', task_type: 'current_optimization', target_summary: '', constraint_summary: null, confidentiality_level: 'normal', plant_code: null },
          layer2_raw_material: [], layer4_intermediate: [], layer5_product_quality: [], layer6_constraint_boundary: [],
          layer1_static: [],
          layer3_process_dynamic: [{ area_code: 'A', area_name: 'A', stages: [{ stage_code: 'S', stage_name: 'S', units: [{ unit_code: 'U', unit_name: 'U', unit_type: 'reactor', is_key_unit: false, metrics: [{ field_code: 'O1B_TEMP', field_name: 't', actual_value: 1, unit: '℃', is_external_send: true, provenance: { source_tag: 'SENTINEL_TAG_9F', source_system: 'SENTINEL_SYS_9F', quality_grade: 'A' } }] }] }] }],
          provenance_summary: { runtime_mode: 'DEVELOPMENT', unknown_fields: ['O1B_SECRET_FIELD'] },
        };
        const out = desensO1b.desensitize(o1bTid, leaky);
        const m = (out.layer3_process_dynamic[0].stages[0].units[0].metrics || [])[0];
        assert(!('provenance' in m), '含位号/系统名的 provenance 块必须被兜底剔除');
        assert(!('unknown_fields' in (out.provenance_summary || {})), 'provenance_summary.unknown_fields 禁出');
        assert(!JSON.stringify(out).includes('SENTINEL_'), '脱敏产物全文不得含 SENTINEL_ 探针');
      });

      await t('SO1B-10（OPT-12）未分级新字段默认被覆盖率门拦截，经就地批量设 B 类后放行且拒绝降级 C 类', () => {
        const covMod = require(path.join(R, 'dist/services/outbound/outbound-policy-coverage'));
        const newCode = 'O1B_DRAFT_UNCLS';
        graphRepo.upsertField({ field_code: newCode, field_name: '未分级草稿温', unit: '℃', field_category: 'process' });
        db.prepare('DELETE FROM field_classification WHERE field_code = ?').run(newCode);
        const alias = 'F_O1BDRAFT000000000001';
        db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, original_value, desensitized_value, strategy_type)
          VALUES (?, 'metric', ?, '未分级草稿温', '120', ?, 'FIELD_ALIAS'),
                 (?, 'metric', ?, '未分级草稿温', '120', '0.45', 'P2_AFFINE')`).run(o1bTid, newCode, alias, o1bTid, newCode);

        const before = covMod.inspectOutboundPolicyCoverage(o1bTid, JSON.stringify({ metrics: [{ field_code: alias, value: 0.45 }] }));
        assert(before.some(i => i.field_code === newCode && i.issue_kind === 'UNCLASSIFIED'), '新建未分级字段默认应被拦截');

        // 企图将 C 类字段一并设 B 类必须拒绝
        let cBlocked = false;
        try {
          covMod.quickClassifyUnclassifiedFieldsToB({ task_id: o1bTid, field_codes: [newCode, 'O1B_BLOCKED'], operator_name: 'O1bAdmin' });
        } catch (err) {
          cBlocked = /C 类|禁止外发/.test(String(err && err.message || ''));
        }
        assert(cBlocked, 'C 类字段绝不允许借一键设 B 类降级放行');

        // 仅对未分级字段批量设 B 类 → 通过覆盖率门且不进还原白名单
        const res = covMod.quickClassifyUnclassifiedFieldsToB({ task_id: o1bTid, field_codes: [newCode], operator_name: 'O1bAdmin' });
        assertEq(res.updated_count, 1);
        const cls = db.prepare('SELECT classification, restore_whitelist, external_send_allowed FROM field_classification WHERE field_code = ?').get(newCode);
        assertEq(cls.classification, 'B');
        assertEq(cls.restore_whitelist, 0);
        assertEq(cls.external_send_allowed, 1);
        const after = covMod.inspectOutboundPolicyCoverage(o1bTid, JSON.stringify({ metrics: [{ field_code: alias, value: 0.45 }] }));
        assertEq(after.length, 0, '设为 B 类后应通过覆盖率检查');
      });
    }
  }

  return { db };
}

module.exports = { run };

