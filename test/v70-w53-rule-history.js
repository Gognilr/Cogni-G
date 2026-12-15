'use strict';
// Q113/114: run the detail screen and its real disclosure cells with synthetic receipts.
// No check, no disclosure of raw fields, no field attribution from merged task history.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const read = name => fs.readFileSync(require('node:path').join(__dirname, '../src/renderer/pages', name + '.js'), 'utf8');
const el = {}, noop = () => '', id = s => s;
const rec = { id: 531, task_id: 731, action_target_code: 'X', action_target_name: 'X',
  expert_decision_status: 'pending', suggested_range_min: 39, suggested_range_max: 40, physics_check_passed: 1 };
const task = { id: 731, task_type: 'current_optimization', task_status: 'awaiting_expert_decision' };
const snap = { id: 2, snapshot_id: 'B', task_id: 731, triggered_rules: null };
const risk = level => ({ ...snap, id: 1, snapshot_id: 'A',
  triggered_rules: JSON.stringify([{ rule_code: 'private-sentinel-Y', violation_level: level }]) });
const hard = risk('HARD_VIOLATION'), soft = risk('SOFT_WARNING');
let checks = 0, reads = 0, draws = 0, reply, current = rec;
const forbidden = async () => { checks++; throw Error('execute denied'); };
const x = {
  currentUserInfo: { id: 227, role: 'operator' }, currentPage: 'page-decision-center',
  ensureFieldMeta: async () => {}, getPageContentEl: () => el, gwRegisterActions: noop, gwAction: noop,
  t: id, escapeHtml: v => String(v ?? '').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  fieldLabel: id, fieldText: id, actionDirectionLabel: id, icon: noop, taskStatusTags: {}, taskStatusLabels: {},
  gwUnwrap: (v, d) => v ?? d, showToast: assert.fail, moduleEnabled: () => false, HumanLabels: { enumLabel: (_, k) => k },
  api: {
    recommendation: { listByTask: async () => [current] }, task: { getById: async () => task },
    ml: { getPrediction: async () => ({ prediction_json: '{"predictions":[{"field_code":"X","predicted_value":40}]}' }) },
    model: { listArbitration: async () => [] }, productionEvidence: { listByTask: async () => ({ ok: true, data: [] }) },
    audit: { listDecisionSnapshots: async tid => {
      reads++; assert.equal(tid, task.id); if (reply instanceof Error) throw reply; return reply;
    } },
    rulecheck: { checkMLOutput: forbidden, checkRestored: forbidden },
  },
};
x.window = x;
vm.createContext(x);
vm.runInContext(read('three-tier-disclosure'), x);
vm.runInContext(read('page-decision-center'), x);
x._initDecisionGraphOverlay = x._renderDecisionPipelinePanel = noop;
let overlay;
x._buildDecisionGraphOverlaySection = async (id, t, recs, a, b) => { overlay = [a, b]; return ''; };
async function open(rows, expected, card = expected, patch = {}) {
  reply = rows; current = { ...rec, ...patch }; el.innerHTML = ''; overlay = null;
  await x.viewDecisionDetail(task.id);
  assert.equal(checks, 0); assert.equal(reads, ++draws);
  assert.deepEqual(overlay, [null, null]);
  const text = el.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.ok(text.includes('规则 ' + card + ' 区间'), card);
  assert.ok(text.includes('规则检验结果 · ' + expected), expected);
  assert.doesNotMatch(el.innerHTML, /private-sentinel|规则检验结果.*：未执行/);
  return text;
}
(async () => {
  for (let i = 0; i < 3; i++) {
    assert.match(await open([snap, hard], '任务历史有硬违规'), /无法确认校核阶段和对应建议/);
  }
  await open([hard, snap], '任务历史有硬违规');
  await open([soft], '任务历史有软警告');
  await open([snap], '原校核结论不明');
  await open([], '未找到历史快照');
  await open(new Error('private-sentinel'), '历史快照读取失败');
  await open({ ok: false, data: [hard] }, '历史快照读取失败');
  for (const bad of [{ ok: false }, { task_id: 99 }, { id: hard.id }, { snapshot_id: hard.snapshot_id }, { snapshot_id: ' ' }])
    await open([hard, { ...snap, ...bad }], '历史快照标识冲突');
  for (const damaged of ['{', '[null]', '{}', '[{"rule_code":"X","violation_level":"PASS"}]'])
    await open([{ ...snap, triggered_rules: damaged }], '历史规则记录不完整');
  assert.match(await open([hard, { ...snap, triggered_rules: '{' }], '任务历史有硬违规'), /历史规则记录不完整/);
  await open([hard], '任务历史有硬违规', '任务历史有硬违规', { self_check_flag: 1 });
  await open([snap], '原校核结论不明', '图谱拦截', { physics_check_passed: 0 });
  await open([snap], '原校核结论不明', '自检警告', { self_check_flag: 1 });
  console.log('PASS Q113/114 read-only projection:', draws, 'opens;', checks, 'rule requests');
})().catch(e => { console.error(e); process.exitCode = 1; });
