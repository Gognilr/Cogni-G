'use strict';

/** V6.3 Q1：V6.0 I1 数据协调数学与精度契约领域。 */
async function run({
  R, path, fs, db, mlBridge, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SI1 V6.0 I1 数据协调数学与精度契约');
  {
    const cpSI1 = require('child_process');
    const pySI1 = fs.existsSync(path.join(R, 'ml', '.venv', 'Scripts', 'python.exe'))
      ? path.join(R, 'ml', '.venv', 'Scripts', 'python.exe') : 'python';
    const runEngineSI1 = (payload) => {
      const script = "import json,sys; from engines.reconciliation import reconcile; print(json.dumps(reconcile(json.load(sys.stdin))))";
      const out = cpSI1.spawnSync(pySI1, ['-c', script], {
        // Windows 冷启动首次加载 NumPy/SciPy 可受 Defender/IO 影响超过 60s；
        // 只放宽执行预算，不改数学结果、非零退出或精度断言。
        cwd: path.join(R, 'ml'), encoding: 'utf8', input: JSON.stringify(payload), timeout: 120000,
      });
      if (out.error) throw out.error;
      if (out.status !== 0) throw new Error(`reconciliation engine failed: ${(out.stderr || out.stdout || '').trim()}`);
      return JSON.parse(out.stdout.trim());
    };
    const closeToSI1 = (actual, expected, tolerance, message) =>
      assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} != ${expected} ±${tolerance}`);

    await t('SI1-1 三流股验算例：WLS 闭合、χ²、单约束诚实性与 GUM', () => {
      const r = runEngineSI1({
        constraints: [[1, -1, -1]], c: [0], y: [100, 60, 38], sigma: [1, 0.8, 0.5],
        measured_mask: [true, true, true], labels: ['F_in', 'F_out_1', 'F_out_2'], alpha: 0.05,
      });
      assertEq(r.status, 'PASSED', '三流股基准应通过整体检验');
      [[98.9418, 60.67725, 38.26455], [0.68622, 0.6506, 0.46576]].forEach((expected, row) => {
        const actual = row === 0 ? r.x_hat : r.u_hat;
        expected.forEach((v, i) => closeToSI1(actual[i], v, 1e-4, `三流股 ${row === 0 ? 'x_hat' : 'u_hat'}[${i}]`));
      });
      closeToSI1(r.x_hat[0] - r.x_hat[1] - r.x_hat[2], 0, 1e-9, '协调值必须严格闭合');
      closeToSI1(r.chi2.obs, 2.1164, 1e-4, 'χ² 观测值');
      assertEq(r.chi2.df, 1, '单约束 df=1');
      assertEq(r.localization_capable, false, '单约束不具备测点定位力');
      assert(r.u_hat.every((u, i) => u <= [1, 0.8, 0.5][i]), 'GUM 协调后标准不确定度不得增大');
    });

    await t('SI1-2 单约束显著失配：失败但不得伪造单点定位', () => {
      const r = runEngineSI1({
        constraints: [[1, -1, -1]], c: [0], y: [110, 60, 38], sigma: [1, 0.8, 0.5],
        measured_mask: [true, true, true], labels: ['F_in', 'F_out_1', 'F_out_2'], alpha: 0.05,
      });
      assertEq(r.status, 'FAILED', '单约束显著闭合误差必须失败');
      assertEq(r.localization_capable, false, '单约束失败仍不得声称可定位');
      assertEq(r.eliminated.length, 0, '冗余度耗尽前不得顺序剔除测点');
    });

    await t('SI1-3 双约束显著误差：Šidák 阈值后的序贯剔除只指认越限点', () => {
      const r = runEngineSI1({
        constraints: [[1, -1, -1, 0], [0, -1, 0, 1]], c: [0, 0], y: [100, 60, 48, 60], sigma: [1, 1, 1, 1],
        measured_mask: [true, true, true, true], labels: ['F1', 'F2', 'F3', 'F4'], alpha: 0.05,
      });
      assertEq(r.status, 'PASSED_AFTER_ELIMINATION', '显著单点误差剔除后应通过');
      assertEq(r.eliminated.length, 1, '只应剔除一个越限测点');
      assertEq(r.eliminated[0].label, 'F3', '应指认注入误差的 F3');
      assertEq(r.eliminated[0].step, 1, '首轮剔除');
      assert(Math.abs(r.eliminated[0].z) > 2.49, '剔除点必须超过 n=4、α=.05 的 Šidák 双侧阈值');
      assertEq(r.adjustments[2], null, '被剔除点必须作为未测变量而非继续带调整量');
    });

    await t('SI1-4 不可观测未测变量：引擎必须返回 UNOBSERVABLE', () => {
      const r = runEngineSI1({
        constraints: [[1, -1, 0]], c: [0], y: [100, 100, 0], sigma: [1, 1, 1],
        measured_mask: [true, true, false], labels: ['A', 'B', 'unmeasured_C'], alpha: 0.05,
      });
      assertEq(r.status, 'UNOBSERVABLE', '未测列不在独立约束中时不得虚假求解');
    });

    await t('SI1-5 TS 服务只从 precision_abs 构造 σ=a/√3，缺精度不猜', async () => {
      let reconciliationSvc = null;
      try { ({ reconciliationService: reconciliationSvc } = require(path.join(R, 'dist/services/reconciliation-service'))); } catch (e) { throw e; }
      const si1Id = `SI1-${Date.now()}`;
      const measuredCode = `${si1Id}-measured`, missingCode = `${si1Id}-missing`;
      db.prepare('INSERT INTO field_dictionary (field_code,field_name,data_type,field_category,unit,standard_field_type,precision_abs) VALUES (?,?,?,?,?,?,?)')
        .run(measuredCode, 'SI1 measured', 'number', 'process', 'kg/h', 'flow', 3);
      db.prepare('INSERT INTO field_dictionary (field_code,field_name,data_type,field_category,unit,standard_field_type,precision_abs) VALUES (?,?,?,?,?,?,NULL)')
        .run(missingCode, 'SI1 missing', 'number', 'process', 'kg/h', 'flow');
      db.prepare('INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(si1Id, 'SI1', 'process', si1Id, 'confirmed', new Date().toISOString(), new Date().toISOString());
      const model = reconciliationSvc.save(null, {
        process_code: 'SI1', name: si1Id, input_definition: [measuredCode], output_definition: [missingCode], status: 'active',
      }, 'SI1 tester');
      const original = mlBridge.reconcile;
      let captured = null;
      mlBridge.reconcile = async (payload) => {
        captured = payload;
        return { status: 'NO_REDUNDANCY', x_hat: [10, 10], adjustments: [0, null], z_scores: [null, null], chi2: null,
          eliminated: [], u_hat: [1, 1], localization_capable: false };
      };
      try {
        const result = await reconciliationSvc.run({
          model_id: model.id,
          batch_id: si1Id,
          values: {
            [measuredCode]: { value: 10, unit: 'kg/h', source: 'MANUAL_VERIFIED', source_record_id: `${si1Id}:measured` },
            [missingCode]: { value: 10, unit: 'kg/h', source: 'MANUAL_VERIFIED', source_record_id: `${si1Id}:missing` },
          },
        });
        closeToSI1(captured.sigma[0], Math.sqrt(3), 1e-12, 'precision_abs=3 的 σ');
        assertEq(captured.measured_mask[0], true, '有精度的数值是测量变量');
        assertEq(captured.measured_mask[1], false, '缺 precision_abs 的数值必须变为未测变量');
        assertEq(result.excluded_missing_precision.join(','), missingCode, '缺精度字段必须显式回传异常队列');
      } finally { mlBridge.reconcile = original; }
    });
  }

}

module.exports = { run };

