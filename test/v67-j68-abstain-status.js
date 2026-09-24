'use strict';
/**
 * TC67-J68-ABSTAIN-STATUS
 * —— 模型**主动拒答**不得被记成"算错了"或"服务挂了"；拒答里带 OUT_OF_DOMAIN 时，
 *    必须走 A-01 的 L1 禁令并落下它自己的审计。
 *
 * 缺陷背景（2026-09-19 阶段 5 T15 取证顺带查实）：
 *   · 装机库里 `PRODUCTION_OOD_RECOMMENDATION_BLOCKED` **0 条**，而模型确实对
 *     第二条批次拒答过。真相是那条 L1 禁令挂在"解析 prediction_json 后看
 *     `applicability_domain.level`"的分支上，而侧车判超域时是**直接抛拒答**、
 *     根本走不到那里 ⇒ **那条禁令从写下那天起一条审计都没落过**。
 *   · 两条 `DECISION_EVIDENCE_BLOCKED` 的 detail 里 `reason_codes:["ML_UQ_ABSTAIN"]`，
 *     而 `ml_status` 分别是 `failed` 与 `unavailable`——一次**正确的保守行为**
 *     被写成了故障，看的人只能往 API Key、网络那边排查（「拒答不是不可用」同族）。
 *
 * 判据守**能力**：
 *   ① 识别层仍把拒答与故障分开；A1 再把非 OOD 拒答的决策证据记为 `not_used`；
 *   ② 拒答原因里带 OUT_OF_DOMAIN 时，走的是 L1 那条路（原因码 OUT_OF_DOMAIN + 专属审计）；
 *   ③ 不带 OUT_OF_DOMAIN 的普通拒答**不得**误触 L1（否则等于把所有拒答都说成超域）；
 *   ④ 真正的不可用/超时仍记 unavailable（分型不能一锅端）。
 *
 * 用法：npx electron --no-sandbox test/v67-j68-abstain-status.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j68-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'j68.db'));
    const bridge = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));

    // ── 源码面：分型必须真的接线（服务在、没接上 = 白写）───────────────────
    const svcPath = path.join(root, 'src', 'services', 'external-model-call-service.ts');
    const src = fs.readFileSync(svcPath, 'utf8');

    check('① 决策证据区分 not_used 与 abstained，且第一道规则允许记不适用', () => {
      assert.ok(/ml_status: 'passed' \| 'failed' \| 'skipped' \| 'unavailable' \| 'abstained' \| 'not_used'/.test(src),
        'DecisionEvidenceStatus.ml_status 必须包含可选 ML 的 not_used');
      assert.ok(/first_rule_status: 'passed' \| 'violated' \| 'failed' \| 'skipped' \| 'not_applicable'/.test(src),
        '第一道预测规则必须能明确记录 not_applicable');
    });
    check('① 拒答分支记 abstained（而不是 failed / unavailable）', () => {
      const at = src.indexOf('isMlPredictionAbstained(mlErr)');
      assert.ok(at > 0, '找不到拒答分支');
      const segment = src.slice(at, at + 700);
      assert.ok(/mlStatus: 'abstained'/.test(segment),
        `拒答分支的 mlStatus 应为 abstained，实际片段：${segment.slice(0, 220)}`);
      assert.ok(!/mlStatus: 'failed'/.test(segment), '拒答分支不得再记 failed');
    });
    check('④ 真正的不可用/超时仍记 unavailable（分型不能一锅端）', () => {
      assert.ok(/reasonCode: isTimeout \? 'ML_PREDICT_TIMEOUT' : 'ML_PREDICT_UNAVAILABLE'/.test(src));
      const at = src.indexOf("isTimeout ? 'ML_PREDICT_TIMEOUT'");
      assert.ok(/mlStatus: 'unavailable'/.test(src.slice(at, at + 300)), '不可用分支应保持 unavailable');
    });
    check('② OOD 拒答接回 L1 禁令：落 PRODUCTION_OOD_RECOMMENDATION_BLOCKED 且标明来自拒答', () => {
      const at = src.indexOf('classified.outOfDomain');
      assert.ok(at > 0, '拒答里的 OUT_OF_DOMAIN 必须被判出来并接上 L1');
      const segment = src.slice(at, at + 1200);
      assert.ok(/PRODUCTION_OOD_RECOMMENDATION_BLOCKED/.test(segment), '必须落 L1 专属审计');
      assert.ok(/isFormalRecommendationAllowed\(\['OUT_OF_DOMAIN'\]\)/.test(segment),
        '必须走同一条降级禁令判定，而不是另写一套');
      assert.ok(/source: 'ml_abstain'/.test(segment), '审计要说清这次 L1 是从拒答那条路来的');
      assert.ok(/reasonCode: 'OUT_OF_DOMAIN'/.test(segment), '给用户的原因码要是 OUT_OF_DOMAIN，不是泛泛的拒答');
    });
    check('③ 非 OOD 拒答转为未使用证据，不调用阻断 helper；OOD 专门走 L1', () => {
      const continuation = src.indexOf('// 无预测值不是规则通过');
      const at = continuation >= 0 ? src.indexOf('recordMlNotUsed(classified.reasonCode', continuation) : -1;
      assert.ok(at > 0, '非 OOD 拒答应转记 ML_PREDICTION_NOT_USED');
      const segment = src.slice(at, at + 450);
      assert.ok(/abstain_reason_codes/.test(segment), '应保留拒答本身的原因码');
      assert.ok(!/stopForMissingDecisionEvidence/.test(segment), '普通拒答不得继续阻断决策链');
    });

    // ── 行为面：拒答错误对象的原因码真的带得出来（不是靠源码字符串猜）────────
    check('② 前置：拒答错误对象确实携带 reasonCodes（否则上面那条判定恒假）', () => {
      const err = new bridge.MlPredictionAbstainedError({
        abstain_reasons: ['OUT_OF_DOMAIN', 'FEATURES_MISSING'],
        supplement_evidence: ['more_batches'],
        input_coverage: { covered: 40, total: 47, filled_cols: ['a__std'] },
      });
      assert.strictEqual(err.code, 'ML_UQ_ABSTAIN');
      assert.deepStrictEqual(err.reasonCodes, ['OUT_OF_DOMAIN', 'FEATURES_MISSING']);
      assert.ok(bridge.isMlPredictionAbstained(err), '跨模块判定必须认得它');
    });
    check('② 对照：不带 OUT_OF_DOMAIN 的拒答，原因码里确实没有它', () => {
      const err = new bridge.MlPredictionAbstainedError({ abstain_reasons: ['FEATURES_MISSING'] });
      assert.ok(!err.reasonCodes.includes('OUT_OF_DOMAIN'));
    });
    check('② 拒答自带的诊断能摊成人话（拒答不是"没信息"，信息一直挂在错误对象上）', () => {
      const err = new bridge.MlPredictionAbstainedError({
        abstain_reasons: ['FEATURES_MISSING'],
        supplement_evidence: ['more_batches'],
        input_coverage: { covered: 40, total: 47, filled_cols: ['x__std', 'y__std'] },
      });
      const text = bridge.describeMlAbstain(err);
      assert.ok(/命中训练特征 40\/47/.test(text), `实际：${text}`);
      assert.ok(/窗口标准差列/.test(text), '全是 __std 时必须直说重试无用、要重建任务');
    });

    // ── 渲染层：拒答的人话解释仍在（原因码不许裸奔上屏）─────────────────────
    const appJs = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
    check('拒答原因码有人话解释，且明说与大模型配置无关', () => {
      assert.ok(/ML_UQ_ABSTAIN/.test(appJs), '渲染层必须登记该原因码');
      const at = appJs.indexOf('ML_UQ_ABSTAIN');
      assert.ok(/主动拒答/.test(appJs.slice(at, at + 200)), '解释必须说清是"主动拒答"');
    });

    console.log(`[TC67-J68-ABSTAIN-STATUS] 通过 ${passed.length} 项`);
    passed.forEach(name => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J68-ABSTAIN-STATUS] 失败 ${failed.length} 项`);
      failed.forEach(msg => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J68-ABSTAIN-STATUS] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(failed.length ? 1 : 0);
  }
});
