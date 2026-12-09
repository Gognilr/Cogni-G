'use strict';
/**
 * TC64-PROMPT-DESENS —— V6.4 P3：知识段脱敏收口 + 专家经验位置维度过滤
 *
 * 守的是 P2 完成记录里如实登记的两条未闭合边界，判据都刻意避开"看起来对"的弱断言：
 *
 *   ①E 不只验 `C-101` 一个位号，而是把库里**全部**启用位号与设备真实名逐个取反例。
 *      只钉一个位号的门，换一台设备就漏。
 *   ②E 必须反过来验本地路径**仍带真实位号**。只验云端为空，会让"两侧都清洗"的实现
 *      也过——那是功能退化（本地保留真实名才能激活本机化工知识库）。
 *   ③E 幂等。消息层 scrubMessagesForOutbound 会对同一段文本再执行一次；若别名编号
 *      不稳定，同一台设备会在一次外发里出现两个代号，模型会当成两台设备。
 *   ⑥  反向护栏：`field_code` 不得被清洗——restore() 靠它回填，清洗掉等于断掉还原链路。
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

/** 任务落在 C-101 单元；与 K-201/煅烧窑相关的经验对它就是无关经验。 */
function makeTask() {
  return {
    task: {
      id: 900004, task_code: 'AT-TC64-P3', task_name: '脱敏出口探针', task_type: 'target_achievement',
      target_summary: '把成品纯度提到 99%', constraint_summary: '不得超过塔顶温度上限',
      confidentiality_level: 'normal', outbound_permission: 1, process_code: 'fcc', expert_note: '',
    },
    raw_materials: [], raw_material_metrics: [],
    process_metric_values: [{
      field_name: '塔顶温度', field_code: 'c101_top_temp', setpoint_value: 120, actual_value: 118.5,
      average_value: 119, max_value: 122, min_value: 117, unit: '℃', is_external_send: 1,
    }],
    stage_result_values: [], product_result_values: [],
    device_areas: [], process_stages: [],
    process_units: [{ unit_code: 'C-101', unit_name: '焦化分馏塔' }],
  };
}

/** 三条经验只在"位置维度"上有区别，任务类型一律命中——把变量压到一个。 */
const EXP_FIXTURES = [
  // 命中任务单元 → 必须保留
  ['TC64P3-HIT', '命中单元的经验', 'target_achievement', null, null, 'C-101', 'ALL', null, 'TC64P3_HIT_ACTION'],
  // 声明了位置维度但一个都不命中 → 必须整条剔除
  ['TC64P3-MISS', '挂在别的装置的经验', 'target_achievement', 'CALC-KILN', null, 'K-201', 'ALL', null, 'TC64P3_MISS_ACTION'],
  // 三个位置维度全 NULL 的通用经验 → 安全网，不得误伤
  ['TC64P3-GENERIC', '不限装置的通用经验', 'target_achievement', null, null, null, 'ALL', null, 'TC64P3_GENERIC_ACTION'],
];

async function main() {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(':memory:');
  require(path.join(root, 'dist', 'services', 'seed-data')).initializeSeedData();
  const db = database.getDatabase();
  const { task } = makeTask();
  db.prepare(`INSERT INTO analysis_tasks (id, task_code, task_name, task_type, task_source, process_code, creator_name, target_summary)
    VALUES (?,?,?,?,'manual',?,'P3 fixture',?)`).run(task.id, task.task_code, task.task_name, task.task_type, task.process_code, task.target_summary);
  db.prepare(`INSERT OR REPLACE INTO industrial_limits (param_code,param_name,min_value,max_value,unit,enabled)
              VALUES ('c101_top_temp','塔顶温度',100,200,'℃',1)`).run();

  const insExp = db.prepare(`INSERT OR REPLACE INTO expert_experiences
    (experience_code, experience_title, experience_type, applicable_goal_type,
     applicable_area_code, applicable_stage_code, applicable_unit_code,
     recommended_action, experience_body, owner_expert_name, enabled, applicability_scope, applicable_process_code)
    VALUES (?,?,'operation',?,?,?,?,?,'夹具经验正文','夹具专家',1,?,?)`);
  for (const [code, title, goal, area, stage, unit, scope, processCode, action] of EXP_FIXTURES) {
    insExp.run(code, title, goal, area, stage, unit, action, scope, processCode);
  }

  const nodes = db.prepare(
    "SELECT node_code, display_name FROM cp_graph_nodes WHERE is_active = 1 AND node_code IS NOT NULL AND length(node_code) >= 3"
  ).all();
  assert.ok(nodes.length > 0, '图谱里一个启用位号都没有，①E 会退化成恒真断言');

  const { promptRenderingService } = require(path.join(root, 'dist', 'services', 'prompt-rendering-service'));
  const { promptTemplateRepository } = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository'));
  const { scrubOutboundText } = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-scrub'));

  const version = promptTemplateRepository.getPromptTemplateVersionDetail('target_achievement', 'v1');
  assert.ok(version, '取不到 target_achievement v1');

  const cloudCtx = { transform: (_fc, raw) => raw };
  const cloud = promptRenderingService.renderTemplate(version, makeTask(), undefined, { layer1_static: [] }, cloudCtx);
  const local = promptRenderingService.renderTemplate(version, makeTask());

  check('T4_EXPERIENCE_AUTHOR_ABSENT_FROM_OUTBOUND_BODY', () => {
    assert.ok(cloud.user_text.includes('TC64P3_HIT_ACTION'), '经验必须实际进入外发渲染，避免空夹具假绿');
    const body = JSON.stringify({ messages: [{ role: 'system', content: cloud.system_text }, { role: 'user', content: cloud.user_text }] });
    assert.ok(!body.includes('夹具专家'), '外发正文不得含经验作者姓名');
    assert.equal(db.prepare("SELECT owner_expert_name FROM expert_experiences WHERE experience_code='TC64P3-HIT'").get().owner_expert_name, '夹具专家', '本地作者信息保留');
  });
  const previewService = require('../dist/main/outbound-preview-approval');
  const messages = require('../dist/services/outbound/outbound-request-builder').assembleOutboundMessages({
    taskId: makeTask().task.id, task: makeTask().task, taskDetail: makeTask(), isLocalProvider: false,
    renderedPrompt: cloud, contextJson: '{}', analysisHints: '', mlBlock: '', resampleBlock: '', localEvidenceBlock: '', systemPrefix: '', c5ResponseInstruction: '',
  }).apiMessages;
  const outboundBody = JSON.stringify({model: 'synthetic', messages});
  let displayed;
  previewService.setOutboundPreviewWindowProvider(() => ({
    isDestroyed:()=>false, isMinimized:()=>false, show(){}, focus(){},
    webContents: { isDestroyed:()=>false, send(_channel, request) { displayed=request; previewService.resolveOutboundPreviewApproval(request.preview_id, request.task_id, request.request_sha256); } },
  }));
  const approval = await previewService.requestOutboundPreviewApproval({ task_id:900004, call_stage:'final_solution', request_id:'T4', policy_version:'T4',
    content_sha256:previewService.outboundBodySha256(outboundBody), request_sha256:'synthetic-hash', destination_url:'https://example.com', header_summary:[], local_context_json:'{}',
    outbound_body:outboundBody, identity_mappings:[], field_mappings:[], new_identity_mapping_indexes:[], new_field_mapping_indexes:[], binding_reason:'initial', previously_confirmed:false, can_send:true, coverage_issues:[] });
  check('T4_C2_PREVIEW_BODY_AUTHOR_ABSENT', () => {
    assert.equal(approval,'synthetic-hash');
    assert.ok(displayed.outbound_body.includes('TC64P3_HIT_ACTION'));
    assert.ok(!displayed.outbound_body.includes('夹具专家'), 'C2 完整预览正文不得含经验作者姓名');
  });

  // ── ①E 云端渲染产物不得残留任何真实标识 ────────────────────────────────
  check('①E 云端 user_text 不含任何启用位号（按库里全部位号取反例，不是只钉 C-101）', () => {
    const leaked = nodes.map(n => n.node_code).filter(c => cloud.user_text.includes(c));
    assert.deepStrictEqual(leaked, [],
      `渲染产物仍带真实位号：${leaked.join('、')}——脱敏只在消息层做，产物本身未清洗，`
      + `而 external_call_audits.rendered_prompt 与 distillation_corpus.desensitized_prompt 存的正是产物`);
  });

  check('①E 云端 user_text 不含任何设备真实名称', () => {
    const names = nodes.map(n => (n.display_name || '').trim()).filter(n => n.length >= 2);
    assert.ok(names.length > 0, '图谱节点全无 display_name，本条会退化成恒真断言');
    const leaked = names.filter(n => cloud.user_text.includes(n));
    assert.deepStrictEqual(leaked, [], `渲染产物仍带设备真实名称：${leaked.join('、')}`);
  });

  // 种子模板的 role_prompt 本来就不带位号，直接断言 system_text 无位号是**恒真的**
  // （回退修复后此条照样通过，已实测）。必须先往角色段塞一个位号把这条路径逼出来。
  const taggedVersion = Object.assign({}, version, {
    role_prompt: `${version.role_prompt}\n本任务涉及设备：焦化分馏塔（C-101）。`,
  });
  check('①E system_text 同样清洗（角色段自带位号时也必须被替换）', () => {
    const tagged = promptRenderingService.renderTemplate(
      taggedVersion, makeTask(), undefined, { layer1_static: [] }, cloudCtx);
    assert.ok(tagged.system_text.includes('本任务涉及设备'), '夹具没进入 system_text，本条会退化成恒真断言');
    const leaked = nodes.map(n => n.node_code).filter(c => tagged.system_text.includes(c));
    assert.deepStrictEqual(leaked, [],
      `system_text 残留位号：${leaked.join('、')}——只清洗 user_text 会让角色段/行业领域块成为漏点`);
    assert.ok(!tagged.system_text.includes('焦化分馏塔'), 'system_text 残留设备真实名称');
  });

  // ── ②E 本地路径必须保留真实名（清洗两侧都做 = 功能退化） ────────────────
  check('②E 本地路径仍保留真实位号与设备名（不得连本地一起清洗）', () => {
    assert.ok(local.user_text.includes('C-101'),
      '本地路径的位号也被清洗了：本地数据不出本机，保留真实名才能激活本机化工知识库');
    assert.ok(!local.user_text.includes('UNIT_'),
      '本地 user_text 出现了 UNIT_ 代号，说明本地路径误走了云端清洗分支');
  });

  // ── ③E 幂等（消息层会再执行一次） ──────────────────────────────────────
  check('③E 对已清洗文本再执行一次 scrubOutboundText 结果不变', () => {
    const again = scrubOutboundText(900004, cloud.user_text);
    assert.strictEqual(again, cloud.user_text,
      '二次清洗改变了文本：别名编号不稳定会让同一台设备在一次外发里出现两个代号，模型会当成两台设备');
  });

  // ── ④F 专家经验位置维度必须过滤，不是只加分 ────────────────────────────
  check('④F 声明了位置维度但不命中任务的经验必须整条消失', () => {
    assert.ok(!cloud.user_text.includes('TC64P3_MISS_ACTION'),
      '挂在 CALC-KILN/K-201 的经验仍下发给只涉及 C-101 的任务——位置维度只加分不过滤，与规则侧修复前同型');
    assert.ok(!cloud.user_text.includes('挂在别的装置的经验'), '无关经验的标题仍在');
  });

  check('④F 命中任务单元的经验必须保留（过滤不得把有用的也删掉）', () => {
    assert.ok(cloud.user_text.includes('TC64P3_HIT_ACTION'),
      '命中 C-101 单元的经验被误删');
  });

  check('⑤F 三个位置维度全 NULL 的通用经验不得被误伤', () => {
    assert.ok(cloud.user_text.includes('TC64P3_GENERIC_ACTION'),
      '不限装置的通用经验被过滤掉了——它是与规则侧 `*` 同构的安全网，无位置声明不等于不相关');
  });

  // ── ⑥ 反向护栏 ────────────────────────────────────────────────────────
  check('⑥ field_code 不得被清洗（restore() 回填依赖它）', () => {
    assert.ok(cloud.user_text.includes('c101_top_temp'),
      'field_code 被清洗掉了：restore() 靠 field_code 关联 task_field_mappings 回填真实值，断掉即无法还原');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-PROMPT-DESENS：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });

/* 覆盖边界（如实登记）：
 * - scrubOutboundText 是按 DB 清单做字符串替换，只覆盖已登记的位号 / C 类字段名 / 物料名。
 *   本门证明的是「渲染产物已按该清单清洗」这一出口不变量，**不证明出境文本已无任何
 *   敏感信息**——未登记的厂区专有名词不在其内，出境金丝雀仍是独立兜底防线。
 * - ④F 用合成标记串（TC64P3_*）取反例，只验过滤逻辑，不验经验内容质量。
 */
