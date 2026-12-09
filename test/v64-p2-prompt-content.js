'use strict';
/**
 * TC64-PROMPT-CONTENT —— V6.4 P2：出境提示词内容治理
 *
 * P1 守的是"块有没有接上"，本门守的是"接上的块里装的是什么"。四条判据都刻意避开弱断言：
 *
 *   ②A 不验"条数变少了"——把 `slice(30)` 调成 `slice(9)` 同样能让条数变少，
 *      留下的却仍是无关规则。改为**按具体位号取反例**（K-201/DC-102 等必须消失）
 *      并要求保留条数恰等于「命中条 + 通配全局条」。
 *   ①B 两侧各断言一次。只验云端为 true，会让"恒 true"的实现也过。
 *   ⑤  过滤最容易误伤的是通配全局安全网（与具体参数无关的平台守则），
 *      单列一条钉住它——删掉它们等于卸安全网，而这类回归在人工评审里极难看出来。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

/** 只含一个工艺字段的任务：与它无关的规则一旦出现在知识段，就是没做过滤。 */
function makeSingleFieldTask() {
  return {
    task: {
      id: 900002, task_code: 'AT-TC64-P2', task_name: '内容治理探针', task_type: 'target_achievement',
      target_summary: '把成品纯度提到 99%', constraint_summary: '不得超过塔顶温度上限',
      confidentiality_level: 'normal', outbound_permission: 1, process_code: null, expert_note: '',
    },
    raw_materials: [], raw_material_metrics: [],
    process_metric_values: [{
      field_name: '塔顶温度', field_code: 'c101_top_temp', setpoint_value: 120, actual_value: 118.5,
      average_value: 119, max_value: 122, min_value: 117, unit: '℃', is_external_send: 1,
    }],
    stage_result_values: [], product_result_values: [],
    device_areas: [], process_stages: [], process_units: [],
  };
}

function knowledgeSection(userText) {
  const s = userText.indexOf('知识约束与专家经验：');
  const e = userText.indexOf('安全与保密上下文：');
  assert.ok(s >= 0 && e > s, '定位不到知识约束段，夹具或模板结构变了');
  return userText.slice(s, e);
}

async function main() {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(':memory:');
  const { initializeSeedData } = require(path.join(root, 'dist', 'services', 'seed-data'));
  initializeSeedData();
  const db = database.getDatabase();
  db.prepare(`INSERT OR REPLACE INTO industrial_limits (param_code,param_name,min_value,max_value,unit,enabled)
              VALUES ('c101_top_temp','塔顶温度',100,200,'℃',1)`).run();
  // few-shot 语料：不插这条的话本地路径根本产不出块，"标题只出现一次"就成了
  // 恒真的摆设断言（0 次也 ≤ 1）。夹具必须逼出真实块，下面还会断言它确实产出了。
  db.prepare(`INSERT OR REPLACE INTO distillation_corpus
              (corpus_uuid, task_type, desensitized_prompt, cloud_response_full, usable_for_fewshot, validated)
              VALUES ('tc64-p2-corpus','target_achievement','示例问题：塔顶温度偏低如何提纯度','示例答案：优先上调塔顶温度并观察回流比',1,1)`).run();

  const { promptRenderingService } = require(path.join(root, 'dist', 'services', 'prompt-rendering-service'));
  const { promptTemplateRepository } = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository'));

  const detail = makeSingleFieldTask();
  db.prepare(`INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_source, creator_name, target_summary)
    VALUES (?,?,?,?,'manual','P2 fixture',?)`).run(detail.task.id, detail.task.task_code, detail.task.task_name, detail.task.task_type, detail.task.target_summary);
  db.prepare("UPDATE distillation_corpus SET task_id=? WHERE corpus_uuid='tc64-p2-corpus'").run(detail.task.id);
  const version = promptTemplateRepository.getPromptTemplateVersionDetail('target_achievement', 'v1');
  assert.ok(version, '取不到 target_achievement v1');

  const cloudCtx = { transform: (_fc, raw) => raw };
  const cloud = promptRenderingService.renderTemplate(version, detail, undefined, { layer1_static: [] }, cloudCtx);
  const local = promptRenderingService.renderTemplate(version, detail);

  // ── ①B 脱敏标志必须如实 ────────────────────────────────────────────────
  check('①B 传入脱敏包时 desensitized=true', () => {
    const m = /"desensitized":\s*(\w+)/.exec(cloud.user_text);
    assert.ok(m, '渲染结果里找不到 desensitized 字段');
    assert.strictEqual(m[1], 'true',
      '向模型汇报了错误的安全上下文：数据已脱敏却告诉它没脱敏，模型会把脱敏值当真实量级');
  });

  check('①B 未传脱敏包时 desensitized=false（不接受恒 true）', () => {
    const m = /"desensitized":\s*(\w+)/.exec(local.user_text);
    assert.ok(m, '渲染结果里找不到 desensitized 字段');
    assert.strictEqual(m[1], 'false', '本地路径未脱敏却报 true，等于把标志写死');
  });

  check('①B 调用方必须真的把脱敏包传进渲染（渲染层没问题，出错的是调用方）', () => {
    // 上面两条只证明"传了就对"。真正的 bug 在 external-model-call-service：
    // 脱敏包在其上方十几行已算出，调用 renderTemplate 时第 4 参数却传 undefined。
    // 只验渲染层会让这条 bug 原样存活——它正是这么活下来的。
    const fs = require('fs');
    // 2026-09-19：renderTemplate 的调用点随外发内容构建一起搬进了共用的
    // outbound-request-builder（直连与离线导出共用一份实现）。这道门守的是
    // 「调用方真的把脱敏包传进去了」这个能力，不是「它长在哪个文件」——
    // 所以在两处都找，哪处有调用就验哪处；两处都没有才算真的丢了。
    const candidates = ['src/services/outbound/outbound-request-builder.ts', 'src/services/external-model-call-service.ts'];
    let src = null;
    for (const rel of candidates) {
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('promptRenderingService.renderTemplate(')) { src = text; break; }
    }
    assert.ok(src, '两处候选文件里都找不到 renderTemplate 调用点：' + candidates.join(' / '));
    const call = /promptRenderingService\.renderTemplate\(([\s\S]{0,400}?)\);/.exec(src);
    assert.ok(call, '找不到 renderTemplate 调用点');
    const args = call[1].split(',').map(s => s.trim());
    assert.ok(args.length >= 4, `renderTemplate 实参不足 4 个：${call[1]}`);
    assert.notStrictEqual(args[3], 'undefined',
      '调用方仍把 desensitizedContext 传成 undefined —— 云端会向模型汇报"未脱敏"');
    assert.ok(/isLocalProvider\s*\?\s*undefined/.test(args[3]) || /desensitiz/i.test(args[3]),
      `第 4 实参既不是脱敏包也不是按 provider 分流：${args[3]}`);
  });

  // ── ②A 知识段必须按相关性过滤 ──────────────────────────────────────────
  // 与单字段任务无关的具体位号/字段：出现任何一个都说明没过滤。
  const IRRELEVANT_TOKENS = [
    'calcination_temp', 'K-201', 'DC-102', 'DC-103', 'dc102_top_pressure', 'dc103_top_pressure',
    'h101_outlet_temp', 'h102_outlet_temp', 'v101_discharge_press', 'COKE-HEAT', 'CALC-KILN',
    'rm_fcc_slurry_ash', 'prod_green_coke_volatile',
  ];

  check('②A 与本任务无关的规则必须整条剔除（按具体位号取反例）', () => {
    const seg = knowledgeSection(cloud.user_text);
    const leaked = IRRELEVANT_TOKENS.filter(t => seg.includes(t));
    assert.deepStrictEqual(leaked, [],
      `单字段任务的知识段仍带无关规则：${leaked.join('、')}——评分只排序不过滤等于没过滤`);
  });

  check('②A 保留条数恰为「命中本任务字段 + 通配全局」，不是简单截断', () => {
    const seg = knowledgeSection(cloud.user_text);
    const scopes = [...seg.matchAll(/\[(?:high|medium|low)\|[a-z_]+\]\s*([^:]+):/g)].map(m => m[1].trim());
    assert.ok(scopes.length > 0, '知识段一条规则都不剩，过滤过头了');
    const bad = scopes.filter(s => s !== '*' && s !== 'c101_top_temp');
    assert.deepStrictEqual(bad, [],
      `保留了既非命中项也非通配项的规则：${bad.join('、')}`);
  });

  check('⑤ 通配全局安全网不得被过滤误伤', () => {
    const seg = knowledgeSection(cloud.user_text);
    const wildcard = [...seg.matchAll(/\[(?:high|medium|low)\|[a-z_]+\]\s*\*\s*:/g)].length;
    assert.ok(wildcard >= 5,
      `通配全局安全网只剩 ${wildcard} 条——这些是与具体参数无关的平台级守则（物理合理性、质量守恒、单次调整幅度等），删掉等于卸安全网`);
  });

  check('②A 命中本任务字段的规则必须保留（过滤不得把有用的也删掉）', () => {
    const seg = knowledgeSection(cloud.user_text);
    assert.ok(seg.includes('c101_top_temp'), '命中本任务字段的规则被误删');
  });

  // ── ③C few-shot 空块不得留下空标题 ─────────────────────────────────────
  check('③C 云端不得出现 few-shot 标题字样（内容为空时整段消失）', () => {
    assert.ok(!/Few-Shot|历史优质分析示例/.test(cloud.user_text),
      '云端下发了一个空的 few-shot 标题，还注明"本地模型专用"，对云端模型是纯噪声');
  });

  check('③C 本地路径确实产出 few-shot 块，且标题只出现一次（防双标题）', () => {
    const hits = (local.user_text.match(/Few-Shot 参考示例/g) || []).length;
    assert.strictEqual(hits, 1,
      hits === 0
        ? '夹具没逼出 few-shot 块——本条会退化成恒真断言（0 次也满足"≤1"）'
        : `few-shot 标题出现 ${hits} 次：模板与 _format() 各写了一个`);
    assert.ok(local.user_text.includes('示例问题：塔顶温度偏低'),
      'few-shot 块里没有夹具语料，说明取到的不是真实检索结果');
  });

  // ── ④D 标题与说明不得重复 ──────────────────────────────────────────────
  check('④D 两个约束块的标题各只出现一次', () => {
    for (const [label, marker] of [['物理安全约束', '【系统安全约束指令'], ['候选槽位', '【候选值安全槽位']]) {
      const hits = (cloud.user_text.split(marker).length - 1);
      assert.strictEqual(hits, 1, `「${label}」块标题出现 ${hits} 次`);
    }
    assert.ok(!cloud.user_text.includes('物理安全约束（强制执行'),
      '模板段标题与动态块自带标题重复，两层说同一件事');
    assert.ok(!cloud.user_text.includes('候选调整值安全槽位（推荐值'),
      '模板段标题与动态块自带标题重复，两层说同一件事');
  });

  check('④D task_constraint_note 不再与 task.constraint_summary 重复下发', () => {
    assert.ok(!cloud.user_text.includes('task_constraint_note'),
      '同一句约束说明在 task 段与 knowledge 段各出现一次');
    assert.ok(cloud.user_text.includes('不得超过塔顶温度上限'),
      '去重不能把约束说明整个删掉——它必须仍在 task 段里');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-PROMPT-CONTENT：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });

/* 覆盖边界（如实登记）：
 * - 命中本任务字段的规则，其描述里仍带该装置位号（如"焦化分馏塔（C-101）"），
 *   继续由既有 scrubOutboundText 兜底。本门只证明**无关**规则不再外发，
 *   不证明知识段已做脱敏——后者是独立改动。
 * - 专家经验段的"位置维度只加分不过滤"同型问题本门未覆盖。
 */
