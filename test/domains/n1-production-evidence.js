'use strict';

/** V6.3 Q1：V6.0 N1 生产证据门联判领域。 */
async function run({
  R, path, db, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SN1 V6.0 N1 生产证据门联判（Qualified/Conditional/Experimental/Blocked）');
  {
    let gateSvc = null;
    try { gateSvc = require(path.join(R, 'dist/services/production-evidence-gate-service')); }
    catch (e) { /* skip below */ }
    const ndb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!gateSvc || !ndb) { skip('production-evidence-gate-service 或 db 未加载'); }
    else {
      const { productionEvidenceGateService, evaluate, EVIDENCE_GATE_VERSION } = gateSvc;
      // 全绿七维基线（用于逐维制造缺陷）。
      const green = () => ({ dataGrade: 'A', modelStatus: 'QUALIFIED', ood: 'IN_DOMAIN', ruleVerdict: 'corroborated',
        ruleBlocked: false, physicsCheckPassed: true, safety: 'WITHIN', mv: 'MV_ACTIONABLE', economic: 'ACTUAL_COMPLETE', hierarchicalDivergence: false });

      await t('SN1-1 TC-EVID-001 全绿七维 → Qualified（纯函数）', () => {
        const v = productionEvidenceGateService.assess(green());
        assertEq(v.status, 'QUALIFIED', '全绿必须 Qualified');
        assertEq(v.reasons.length, 0); assertEq(v.conditions.length, 0); assertEq(v.experimental.length, 0);
      });

      await t('SN1-2 TC-EVID-002 逐维 B1~B6 制造 Blocked，验短路优先级 + reasons 全量 + fix 非空', () => {
        const cases = [
          ['DATA', { ...green(), dataGrade: 'D' }, 'DATA_GRADE_D'],
          ['MODEL', { ...green(), modelStatus: 'DEVELOPMENT' }, 'MODEL_NOT_VALIDATED'],
          ['OOD', { ...green(), ood: 'OUT_OF_DOMAIN' }, 'OOD_OUT'],
          ['RULE', { ...green(), ruleVerdict: 'contradicted' }, 'RULE_CONTRADICTED'],
          ['SAFETY', { ...green(), safety: 'EXCEEDED' }, 'SAFETY_EXCEEDED'],
          ['MV', { ...green(), mv: 'NON_MV' }, 'TARGET_NOT_MV'],
        ];
        for (const [dim, dims, code] of cases) {
          const v = productionEvidenceGateService.assess(dims);
          assertEq(v.status, 'BLOCKED', `${dim} 缺陷必须 Blocked`);
          assert(v.reasons.some(r => r.code === code), `${dim} 首因码应含 ${code}`);
          v.reasons.forEach(r => { const f = r.fix; assert(typeof f === 'string' ? f.length > 0 : Array.isArray(f), `${dim} fix 非空`); });
        }
        // §0-3：SUSPENDED/RETIRED 短路 Blocked。
        assertEq(productionEvidenceGateService.assess({ ...green(), modelStatus: 'SUSPENDED' }).status, 'BLOCKED', 'SUSPENDED 短路 Blocked');
        assertEq(productionEvidenceGateService.assess({ ...green(), modelStatus: 'RETIRED' }).status, 'BLOCKED', 'RETIRED 短路 Blocked');
        // Blocked 优先级高于经济：即使经济缺，只要有 Blocked 项状态仍是 Blocked，且经济不产生 reason。
        const both = productionEvidenceGateService.assess({ ...green(), dataGrade: 'D', economic: 'DECLARED_MISSING' });
        assertEq(both.status, 'BLOCKED'); assert(!both.reasons.some(r => r.dim === 'ECON' || r.code.startsWith('ECON')), '经济维绝不进 Blocked reasons');
      });

      await t('SN1-3 TC-EVID-003 VALIDATED / NEAR_BOUNDARY → Experimental（不产出正式建议）', () => {
        const v1 = productionEvidenceGateService.assess({ ...green(), modelStatus: 'VALIDATED' });
        assertEq(v1.status, 'EXPERIMENTAL', 'VALIDATED（证据账未完成）必须 Experimental');
        assert(v1.experimental.includes('MODEL_EVIDENCE_INCOMPLETE'), '触发项含 MODEL_EVIDENCE_INCOMPLETE');
        const v2 = productionEvidenceGateService.assess({ ...green(), ood: 'NEAR_BOUNDARY' });
        assertEq(v2.status, 'EXPERIMENTAL', 'NEAR_BOUNDARY 必须 Experimental');
        assert(v2.experimental.includes('OOD_NEAR_BOUNDARY'));
        // Experimental 优先级高于 Conditional：VALIDATED 且 C 级数据仍是 Experimental。
        assertEq(productionEvidenceGateService.assess({ ...green(), modelStatus: 'VALIDATED', dataGrade: 'C' }).status, 'EXPERIMENTAL');
      });

      await t('SN1-4 TC-EVID-004 C 级 / magnitude_doubt / ESTIMATED → Conditional，经济缺失不 Blocked（Rule #15）', () => {
        const v1 = productionEvidenceGateService.assess({ ...green(), dataGrade: 'C' });
        assertEq(v1.status, 'CONDITIONAL'); assert(v1.conditions.includes('DATA_GRADE_C'));
        const v2 = productionEvidenceGateService.assess({ ...green(), ruleVerdict: 'magnitude_doubt' });
        assertEq(v2.status, 'CONDITIONAL'); assert(v2.conditions.includes('RULE_MAGNITUDE_DOUBT'));
        // 仅经济非 ACTUAL_COMPLETE：Conditional，绝不 Blocked。
        for (const econ of ['ESTIMATED', 'SCENARIO', 'DECLARED_MISSING']) {
          const v = productionEvidenceGateService.assess({ ...green(), economic: econ });
          assertEq(v.status, 'CONDITIONAL', `经济=${econ} 仅降级不阻断`);
          assert(v.conditions.includes('ECON_' + econ)); assertEq(v.reasons.length, 0);
        }
        // OOD 缺证（ML 离线/unknown）不给绿章：落 Conditional。
        assertEq(productionEvidenceGateService.assess({ ...green(), ood: 'unknown' }).status, 'CONDITIONAL', 'OOD unknown → Conditional');
      });

      await t('SN1-5 归一化：OOD legacy 小写 in_dist → IN_DOMAIN（§0-2）', () => {
        assertEq(productionEvidenceGateService.assess({ ...green(), ood: 'in_dist' }).status, 'QUALIFIED', 'in_dist 归一为 IN_DOMAIN 后全绿');
        assertEq(productionEvidenceGateService.assess({ ...green(), ood: 'out_of_dist' }).status, 'BLOCKED', 'out_of_dist 归一为 OUT_OF_DOMAIN');
      });

      await t('SN1-6 V6.8 A3：未使用历史模型参考不阻断，证据等级封顶 CONDITIONAL', () => {
        const v = productionEvidenceGateService.assess({ ...green(), modelStatus: 'NOT_USED' });
        assertEq(v.status, 'CONDITIONAL', '即使其余六维全绿，无模型参考也不能到 QUALIFIED');
        assertEq(v.reasons.length, 0, '未使用模型不生成 Blocked 原因');
        assert(v.conditions.includes('MODEL_NOT_USED'), '条件清单明确记录模型维未使用');
        assertEq(productionEvidenceGateService.assess({ ...green(), modelStatus: 'SUSPENDED' }).status, 'BLOCKED', 'SUSPENDED 仍硬阻断');
        assertEq(productionEvidenceGateService.assess({ ...green(), modelStatus: 'RETIRED' }).status, 'BLOCKED', 'RETIRED 仍硬阻断');
      });

      await t('SN1-7 G4 正式快照：批次/模型由 DB 推导，未落权威表的五维 fail-closed', () => {
        const now = new Date().toISOString();
        const userId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)")
          .run('sn1-governed-' + Date.now(), 'SN1 Governed', 'x', 'admin', now).lastInsertRowid);
        const batchId = 'SN1-BATCH-' + Date.now();
        db.prepare(`INSERT INTO production_batches
          (id,process_code,batch_type,batch_no,status,data_quality_grade,created_by_user_id,created_at,updated_at)
          VALUES (?,'SN1-PC','process',?,'confirmed','A',?,?,?)`).run(batchId, batchId, userId, now, now);
        const r = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,creator_user_id,task_status,process_code,production_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?, 'draft','SN1-PC',?,?,?)")
          .run('N1-SNAP-' + Date.now(), 'N1 快照测试', 'diagnosis', 'manual', 1, 'x', 'tester', userId, batchId, now, now);
        const taskId = Number(r.lastInsertRowid);
        const gov = require(path.join(R, 'dist/services/governance-service')).governanceService;
        const actor = { userId, name: 'SN1 Governed', role: 'admin' };
        gov.grantAccess(actor, userId, 'PROCESS_ENGINEER', {
          action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: batchId, scope: {},
        });
        const out = productionEvidenceGateService.snapshot({ task_id: taskId, batch_id: batchId,
          dims: { ...green(), ood: 'in_dist' }, refs: { assessmentId: 'H1-x', ood_score: 0.2 },
          actor_user_id: userId, actor_name: actor.name, actor_role: actor.role });
        assertEq(out.status, 'BLOCKED', 'renderer 全绿不得替代服务端证据');
        assertEq(out.ood_status, null, '无权威 OOD 表引用时必须缺证');
        const row = db.prepare('SELECT * FROM production_evidence_snapshots WHERE id=?').get(out.id);
        assertNotNull(row); assertEq(row.evidence_status, 'BLOCKED');
        assertEq(row.data_grade, 'A'); assertEq(row.model_status, 'NOT_USED'); assertEq(row.ood_status, null);
        assertEq(row.economic_status, 'DECLARED_MISSING'); assertEq(row.derivation_source, 'SERVER_DB_FACTS');
        assert(!('mv_status' in row), '快照表不得有 mv_status 列（裁定 0-1）');
        const j = JSON.parse(row.evidence_json);
        assertEq(j.gate_version, EVIDENCE_GATE_VERSION, 'evidence_json 带联判器版本号');
        assertEq(j.dims.modelStatus, 'NOT_USED', '无模型引用如实记为 NOT_USED');
        assertEq(j.dims.mv, 'NON_MV', '无权威 MV 来源时必须 fail-closed');
        assertEq(j.dims.ood, null, 'json 内 OOD 不采信 renderer');
        assertEq(j.refs.assessmentId, 'H1-x', 'refs 原样落库');
        const b = productionEvidenceGateService.snapshot({ task_id: taskId, batch_id: batchId,
          dims: { ...green(), ood: 'OUT_OF_DOMAIN' }, actor_user_id: userId, actor_name: actor.name, actor_role: actor.role });
        assertEq(b.status, 'BLOCKED'); assertEq(b.ood_status, null, 'renderer OUT_OF_DOMAIN 同样不是权威事实');
        assertEq(gateSvc.evaluate(gateSvc.normalizeDims({ ...green(), ood: 'OUT_OF_DOMAIN' })).status, 'BLOCKED', 'evaluate 纯函数导出可用');
      });
    }
  }

  // ══ SG3c V6.0 G3c 配置变更集 ═══════════════════════════════════════════════
}

module.exports = { run };
