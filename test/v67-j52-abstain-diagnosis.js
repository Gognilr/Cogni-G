'use strict';
/*
 * V6.7 J52：ML 拒答必须按"拒答"归因，且把它自己带着的诊断说出来。
 *
 * 缺陷原状（2026-09-18 装机实测，第二批次 FCC-2026-0601 回归）：
 *   任务 #1 点「重试 → 重新审核 → 脱敏预览」后，弹层给的是
 *     [ML_PREDICT_UNAVAILABLE] ML 预测不可用：H5 自适应不确定性拒答：
 *     FEATURES_MISSING、FEATURE_ALIGNMENT_DEGRADED、OUT_OF_DOMAIN、INTERVAL_WIDE
 *     排查思路：① 确认「模型配置中心」已配置并启用大模型 ② 提示词模板 ③ API Key 与余额 ④ 外发记录
 *   四条排查思路**没有一条与真因有关**。真因是：这个任务建于窗口特征口径升级（v97）之前，
 *   四张任务值表的 `fluctuation_value` 全是 NULL（实测原料 7/7、产品 9/9、中间产物 3/3 全缺），
 *   模型因此判特征缺失而拒答——与大模型配置、API Key、网络统统无关。
 *
 *   两层错误叠在一起：
 *   ① `ML_PREDICT_UNAVAILABLE` 的语义是"服务有问题、重试可恢复"，而 ABSTAIN 是
 *      "模型跑了、证据不足不敢答"。`isMlPredictionAbstained()` 这个判据**导出了却没有任何调用方**
 *      （死层的又一种形态），于是拒答被并进了"不可用"。
 *   ② `MlPredictionAbstainedError` 本来就带着 `supplementEvidence` 与
 *      `inputCoverage.filled_cols`（侧车明说缺了哪些列），这些**整个被丢掉**，只剩一句话。
 *
 * 门守的是能力，不守某一句文案：
 *   ① 拒答要能被判出来，且与"不可用/超时/契约漂移"分得开；
 *   ② 拒答诊断必须说出命中率与缺失的列名——不能只留一句拒答理由；
 *   ③ 缺失列全是 `__std` 时，必须给出可操作动作（重建任务），因为那次迁移不回填存量，
 *      重试一万次也不会变好；
 *   ④ 渲染层的原因码指引必须覆盖 ML 段，且兜底话术不得假设失败一定在外发段。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
// ml-bridge-service 的依赖链会拉到 main/logger，它在加载时就读 app.isPackaged。
const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => root } };
  }
  return _origLoad.apply(this, arguments);
};

const DIST = path.join(root, 'dist');
const {
  MlPredictionAbstainedError,
  isMlPredictionAbstained,
  isMlFeatureContractBlocked,
  describeMlAbstain,
} = require(path.join(DIST, 'services', 'ml-bridge-service'));

let passed = 0;
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };

(function main() {
  console.log('V6.7 J52：拒答要按拒答归因，并说出自己带的诊断');

  // ── ① 拒答可判别，且与其它 ML 失败分得开 ────────────────────────────────
  {
    const abstain = new MlPredictionAbstainedError({
      abstain_reasons: ['FEATURES_MISSING', 'OUT_OF_DOMAIN'],
      supplement_evidence: ['近 24h 化验值'],
      input_coverage: { covered: 27, total: 47, filled_cols: ['a__std', 'b__std'] },
    });
    assert.strictEqual(isMlPredictionAbstained(abstain), true,
      '拒答必须能被判出来——判据没人调用时，它就会被并进「服务不可用」');
    assert.strictEqual(isMlFeatureContractBlocked(abstain), false,
      '拒答不是特征契约漂移，两者的处置完全不同（前者补数据，后者重训/回滚模型）');
    assert.strictEqual(isMlPredictionAbstained(new Error('connect ECONNREFUSED')), false,
      '真正的服务不可用不得被当成拒答');
    assert.strictEqual(isMlPredictionAbstained(null), false, 'null 不得被当成拒答');
    ok('拒答可判别，且与契约漂移/服务不可用分得开');
  }

  // ── ①b 判据必须真的被调用——导出了没人用就是死层（这次就是这么坏的）────────
  {
    const callSrc = fs.readFileSync(
      path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
    assert(/isMlPredictionAbstained\s*\(/.test(callSrc),
      'ML 预测失败的处置里必须调用 isMlPredictionAbstained：'
      + '这个判据此前导出了却没有任何调用方，于是拒答被并进了「服务不可用」');
    assert(callSrc.includes("'ML_UQ_ABSTAIN'"),
      '拒答必须有自己的原因码，不能复用 ML_PREDICT_UNAVAILABLE——'
      + '后者的语义是「重试可恢复」，会把人引向完全不同的排查方向');
    assert(/describeMlAbstain\s*\(/.test(callSrc),
      '拒答时必须把错误对象自带的诊断摊开，否则界面上只剩一句拒答理由');
    ok('拒答判据与诊断在真实处置路径上被调用');
  }

  // ── ② 诊断必须说出命中率与缺失列名 ──────────────────────────────────────
  {
    const detail = describeMlAbstain(new MlPredictionAbstainedError({
      abstain_reasons: ['FEATURES_MISSING'],
      supplement_evidence: ['近 24h 化验值'],
      input_coverage: { covered: 27, total: 47, filled_cols: ['feed_density', 'x__std'] },
    }));
    assert(/27/.test(detail) && /47/.test(detail),
      '必须说出命中训练特征的比例，否则看的人不知道缺得多不多');
    assert(/feed_density/.test(detail),
      '必须点名缺失的列——这是错误对象里本来就有的信息，丢掉它等于让人去猜');
    assert(/近 24h 化验值/.test(detail),
      '侧车给的 supplement_evidence 必须带出来');
    ok('诊断说出命中率、缺失列名与待补证据');
  }

  // ── ③ 全是 __std 时必须给出可操作动作 ───────────────────────────────────
  {
    const stdOnly = describeMlAbstain(new MlPredictionAbstainedError({
      abstain_reasons: ['FEATURES_MISSING'],
      input_coverage: { covered: 27, total: 47, filled_cols: ['a__std', 'b__std', 'c__std'] },
    }));
    assert(/重新创建分析任务|重建/.test(stdOnly),
      '缺失列全是窗口标准差时，说明任务建于 v97 之前；那次迁移不回填存量，'
      + '重试永远不会变好，必须直说唯一出路是用同一批次重建任务');

    const mixed = describeMlAbstain(new MlPredictionAbstainedError({
      abstain_reasons: ['FEATURES_MISSING'],
      input_coverage: { covered: 27, total: 47, filled_cols: ['a__std', 'feed_density'] },
    }));
    assert(!/重新创建分析任务/.test(mixed),
      '只要有一列不是 __std，就不能断定是旧口径任务——不得给出误导性的"重建"结论');
    ok('全 __std 给出重建任务的出路，混合情况不妄下结论');
  }

  // ── ④ 渲染层：ML 段原因码必须登记，兜底话术不得假设失败在外发段 ─────────
  {
    const appSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
    const start = appSrc.indexOf('_BLOCK_REASON_GUIDE = [');
    assert(start > 0, '找不到 _BLOCK_REASON_GUIDE');
    const end = appSrc.indexOf('function _blockReasonGuidance', start);
    const tableSrc = appSrc.slice(start, end);
    for (const code of ['ML_UQ_ABSTAIN', 'ML_PREDICT_UNAVAILABLE', 'ML_PREDICT_TIMEOUT', 'ML_FEATURE_SCHEMA_DRIFT']) {
      assert(tableSrc.includes(code),
        `原因码指引里缺 ${code}：没登记的原因码会落回兜底话术，而那套说的是大模型配置`);
    }
    ok('ML 段原因码已登记进指引表');

    const fnEnd = appSrc.indexOf('\n}', end);
    const fnSrc = appSrc.slice(end, fnEnd);
    const fallback = fnSrc.slice(fnSrc.indexOf('排查思路'));
    assert(!/①[^'"]*确认「模型配置中心」/.test(fallback),
      '兜底话术的第一条不得直接指向大模型配置——它同样会落在 ML 段的失败上');
    assert(/哪一段|ML/.test(fallback),
      '兜底话术必须先让人分清失败发生在哪一段（本机 ML / 外发大模型）');
    ok('兜底话术先分段，不再默认指向外发配置');
  }

  console.log(`\nV6.7 J52 通过 ${passed}/${passed}`);
})();
