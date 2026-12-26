'use strict';

/**
 * V6.3 Q1：计量学格式化工具测试域（SQW2）。
 */
async function runQuantityFormatting({
  R, path, C, graphRepo,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ── QW2：formatQuantity 计量学格式化工具（规则 #17 / V6.0 §G1） ─────────────
  section('SQW2 formatQuantity 计量学格式化（precision_abs 定位数，非浮点结果位数）');
  {
    const qf = require(path.join(R, 'dist/services/quantity-format'));

    await t('SQW2-1 decimalsFromPrecisionAbs：常见精度换算', () => {
      assertEq(qf.decimalsFromPrecisionAbs(0.5), 1);   // 仪表精度 ±0.5℃ → 1 位小数
      assertEq(qf.decimalsFromPrecisionAbs(1), 0);      // ±1 → 整数
      assertEq(qf.decimalsFromPrecisionAbs(0.01), 2);   // ±0.01 → 2 位小数
      assertEq(qf.decimalsFromPrecisionAbs(0.05), 2);   // ±0.05 → 2 位小数
    });

    await t('SQW2-2 decimalsFromPrecisionAbs：缺失/非法值返回 null（未台账化）', () => {
      assertEq(qf.decimalsFromPrecisionAbs(null), null);
      assertEq(qf.decimalsFromPrecisionAbs(undefined), null);
      assertEq(qf.decimalsFromPrecisionAbs(0), null);
      assertEq(qf.decimalsFromPrecisionAbs(-0.5), null);
      assertEq(qf.decimalsFromPrecisionAbs(NaN), null);
    });

    await t('SQW2-3 formatQuantityValue：按 precision_abs 定位数，不由浮点结果位数决定', () => {
      assertEq(qf.formatQuantityValue(23.456789, 0.5), '23.5');
      assertEq(qf.formatQuantityValue(23.456789, 1), '23');
      assertEq(qf.formatQuantityValue(0.4273856, 0.01), '0.43');
    });

    await t('SQW2-4 formatQuantityValue：precision_abs 缺失退化 fallbackDecimals（默认 2）', () => {
      assertEq(qf.formatQuantityValue(23.456789, null), '23.46');
      assertEq(qf.formatQuantityValue(23.456789, null, { fallbackDecimals: 0 }), '23');
    });

    await t('SQW2-5 formatQuantityValue：缺失值走占位符，不抛错', () => {
      assertEq(qf.formatQuantityValue(null, 0.5), '--');
      assertEq(qf.formatQuantityValue(undefined, 0.5), '--');
      assertEq(qf.formatQuantityValue(NaN, 0.5), '--');
      assertEq(qf.formatQuantityValue(null, 0.5, { placeholder: 'N/A' }), 'N/A');
    });

    await t('SQW2-6 formatQuantityValue：协调/推算值带 ±不确定度', () => {
      assertEq(qf.formatQuantityValue(100.2, 0.1, { uncertainty: 0.34 }), '100.2 ± 0.3');
    });

    await t('SQW2-7 formatQuantity：按 field_code 同步查 field_dictionary.precision_abs', () => {
      graphRepo.upsertField({ field_code: 'SQW2_TEMP_PROBE', field_name: 'SQW2温度探针', unit: '℃', precision_abs: 0.5 });
      assertEq(qf.formatQuantity('SQW2_TEMP_PROBE', 88.849), '88.8');
      assertEq(qf.formatQuantity('SQW2_TEMP_PROBE', 88.849, { appendUnit: true }), '88.8 ℃');
    });

    await t('SQW2-8 formatQuantity：field_code 未在字典中登记 → 兜底位数，不抛错', () => {
      const out = qf.formatQuantity('SQW2_NONEXISTENT_XYZ', 12.3456);
      assertEq(out, '12.35');
    });

    await t('SQW2-9 B1-6 新封存报告中文状态转译与 precision_abs 计量格式化（非物理量不被误格式化）', () => {
      const { getDatabase } = require(path.join(R, 'dist/main/database'));
      const { captureClosedReport, readClosedReport } = require(path.join(R, 'dist/services/closed-task-report'));
      const db = getDatabase();
      const stamp = Date.now() + '_' + Math.floor(Math.random() * 10000);
      const procCode = 'SQW2_PROC_' + stamp;
      const tempCode = 'SQW2_RPT_TEMP_' + stamp;
      const pressCode = 'SQW2_RPT_PRESS_' + stamp;
      const noPrecCode = 'SQW2_RPT_NOPREC_' + stamp;

      graphRepo.upsertField({ field_code: tempCode, field_name: '反应炉温', unit: '℃', precision_abs: 0.5, process_code: procCode });
      graphRepo.upsertField({ field_code: pressCode, field_name: '塔顶压力', unit: 'MPa', precision_abs: 0.01, process_code: procCode });
      graphRepo.upsertField({ field_code: noPrecCode, field_name: '未定精度指标', unit: '-', precision_abs: null, process_code: procCode });

      const taskCode = 'TASK_SQW2_' + stamp;
      const createdAt = '2026-12-26 09:00:00';
      const closedAt = '2026-12-26 10:30:00';
      const taskInfo = db.prepare(`
        INSERT INTO analysis_tasks (task_code, task_name, task_type, task_status, confidentiality_level, creator_name, created_at, analysis_completed_at, target_summary, constraint_summary, process_code, production_batch_id)
        VALUES (?, ?, 'target_achievement', 'archived', 'confidential', '测试工程师', ?, '2026-12-26 09:30:00', '提升收率', '温度不超限', ?, 'BATCH_20261226_01')
      `).run(taskCode, 'B1-6 封存报告测试任务', createdAt, procCode);
      const taskId = Number(taskInfo.lastInsertRowid);

      // 原料、工艺参数、产品质量、ML 预测、推荐建议与审计日志
      const matInfo = db.prepare(`INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?, 'MAT_A', '焦化原料A')`).run(taskId);
      db.prepare(`INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?, ?, ?, '反应炉温', 88.849, '℃')`).run(taskId, matInfo.lastInsertRowid, tempCode);
      db.prepare(`INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?, ?, ?, '未定精度指标', 42.12345, '-')`).run(taskId, matInfo.lastInsertRowid, noPrecCode);

      const areaInfo = db.prepare(`INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, 'AREA_1', '主装置区', 1)`).run(taskId);
      const stgInfo = db.prepare(`INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, 'STG_1', '加热段', 1)`).run(taskId, areaInfo.lastInsertRowid);
      const unitInfo = db.prepare(`INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, 'U_1', '主塔', 'column', 1)`).run(taskId, stgInfo.lastInsertRowid);
      db.prepare(`INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, setpoint_value, actual_value, unit) VALUES (?, ?, ?, ?, '塔顶压力', 123.456, 123.444, 'MPa')`).run(taskId, stgInfo.lastInsertRowid, unitInfo.lastInsertRowid, pressCode);

      db.prepare(`INSERT INTO ml_prediction_results (task_id, model_version, prediction_json, computed_at) VALUES (?, 'v1.2.0', ?, '2026-12-26 09:20:00')`).run(
        taskId,
        JSON.stringify({ predictions: [{ field_code: pressCode, predicted_value: 12.3456, current_value: 12.111, q10: 11.111, q90: 13.999, unit: 'MPa' }] })
      );

      db.prepare(`
        INSERT INTO recommendations (task_id, recommendation_code, recommendation_type, goal_type, goal_text, action_target_type, action_target_code, action_target_name, action_direction, suggested_range_min, suggested_range_max, unit, priority_level, risk_level, model_reasoning_summary, confidence_level, expert_decision_status, final_execution_value)
        VALUES
          (?, ?, 'process_param', 'target_achievement', '提高炉温', 'metric', ?, '反应炉温', 'increase', 100.14, 110.86, '℃', 10, 'low', '依据历史趋势', 'high', 'accepted', 105.54),
          (?, ?, 'process_param', 'target_achievement', '降低塔压', 'metric', ?, '塔顶压力', 'decrease', 1.234, 1.567, 'MPa', 5, 'low', '依据压差', 'medium', 'rejected', NULL)
      `).run(taskId, 'REC_SQW2_1_' + stamp, tempCode, taskId, 'REC_SQW2_2_' + stamp, pressCode);

      const { auditRepository } = require(path.join(R, 'dist/repositories/audit-repository'));
      auditRepository.writeAuditLog({
        action_code: 'TASK_STATUS_CHANGED',
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: '系统',
      });
      auditRepository.writeAuditLog({
        action_code: 'RECOMMENDATION_ACCEPTED',
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: '专家甲',
      });

      const seal = db.transaction(() => captureClosedReport(taskId, closedAt))();
      const zhHtml = seal.data.zh;

      // 1) 中文状态转译生效且不裸露英文内部码
      assert(zhHtml.includes('<td>目标达成</td>'), '任务类型应译为「目标达成」');
      assert(zhHtml.includes('<td>机密</td>'), '保密级别应译为「机密」');
      assert(zhHtml.includes('<td>已采纳</td>'), '决策状态 accepted 应译为「已采纳」');
      assert(zhHtml.includes('<td>已驳回</td>'), '决策状态 rejected 应译为「已驳回」');
      assert(zhHtml.includes('<td>升高</td>'), '调整方向 increase 应译为「升高」');
      assert(zhHtml.includes('<td>降低</td>'), '调整方向 decrease 应译为「降低」');
      assert(zhHtml.includes('<td>任务状态变更</td>'), '审计动作 TASK_STATUS_CHANGED 应译为「任务状态变更」');
      assert(zhHtml.includes('<td>采纳建议</td>'), '审计动作 RECOMMENDATION_ACCEPTED 应译为「采纳建议」');

      const forbiddenCodes = [
        'target_achievement', 'TASK_STATUS_CHANGED', 'RECOMMENDATION_ACCEPTED',
        'IN_DOMAIN', 'NEAR_BOUNDARY', 'corroborated', 'WITHIN', 'NO_LIMIT_DEFINED',
        '<td>accepted</td>', '<td>rejected</td>', '<td>increase</td>', '<td>decrease</td>',
      ];
      for (const code of forbiddenCodes) {
        assert(!zhHtml.includes(code), `新生成的中文封存报告不应裸露英文内部码：${code}`);
      }

      // 2) 带 precision_abs 的物理量按精度格式化；未配置精度的字段与非物理量（ID/时间/批次号）不被误格式化
      assert(zhHtml.includes('<td>88.8</td>'), 'precision_abs=0.5 的原料值 88.849 应格式化为 88.8');
      assert(zhHtml.includes('<td>123.46</td>') && zhHtml.includes('<td>123.44</td>'), 'precision_abs=0.01 的工艺值应保留 2 位小数');
      assert(zhHtml.includes('<td>12.35</td>') && zhHtml.includes('<td>11.11 ~ 14.00</td>'), 'ML 预测与分位数应按字段 precision_abs 格式化');
      assert(zhHtml.includes('<td>100.1</td>') && zhHtml.includes('<td>110.9</td>') && zhHtml.includes('<td>105.5</td>'), '推荐区间与批准值应按目标字段 precision_abs 格式化');
      assert(zhHtml.includes('<td>42.12345</td>'), '未配置 precision_abs 的字段应保持原值，禁止硬编码 toFixed(2) 冒充精度');
      assert(zhHtml.includes(taskCode) && zhHtml.includes('BATCH_20261226_01') && zhHtml.includes(createdAt) && zhHtml.includes(closedAt),
        '任务编码、批次号与时间戳不得被误格式化');

      // 3) 写入归档表后 readClosedReport 哈希校验通过
      db.prepare(`
        INSERT INTO analysis_tasks_archive (
          original_task_id, task_code, task_name, task_type, task_source,
          creator_name, confidentiality_level, task_status, target_summary,
          task_created_at, task_updated_at, snapshot_json, archived_at, archived_by, process_code
        ) VALUES (?, ?, ?, 'target_achievement', 'manual', '测试工程师', 'confidential', 'archived', '提升收率', ?, ?, ?, ?, '测试工程师', ?)
      `).run(taskId, taskCode, 'B1-6 封存报告测试任务', createdAt, closedAt, JSON.stringify({ archived_at: closedAt, closed_report: seal }), closedAt, procCode);
      const readBack = readClosedReport(taskId, 'zh');
      assertEq(readBack.sha256, seal.sha256, '回读新封存报告 SHA-256 应一致');
      assertEq(readBack.html, zhHtml, '回读新封存报告正文应一致');
    });

    await t('SQW2-10 B1-6 既有历史封存报告防篡改不可变保护：正文与 SHA-256 零变化', () => {
      const { getDatabase } = require(path.join(R, 'dist/main/database'));
      const { readClosedReport } = require(path.join(R, 'dist/services/closed-task-report'));
      const { contentSha256 } = require(path.join(R, 'dist/shared/contracts/canonical-hash'));
      const db = getDatabase();
      const stamp = Date.now() + '_' + Math.floor(Math.random() * 10000);
      const legacyTaskCode = 'TASK_LEGACY_' + stamp;
      const legacyClosedAt = '2025-08-01 12:00:00';
      const info = db.prepare(`
        INSERT INTO analysis_tasks (task_code, task_name, task_type, task_status, confidentiality_level, creator_name, target_summary, created_at)
        VALUES (?, '历史封存任务', 'target_achievement', 'archived', 'normal', '旧版用户', '历史封存目标', '2025-08-01 10:00:00')
      `).run(legacyTaskCode);
      const legacyTaskId = Number(info.lastInsertRowid);

      const legacyZhHtml = '<h1>工艺分析报告 · 结案封存</h1><p>历史正文原样留存：target_achievement / accepted / 88.849</p><section class="report-evidence-page" style="break-before:page;page-break-before:always;margin-top:24px"><p>legacy</p></section>';
      const legacyEnHtml = '<h1>Process Analysis Report · Closed</h1><p>legacy: target_achievement / accepted / 88.849</p><section class="report-evidence-page" style="break-before:page;page-break-before:always;margin-top:24px"><p>legacy</p></section>';
      const legacyData = {
        schema: 'gongzhice-closed-report-v1',
        task_id: legacyTaskId,
        task_code: legacyTaskCode,
        task_name: '历史封存任务',
        closed_at: legacyClosedAt,
        zh: legacyZhHtml,
        en: legacyEnHtml,
        evidence_sha256: 'a'.repeat(64),
      };
      const legacySha = contentSha256(legacyData);

      db.prepare(`
        INSERT INTO analysis_tasks_archive (
          original_task_id, task_code, task_name, task_type, task_source,
          creator_name, confidentiality_level, task_status, target_summary,
          task_created_at, task_updated_at, snapshot_json, archived_at, archived_by
        ) VALUES (?, ?, '历史封存任务', 'target_achievement', 'manual', '旧版用户', 'normal', 'archived', '历史封存目标', '2025-08-01 10:00:00', ?, ?, ?, '旧版用户')
      `).run(legacyTaskId, legacyTaskCode, legacyClosedAt, JSON.stringify({ archived_at: legacyClosedAt, closed_report: { data: legacyData, sha256: legacySha } }), legacyClosedAt);

      const readBack = readClosedReport(legacyTaskId, 'zh');
      assertEq(readBack.sha256, legacySha, '历史封存报告 SHA-256 必须零变化');
      assertEq(readBack.html, legacyZhHtml, '历史封存报告正文必须原样返回，不得重写或二次转译');

      // 篡改 1 个字符后防篡改校验必须拒绝
      const tampered = { ...legacyData, zh: legacyZhHtml.replace('88.849', '88.8') };
      db.prepare(`UPDATE analysis_tasks_archive SET snapshot_json=? WHERE original_task_id=?`)
        .run(JSON.stringify({ archived_at: legacyClosedAt, closed_report: { data: tampered, sha256: legacySha } }), legacyTaskId);
      let threw = false;
      try {
        readClosedReport(legacyTaskId, 'zh');
      } catch (err) {
        threw = String(err && err.message) === 'REPORT_SNAPSHOT_INVALID';
      }
      assert(threw, '篡改历史封存报告正文后必须抛出 REPORT_SNAPSHOT_INVALID');
    });
  }

}

module.exports = { run: runQuantityFormatting };
