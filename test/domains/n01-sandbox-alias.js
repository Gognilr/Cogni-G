'use strict';

/** V6.3 Q1：N-01 恢复物理沙箱图谱别名一致性领域。 */
async function run({
  R, path, dbMod, auditRepo, graphRepo, taskRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('S122 N-01 恢复物理沙箱图谱别名一致性（F_xxxx 反查后 clamp 生效 + 溢出审计）');
  {
    let pipeline = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !auditRepo || !graphRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 2; _i++) skip('N-01 依赖缺失');
    } else {
      let s122Tid = null;
      // N-01 反向断言：修复前 restore 用 F_xxxx 别名查 getFieldSafeRange 必 miss，
      // clamp 不生效且无 CRITICAL_RECOVERY_OVERFLOW 审计；修复后两者必须同时成立。
      await t('S122-0 种子：字段 safe_range[300,400] + FIELD_ALIAS(F_9001→N01_T) + P2_AFFINE 映射', () => {
        const tr = taskRepo.createTask({ task_name: 'N-01别名沙箱', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'N-01测试', target_summary: '别名恢复沙箱' });
        s122Tid = tr.id;
        graphRepo.upsertField({ field_code: 'N01_T', field_name: 'N01温度', field_category: 'process', safe_range_min: 300, safe_range_max: 400 });
        // 图谱模式持久化的 FIELD_ALIAS 条目（与 external-model-call-service 写入形状一致）
        auditRepo.createTaskFieldMapping({
          task_id: s122Tid, external_call_id: null, target_field_category: 'metric',
          original_field_code: 'N01_T', original_field_name: 'N01_T', original_value: '',
          desensitized_value: 'F_9001', strategy_type: 'FIELD_ALIAS',
          strategy_params_json: JSON.stringify({ alias: 'F_9001', original_field_code: 'N01_T' }),
          correlation_group_id: null,
        });
        // 真实字段的数值映射（a=1,b=0,ε=0 → 逆变换恒等，聚焦沙箱行为本身）
        auditRepo.createTaskFieldMapping({
          task_id: s122Tid, external_call_id: null, target_field_category: 'metric',
          original_field_code: 'N01_T', original_field_name: 'N01温度', original_value: '350',
          desensitized_value: 'F_9001', strategy_type: 'P2_AFFINE',
          strategy_params_json: JSON.stringify({ a: 1, b: 0, epsilon: 0 }),
          correlation_group_id: null,
        });
        assertNotNull(s122Tid, '任务已建');
      });

      await t('S122-1 别名越界建议 → clamp 到 safe_range + CRITICAL_RECOVERY_OVERFLOW 审计', () => {
        const resp = { recommendations: [{ suggestion_five_part: {
          action: { action_target_code: 'F_9001' },
          magnitude: { suggested_range_min: -999, suggested_range_max: 500 },
        } }] };
        const out = pipeline.restore(s122Tid, resp, 'N-01测试');
        const mag = out.restored_json.recommendations[0].suggestion_five_part.magnitude;
        assertEq(mag.suggested_range_min, 300, 'min 应被 clamp 到 safe_range_min=300');
        assertEq(mag.suggested_range_max, 400, 'max 应被 clamp 到 safe_range_max=400');
        const log = xdb.prepare("SELECT detail_json FROM audit_logs WHERE action_code='CRITICAL_RECOVERY_OVERFLOW' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(s122Tid);
        assertNotNull(log, '应写 CRITICAL_RECOVERY_OVERFLOW 审计');
        assert(log.detail_json.indexOf('F_9001') >= 0, '审计 field_code 应记录别名 F_9001');
      });
    }
  }

}

module.exports = { run };

