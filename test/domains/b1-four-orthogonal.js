'use strict';

/**
 * V6.3 Q1：V6.0 B1 四正交维度贯穿领域（SB1）。
 */
async function run({
  R, testDir, path, fs, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SB1 · V6.0 B1 四正交维度贯穿（IndustrialDataPoint / data_lineage_records / assertNoAssumedValues）');
  {
    const idp = require(path.join(R, 'dist/services/industrial-data-point'));
    const dpRepo = require(path.join(R, 'dist/services/data-point-repository'));
    const rtmB1 = require(path.join(R, 'dist/services/runtime-mode-service'));

    const sb1Path = path.join(testDir, 'sb1_b1_fixture.db');
    try { fs.rmSync(sb1Path, { force: true }); } catch (_) {}
    let sb1db;
    try { sb1db = dbMod.initDatabase(sb1Path); }
    catch (e) { console.log(`${C.yellow}⚠ SB1 建库失败: ${e.message}${C.reset}`); }

    if (!sb1db) { skip('SB1 依赖缺失'); }
    else {
      const basePoint = {
        value: 501.2,
        unit: 'degC',
        timestamp: '2026-07-24T10:00:00.000Z',
        sourceSystem: 'test-harness',
        valueKind: 'OBSERVED',
        acquisitionSource: 'INTERNAL',
        verificationStatus: 'UNVERIFIED',
        qualityGrade: 'A',
        transformationHistory: [],
        version: 1,
      };

      await t('SB1-1 IndustrialDataPoint 校验：合法四维通过', () => {
        const v = idp.validateIndustrialDataPoint(basePoint);
        assertEq(v.valid, true, `应校验通过：${JSON.stringify(v.errors)}`);
      });

      await t('SB1-2 IndustrialDataPoint 校验：非法枚举被拒（四维各试一个）', () => {
        const bads = [
          { ...basePoint, valueKind: 'GUESSED' },
          { ...basePoint, acquisitionSource: 'CLOUD' },
          { ...basePoint, verificationStatus: 'TRUSTED' },
          { ...basePoint, qualityGrade: 'S' },
        ];
        for (const bad of bads) {
          const v = idp.validateIndustrialDataPoint(bad);
          assert(v.valid === false, `非法枚举应被拒：${JSON.stringify(bad)}`);
        }
        // 缺 transformationHistory / version 也应被拒
        const { transformationHistory, ...missing1 } = basePoint;
        assertEq(idp.validateIndustrialDataPoint(missing1).valid, false, '缺 transformationHistory 应被拒');
        const { version, ...missing2 } = basePoint;
        assertEq(idp.validateIndustrialDataPoint(missing2).valid, false, '缺 version 应被拒');
      });

      await t('SB1-3 recordDataPoint → listDataPoints 往返：四维一致 + 值/单位/来源均还原', () => {
        const point = {
          ...basePoint,
          value: 'observed-string-value',
          sourceTag: 'TT-101',
          sourceRecordId: 'rec-1',
          equipmentId: 'EQ-9',
          qualityCode: 'good',
          originalValue: 500.9,
          transformationHistory: [{ type: 'unit_convert', from: 'K', to: 'degC', by: '测试', at: '2026-07-24T09:00:00.000Z' }],
          version: 3,
        };
        const id = dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-1', point);
        assert(typeof id === 'string' && id.length > 0, 'recordDataPoint 应返回 lineage id');
        const rows = dpRepo.listDataPoints(sb1db, 'task', 'sb1-task-1');
        assertEq(rows.length, 1, '应读回 1 条');
        const back = rows[0].point;
        assertEq(back.valueKind, point.valueKind);
        assertEq(back.acquisitionSource, point.acquisitionSource);
        assertEq(back.verificationStatus, point.verificationStatus);
        assertEq(back.qualityGrade, point.qualityGrade);
        assertEq(back.value, point.value, '值应原样还原');
        assertEq(back.unit, point.unit);
        assertEq(back.sourceSystem, point.sourceSystem);
        assertEq(back.sourceTag, point.sourceTag);
        assertEq(back.equipmentId, point.equipmentId, 'equipmentId 应经 envelope 往返还原');
        assertEq(back.originalValue, point.originalValue, 'originalValue 应经 envelope 往返还原');
        assertEq(back.transformationHistory.length, 1, 'transformationHistory 应还原');
        assertEq(back.version, point.version);
      });

      await t('SB1-4 recordDataPoint 拒绝非法数据点（不落库）', () => {
        let threw = false;
        try { dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-bad', { ...basePoint, valueKind: 'NOPE' }); }
        catch (e) { threw = /校验失败/.test(e.message); }
        assert(threw, '非法数据点应在写入前被拒');
      });

      // —— assertNoAssumedValues / isNoAssumedValuesOk（A-01②，TC-RUNTIME-002） ——
      rtmB1.switchMode('DEVELOPMENT', { name: '测试' }, sb1db);
      dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-dev', { ...basePoint, valueKind: 'ASSUMED' });

      await t('SB1-5 DEVELOPMENT 模式：即使存在 ASSUMED 数据也放行（不阻断既有行为）', () => {
        assertEq(rtmB1.isNoAssumedValuesOk('sb1-task-dev', sb1db), true);
        rtmB1.assertNoAssumedValues('sb1-task-dev', sb1db); // 不应抛
      });

      rtmB1.switchMode('PRODUCTION', { name: '测试' }, sb1db);

      await t('SB1-6 PRODUCTION 模式：存在 ASSUMED 血缘行 → isNoAssumedValuesOk=false，assertNoAssumedValues 抛错并留审计', () => {
        assertEq(rtmB1.isNoAssumedValuesOk('sb1-task-dev', sb1db), false);
        let threw = false;
        try { rtmB1.assertNoAssumedValues('sb1-task-dev', sb1db); }
        catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN' && e.rule === 'A-01②'; }
        assert(threw, 'PRODUCTION 下存在 ASSUMED 数据必须抛 RUNTIME_MODE_FORBIDDEN(A-01②)');
        assertGt(
          sb1db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_ASSUMED_VALUE_BLOCKED'").get().n,
          0, '阻断必须留审计痕迹'
        );
      });

      await t('SB1-7 PRODUCTION 模式：quality_grade=BLOCKED 同样被阻断', () => {
        dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-blocked', { ...basePoint, qualityGrade: 'BLOCKED' });
        let threw = false;
        try { rtmB1.assertNoAssumedValues('sb1-task-blocked', sb1db); }
        catch (e) { threw = e.errorCode === 'RUNTIME_MODE_FORBIDDEN'; }
        assert(threw, 'PRODUCTION 下 BLOCKED 等级数据必须阻断');
      });

      await t('SB1-8 PRODUCTION 模式：全 OBSERVED/A 级数据放行', () => {
        dpRepo.recordDataPoint(sb1db, 'task', 'sb1-task-clean', { ...basePoint, valueKind: 'OBSERVED', qualityGrade: 'A' });
        assertEq(rtmB1.isNoAssumedValuesOk('sb1-task-clean', sb1db), true);
        rtmB1.assertNoAssumedValues('sb1-task-clean', sb1db); // 不应抛
      });

      await t('SB1-9 TC-RUNTIME-002 端到端：任务状态机在 READY_FOR_REVIEW 流转处已接线 assertNoAssumedValues', () => {
        const src = fs.readFileSync(path.join(R, 'src/services/task-state-machine.ts'), 'utf8');
        assert(src.includes('assertNoAssumedValues'), 'task-state-machine 应引用 assertNoAssumedValues');
        const idxReady = src.indexOf('TaskStatus.READY_FOR_REVIEW');
        const idxAssert = src.indexOf('assertNoAssumedValues(taskId)');
        assertGt(idxAssert, idxReady, 'assertNoAssumedValues 调用应位于 READY_FOR_REVIEW 分支内');
      });

      try { sb1db.close(); } catch (_) {}
    }
  }

}

module.exports = { run };

