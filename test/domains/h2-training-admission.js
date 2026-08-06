'use strict';

/** V6.3 Q1：V6.0 H2 训练准入门与数据质量看板领域。 */
async function run({
  R, testDir, path, fs, dbMod, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SH2 · V6.0 H2 训练准入门（H-03 A/B/C/D）+ 数据质量看板（H-04）');
  {
    let dqg2 = null, tas = null;
    try { dqg2 = require(path.join(R, 'dist/services/data-quality-gate-service')); } catch (e) { /* skip below */ }
    try { tas = require(path.join(R, 'dist/services/training-admission-service')); } catch (e) { /* skip below */ }

    if (!dqg2 || !tas) { skip('SH2 依赖缺失（training-admission-service 未编译）'); }
    else {
      // ── 纯判定规则表（不查库） ─────────────────────────────────────────────
      await t('SH2-1 规则表（H-03）：A 放行 / B 需批准 / C 禁正式 / D 全禁，逐格对齐', () => {
        const d = (g, p, ap) => tas.decideAdmission(g, p, !!ap).decision;
        assertEq(d('A', 'FORMAL', false), 'ALLOWED', 'A+正式应放行');
        assertEq(d('A', 'RESEARCH', false), 'ALLOWED', 'A+研发应放行');
        assertEq(d('B', 'FORMAL', false), 'PENDING_APPROVAL', 'B+正式未批准应待批准');
        assertEq(d('B', 'FORMAL', true), 'ALLOWED', 'B+正式已批准应放行');
        assertEq(d('B', 'RESEARCH', false), 'ALLOWED', 'B+研发应放行');
        assertEq(d('C', 'FORMAL', false), 'RESEARCH_ONLY', 'C+正式应禁止（仅研发）');
        assertEq(d('C', 'FORMAL', true), 'RESEARCH_ONLY', 'C 不得靠批准放行正式训练');
        assertEq(d('C', 'RESEARCH', false), 'ALLOWED', 'C+研发应放行');
        assertEq(d('D', 'FORMAL', true), 'BLOCKED', 'D 全禁（批准也不放行）');
        assertEq(d('D', 'RESEARCH', true), 'BLOCKED', 'D 研发同样全禁');
        assert(!tas.decideAdmission('B', 'FORMAL', false).allowed, 'PENDING_APPROVAL 的 allowed 必须为 false');
      });

      await t('SH2-2 未评估不猜等级：UNASSESSED 正式训练被拦、研发放行；worstGrade 序 A<B<C<UNASSESSED<D', () => {
        assertEq(tas.decideAdmission('UNASSESSED', 'FORMAL', true).decision, 'RESEARCH_ONLY', '未评估不得进正式训练');
        assertEq(tas.decideAdmission('UNASSESSED', 'RESEARCH', false).decision, 'ALLOWED', '未评估可作研发训练');
        assertEq(tas.worstGrade(['A', 'B']), 'B', '取最差=B');
        assertEq(tas.worstGrade(['A', 'C', 'UNASSESSED']), 'UNASSESSED', '未评估不得优于 C');
        assertEq(tas.worstGrade(['UNASSESSED', 'D']), 'D', 'D 最差');
        assertEq(tas.worstGrade([]), 'UNASSESSED', '空集合=未评估');
      });

      // ── 库层：落评估 → 准入 / 批准 / 看板 ──────────────────────────────────
      const sh2Path = path.join(testDir, 'sh2_admission_fixture.db');
      try { fs.rmSync(sh2Path, { force: true }); } catch (_) {}
      let sh2db = null;
      try { sh2db = dbMod.initDatabase(sh2Path); } catch (e) { console.log(`${C.yellow}⚠ SH2 建库失败: ${e.message}${C.reset}`); }

      if (!sh2db || !graphRepo) { skip('SH2 库层段建库/graphRepo 失败'); }
      else {
        const baseTs = Date.UTC(2025, 2, 1, 0, 0, 0);
        const mk = (fieldCode, values, opts = {}) => ({
          fieldCode, unit: opts.unit ?? '℃',
          points: values.map((v, i) => ({
            ts: new Date(baseTs + i * 30 * 60_000).toISOString(), value: v,
            qualityCode: opts.codes ? opts.codes[i] : undefined,
          })),
        });
        // 造字段（events.field_code 有 FK → field_dictionary）
        const mkField = (code, name, opts = {}) => {
          graphRepo.upsertField({ field_code: code, field_name: name, unit: opts.unit || '℃' });
          sh2db.prepare('UPDATE field_dictionary SET process_code=?, test_method=?, precision_abs=? WHERE field_code=?')
            .run(opts.processCode ?? 'SH2PC', opts.testMethod ?? null, opts.precisionAbs ?? 0.5, code);
        };
        // 落一次评估：返回 assessment id
        const persist = (fieldCode, assessment, batchId) => tas && dqg2.persistAssessment(sh2db, assessment, {
          entityType: 'field_series', entityId: fieldCode, batchId: batchId ?? null,
          assessedBy: 'sh2', assessedAt: new Date(baseTs + 3600_000).toISOString(),
        });
        // V6.0 F2：质量 batchId 已收口为 production_batches.id，夹具不再用自由文本批号。
        const insProdBatch = sh2db.prepare(`INSERT INTO production_batches
          (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`);
        for (const batchId of ['SH2-BATCH-1', 'SH2-BATCH-2']) {
          insProdBatch.run(batchId, 'SH2PC', 'process', batchId, 'open', new Date(baseTs).toISOString(), new Date(baseTs).toISOString());
        }
        const metaOk = (fc) => ({ fieldCode: fc, unit: '℃', calibrationStatus: 'ok' });

        // A 级：干净序列；B 级：只有 minor（校准临近到期）；C 级：major（越正常区间）；D 级：critical（越硬极值）
        const cleanVals = []; for (let i = 0; i < 30; i++) cleanVals.push(480 + Math.sin(i) * 2);
        mkField('SH2_A', 'SH2甲位温度');
        mkField('SH2_B', 'SH2乙位温度');
        mkField('SH2_C', 'SH2丙位温度');
        mkField('SH2_D', 'SH2丁位温度');
        const aA = dqg2.assessQuality(mk('SH2_A', cleanVals), metaOk('SH2_A'));
        const aB = dqg2.assessQuality(mk('SH2_B', cleanVals), { fieldCode: 'SH2_B', unit: '℃', calibrationStatus: 'due' });
        const aC = dqg2.assessQuality(mk('SH2_C', [480, 481, 999, 482, 483]),
          { fieldCode: 'SH2_C', unit: '℃', normalRangeMin: 400, normalRangeMax: 520, calibrationStatus: 'ok' });
        const aD = dqg2.assessQuality(mk('SH2_D', [480, 481, 1500, 482, 483]),
          { fieldCode: 'SH2_D', unit: '℃', hardMin: 0, hardMax: 600, calibrationStatus: 'ok' });

        await t('SH2-3 夹具等级就位：A/B/C/D 四条序列分别评为 A/B/C/D', () => {
          assertEq(aA.grade, 'A', `SH2_A 应 A，实为 ${aA.grade}（${aA.events.map(e => e.eventType)}）`);
          assertEq(aB.grade, 'B', `SH2_B 应 B，实为 ${aB.grade}（${aB.events.map(e => e.eventType)}）`);
          assertEq(aC.grade, 'C', `SH2_C 应 C，实为 ${aC.grade}（${aC.events.map(e => e.eventType)}）`);
          assertEq(aD.grade, 'D', `SH2_D 应 D，实为 ${aD.grade}（${aD.events.map(e => e.eventType)}）`);
          persist('SH2_A', aA, 'SH2-BATCH-1');
          persist('SH2_B', aB, 'SH2-BATCH-1');
          persist('SH2_C', aC, 'SH2-BATCH-2');
          persist('SH2_D', aD, null);
        });

        await t('SH2-4 准入（库层）：A 集合放行；C 集合正式训练被拦、研发放行', () => {
          const rA = tas.evaluateTrainingAdmission(sh2db, { purpose: 'FORMAL', entities: [{ entityType: 'field_series', entityId: 'SH2_A' }] });
          assertEq(rA.grade, 'A', 'A 集合等级');
          assertEq(rA.decision, 'ALLOWED', 'A 集合应放行');
          const rC = tas.evaluateTrainingAdmission(sh2db, { purpose: 'FORMAL', entities: [{ entityType: 'field_series', entityId: 'SH2_C' }] });
          assertEq(rC.decision, 'RESEARCH_ONLY', 'C 集合正式训练应被拦');
          assert(rC.blockers.length > 0, 'C 集合应给出阻断原因清单');
          const rCr = tas.evaluateTrainingAdmission(sh2db, { purpose: 'RESEARCH', entities: [{ entityType: 'field_series', entityId: 'SH2_C' }] });
          assertEq(rCr.decision, 'ALLOWED', 'C 集合研发训练应放行');
        });

        await t('SH2-5 混合集合取最差：A+D → D/BLOCKED，两用途皆禁', () => {
          const ents = ['SH2_A', 'SH2_D'].map(x => ({ entityType: 'field_series', entityId: x }));
          assertEq(tas.evaluateTrainingAdmission(sh2db, { purpose: 'FORMAL', entities: ents }).decision, 'BLOCKED', 'A+D 正式应 BLOCKED');
          assertEq(tas.evaluateTrainingAdmission(sh2db, { purpose: 'RESEARCH', entities: ents }).decision, 'BLOCKED', 'A+D 研发应 BLOCKED');
        });

        await t('SH2-6 未评估实体：无评估记录 → UNASSESSED，正式训练被拦并计数', () => {
          const r = tas.evaluateTrainingAdmission(sh2db, {
            purpose: 'FORMAL',
            entities: [{ entityType: 'field_series', entityId: 'SH2_A' }, { entityType: 'field_series', entityId: 'SH2_NO_ASSESS' }],
          });
          assertEq(r.grade, 'UNASSESSED', '含未评估实体应判 UNASSESSED');
          assertEq(r.unassessedCount, 1, '未评估计数');
          assertEq(r.decision, 'RESEARCH_ONLY', '未评估不得进正式训练');
        });

        // 训练候选（批准留痕对象）
        // dataset_sha256 有 UNIQUE(process_code, dataset_sha256) 约束 → 逐个候选发唯一伪哈希
        let _sh2CandSeq = 0;
        const mkCandidate = (fieldCodes, status) => {
          _sh2CandSeq += 1;
          const info = sh2db.prepare(`INSERT INTO model_training_candidates
            (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
            VALUES ('SH2PC','MANUAL_SELECTION','sh2-test',?,?,?,'sh2-tester',?)`)
            .run(JSON.stringify({ entities: fieldCodes.map(fc => ({ entityType: 'field_series', entityId: fc })) }),
              'sha-' + fieldCodes.join('-') + '-' + status + '-' + _sh2CandSeq, status, new Date(baseTs).toISOString());
          return Number(info.lastInsertRowid);
        };

        await t('SH2-7 B 级正式训练：无批准 → PENDING_APPROVAL；批准后 → ALLOWED（reviewed_* 留痕落库）', () => {
          const cid = mkCandidate(['SH2_B'], 'ready');
          const before = tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL');
          assertEq(before.grade, 'B', '候选等级应 B');
          assertEq(before.decision, 'PENDING_APPROVAL', 'B 级未批准应待批准');
          assert(!before.approval.approved, '未批准时 approval.approved 应为 false');
          const res = tas.approveTrainingCandidate(sh2db, { candidateId: cid, approvedBy: '张工', note: '缺口在停车时段' });
          assertEq(res.admission.decision, 'ALLOWED', '批准后应放行');
          const row = sh2db.prepare('SELECT reviewed_by, reviewed_at, review_note FROM model_training_candidates WHERE id=?').get(cid);
          assertEq(row.reviewed_by, '张工', '批准人应留痕');
          assertNotNull(row.reviewed_at, '批准时间应留痕');
          assertEq(row.review_note, '缺口在停车时段', '批准理由应留痕');
          // 重算（不经服务缓存）仍为放行
          assertEq(tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL').decision, 'ALLOWED', '重算应仍放行');
        });

        await t('SH2-8 批准硬规则：A 无需批准 / C 与 D 不可批准 / 理由必填 / 非 ready 不可批', () => {
          const grab = (fn) => { try { fn(); return null; } catch (e) { return e.errorCode || e.message; } };
          const cidA = mkCandidate(['SH2_A'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidA, approvedBy: 'x', note: 'n' })),
            'APPROVAL_NOT_NEEDED', 'A 级应报无需批准');
          const cidC = mkCandidate(['SH2_C'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidC, approvedBy: 'x', note: 'n' })),
            'APPROVAL_NOT_ALLOWED', 'C 级不可批准放行');
          const cidD = mkCandidate(['SH2_D'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidD, approvedBy: 'x', note: 'n' })),
            'APPROVAL_NOT_ALLOWED', 'D 级不可批准放行');
          const cidB2 = mkCandidate(['SH2_B'], 'ready');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidB2, approvedBy: 'x', note: '   ' })),
            'APPROVAL_NOTE_REQUIRED', '空理由应被拒');
          const cidConsumed = mkCandidate(['SH2_B'], 'consumed');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: cidConsumed, approvedBy: 'x', note: 'n' })),
            'CANDIDATE_NOT_READY', '非 ready 候选不可批准');
          assertEq(grab(() => tas.approveTrainingCandidate(sh2db, { candidateId: 999999, approvedBy: 'x', note: 'n' })),
            'CANDIDATE_NOT_FOUND', '不存在候选应报 NOT_FOUND');
        });

        await t('SH2-9 已驳回候选不算批准：status=rejected 且有 reviewed_by → 仍 PENDING_APPROVAL', () => {
          const cid = mkCandidate(['SH2_B'], 'ready');
          tas.approveTrainingCandidate(sh2db, { candidateId: cid, approvedBy: '李工', note: '先放行' });
          sh2db.prepare("UPDATE model_training_candidates SET status='rejected' WHERE id=?").run(cid);
          const r = tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL');
          assert(!r.approval.approved, '驳回后不得算已批准');
          assertEq(r.decision, 'PENDING_APPROVAL', '驳回后应回到待批准');
        });

        await t('SH2-10 候选实体解析：dataset_snapshot_json 无 entities/field_codes → 空清单（不猜数据）', () => {
          const info = sh2db.prepare(`INSERT INTO model_training_candidates
            (process_code, source_type, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
            VALUES ('SH2PC','IMPORTED_DATASET','{"rows":120}','sha-empty-1','ready','sh2-tester',?)`).run(new Date(baseTs).toISOString());
          const cid = Number(info.lastInsertRowid);
          const parsed = tas.resolveCandidateEntities(sh2db, cid);
          assertEq(parsed.entities.length, 0, '无实体声明应解析为空清单');
          assertEq(tas.evaluateCandidateAdmission(sh2db, cid, 'FORMAL').decision, 'RESEARCH_ONLY', '空清单=未评估 → 正式训练被拦');
          // field_codes 兼容形态
          const info2 = sh2db.prepare(`INSERT INTO model_training_candidates
            (process_code, source_type, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
            VALUES ('SH2PC','IMPORTED_DATASET','{"field_codes":["SH2_A"]}','sha-fc-1','ready','sh2-tester',?)`).run(new Date(baseTs).toISOString());
          const r2 = tas.evaluateCandidateAdmission(sh2db, Number(info2.lastInsertRowid), 'FORMAL');
          assertEq(r2.grade, 'A', 'field_codes 形态应展开为 field_series 实体');
        });

        await t('SH2-11 候选清单：默认只列 ready，按工艺过滤', () => {
          const ready = tas.listTrainingCandidates(sh2db, { processCode: 'SH2PC' });
          assert(ready.length > 0, '应有 ready 候选');
          assert(ready.every(c => c.status === 'ready'), '默认只列 ready');
          assertEq(tas.listTrainingCandidates(sh2db, { processCode: 'SH2PC_OTHER' }).length, 0, '异工艺应为空');
          assert(tas.listTrainingCandidates(sh2db, { processCode: 'SH2PC', status: 'consumed' }).some(c => c.status === 'consumed'),
            'status=consumed 应能列出');
        });

        // ── 看板（H-04） ─────────────────────────────────────────────────────
        await t('SH2-12 看板：完整率/综合分/等级分布按"每实体最新一次评估"统计（不重复计数）', () => {
          // 同一实体再落一次更新评估（更晚时间）：SH2_C 由 C 修好成 A
          const fixed = dqg2.assessQuality(mk('SH2_C', cleanVals), metaOk('SH2_C'));
          assertEq(fixed.grade, 'A', '修好的序列应 A');
          dqg2.persistAssessment(sh2db, fixed, {
            entityType: 'field_series', entityId: 'SH2_C', batchId: 'SH2-BATCH-2',
            assessedBy: 'sh2', assessedAt: new Date(baseTs + 7200_000).toISOString(),
          });
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assertEq(d.assessedEntities, 4, `应统计 4 个实体（每实体只算最新一次），实为 ${d.assessedEntities}`);
          const g = d.gradeDistribution;
          assertEq(g.A + g.B + g.C + g.D, 4, '等级分布总数应等于实体数');
          assertEq(g.C, 0, 'SH2_C 已修好，C 级应为 0');
          assertEq(g.A, 2, 'A 级应为 2（SH2_A + 修好的 SH2_C）');
          assertEq(g.B, 1, 'B 级应为 1');
          assertEq(g.D, 1, 'D 级应为 1');
          assert(d.completenessRate !== null && d.completenessRate > 0.5, `完整率应有值，实为 ${d.completenessRate}`);
          assert(d.overallScore !== null, '综合分应有值');
          assertEq(d.scopeEntities.length, 4, 'scopeEntities 应与统计口径一致');
          assertEq(d.scopeEntitiesTruncated, false, '4 条不应触发截断');
        });

        await t('SH2-13 看板：异常点按严重度计数 + 高频类型排序（只算最新评估）', () => {
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assertGt(d.anomalies.critical, 0, 'D 级序列应贡献阻断级异常');
          assert(d.anomalies.topEventTypes.length > 0, '应给出高频异常类型');
          assert(d.anomalies.topEventTypes.every(x => x.severity !== 'info'), 'info 级不进异常类型榜');
          assert(d.anomalies.topEventTypes.some(x => x.eventType === 'range_hard_violation'), '应含越硬极值类型');
        });

        await t('SH2-14 看板：失效仪表按字段聚合（卡死/质量码/校准）并带人语原因', () => {
          mkField('SH2_FLAT', 'SH2卡死位温度');
          const flat = dqg2.assessQuality(mk('SH2_FLAT', new Array(25).fill(480)), metaOk('SH2_FLAT'));
          assert(flat.events.some(e => e.eventType === 'detector_flatline'), '应触发 flatline');
          persist('SH2_FLAT', flat, null);
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          const hit = d.failingInstruments.find(x => x.fieldCode === 'SH2_FLAT');
          assertNotNull(hit, '失效仪表应含 SH2_FLAT');
          assert(hit.reasons.some(r => r.indexOf('卡死') >= 0), `原因应含卡死人语，实为 ${JSON.stringify(hit.reasons)}`);
          assertEq(hit.fieldName, 'SH2卡死位温度', '应带字段中文名（人语优先）');
        });

        await t('SH2-15 看板：缺失化验 = 化验类字段（有 test_method）中尚无评估的个数 + 有缺口的字段', () => {
          mkField('SH2_LAB_NEVER', 'SH2化验未上传', { testMethod: 'GB/T 8929' });
          mkField('SH2_LAB_GAP', 'SH2化验有缺口', { testMethod: 'GB/T 8929' });
          const gappy = dqg2.assessQuality(mk('SH2_LAB_GAP', [480, null, null, 483, null, 485]), metaOk('SH2_LAB_GAP'));
          assert(gappy.events.some(e => e.eventType.indexOf('completeness') === 0), '应触发完整性事件');
          persist('SH2_LAB_GAP', gappy, null);
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assertEq(d.missingLab.labFieldsTotal, 2, '化验类字段总数应为 2');
          assertEq(d.missingLab.neverAssessed, 1, '从未评估的化验字段应为 1（SH2_LAB_NEVER）');
          assert(d.missingLab.withGaps.some(x => x.fieldCode === 'SH2_LAB_GAP'), '有缺口的化验字段应上榜');
        });

        await t('SH2-16 看板：批次等级分布（含未绑定批次桶）+ 每批最差等级', () => {
          const d = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          const b1 = d.batchGradeDistribution.find(x => x.batchId === 'SH2-BATCH-1');
          assertNotNull(b1, '应有 SH2-BATCH-1 分组');
          assertEq(b1.worstGrade, 'B', `批次 1（A+B）最差等级应 B，实为 ${b1.worstGrade}`);
          const nul = d.batchGradeDistribution.find(x => x.batchId === null);
          assertNotNull(nul, '应有未绑定批次桶');
          assertEq(nul.worstGrade, 'D', '未绑定批次桶含 D 级');
          assertEq(d.batchGradeDistribution[d.batchGradeDistribution.length - 1].batchId, null, '未绑定批次应排在最后');
        });

        await t('SH2-17 看板：工艺过滤生效（异工艺字段不计入）', () => {
          mkField('SH2_OTHER_PC', 'SH2他工艺位温度', { processCode: 'SH2PC_OTHER' });
          persist('SH2_OTHER_PC', dqg2.assessQuality(mk('SH2_OTHER_PC', cleanVals), metaOk('SH2_OTHER_PC')), null);
          const mine = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC' });
          assert(!mine.scopeEntities.some(e => e.entityId === 'SH2_OTHER_PC'), '本工艺范围不应含他工艺字段');
          const other = tas.getQualityDashboard(sh2db, { processCode: 'SH2PC_OTHER' });
          assertEq(other.assessedEntities, 1, '他工艺应只 1 个实体');
          assertEq(other.gradeDistribution.A, 1, '他工艺该实体应 A 级');
        });

        await t('SH2-18 看板：空库（无评估）→ 完整率 null 而非 0（不用 0 冒充"已评估"）', () => {
          const emptyPath = path.join(testDir, 'sh2_empty_fixture.db');
          try { fs.rmSync(emptyPath, { force: true }); } catch (_) {}
          const edb = dbMod.initDatabase(emptyPath);
          const d = tas.getQualityDashboard(edb, {});
          assertEq(d.assessedEntities, 0, '空库应 0 实体');
          assertEq(d.completenessRate, null, '空库完整率应为 null');
          assertEq(d.overallScore, null, '空库综合分应为 null');
          assertEq(d.scopeEntities.length, 0, '空库 scopeEntities 应为空');
          try { edb.close(); } catch (_) {}
        });

        try { sh2db.close(); } catch (_) {}
      }
    }
  }

}

module.exports = { run };
