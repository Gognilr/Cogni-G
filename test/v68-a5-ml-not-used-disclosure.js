'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const disclosure = require(path.join(ROOT, 'src/renderer/pages/three-tier-disclosure.js'));
const decisionCenter = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-decision-center.js'), 'utf8');
const taskCenter = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-task-center.js'), 'utf8');
const feedbackCenter = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-feedback-center.js'), 'utf8');
const threeTierRenderer = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/three-tier-disclosure.js'), 'utf8');

let checks = 0;
function check(condition, message) {
  checks += 1;
  assert.ok(condition, message);
  console.log(`PASS ${message}`);
}

const olderUsed = {
  id: 20,
  action_code: 'MODEL_CALL_SUCCEEDED',
  created_at: '2026-09-23T09:00:00.000Z',
  detail_json: JSON.stringify({ decision_evidence: { ml_status: 'passed' } }),
};
const latestOfflineNotUsed = {
  id: 22,
  action_code: 'OFFLINE_IMPORT_VERIFIED',
  created_at: '2026-09-23T09:02:00.000Z',
  detail_json: JSON.stringify({
    decision_evidence: {
      state: 'complete', source_mode: 'offline_import', ml_status: 'not_used',
      first_rule_status: 'not_applicable', rule_status: 'passed', decision_allowed: true,
      reason_codes: ['ML_NO_QUALIFIED_MODEL'],
    },
  }),
};
const unrelatedNewer = {
  id: 23,
  action_code: 'TASK_UPDATED',
  created_at: '2026-09-23T09:03:00.000Z',
  detail_json: JSON.stringify({ decision_evidence: { ml_status: 'passed' } }),
};

const latest = disclosure.latestDecisionEvidenceFromAuditLogs([olderUsed, latestOfflineNotUsed, unrelatedNewer]);
check(latest && latest.action_code === 'OFFLINE_IMPORT_VERIFIED', '只从最新已完成外发/离线接收事件选证据，不被无关新日志盖掉');
check(latest && latest.decision_evidence.ml_status === 'not_used', '离线事件里的嵌套 decision_evidence 可被读取');
check(disclosure.latestDecisionEvidenceFromAuditLogs([{ ...latestOfflineNotUsed, detail_json: '{bad json' }]) === null,
  '损坏审计 JSON 不被推断成 ML 未使用');
check(disclosure.latestDecisionEvidenceFromAuditLogs([{ ...latestOfflineNotUsed, action_code: 'TASK_UPDATED' }]) === null,
  '普通任务审计事件不冒充分析决策收据');
check(disclosure.latestDecisionEvidenceFromAuditLogs([{ ...latestOfflineNotUsed, detail_json: JSON.stringify({}) }]) === null,
  '旧事件缺少决策证据时不从“没有预测记录”反推 ML 未使用');

for (const [page, source] of [
  ['决策中心', decisionCenter],
  ['任务中心', taskCenter],
  ['复盘报告', taskCenter],
]) {
  check(source.includes('renderMlNotUsedDisclosure'), `${page} 接入共享 ML 未使用三层披露组件`);
}
check(feedbackCenter.includes("'fb.openReviewModal'") || taskCenter.includes('window.openReviewModal'),
  '反馈中心复盘入口落到共用复盘报告披露路径');
check(/latestDecisionEvidenceFromAuditLogs/.test(threeTierRenderer) && /technicalEvidence:\s*\{/.test(threeTierRenderer),
  '共享组件把原因码放入技术全文数据模型');

const registeredActions = {};
let openedTechnicalModel = null;
const reasonLabels = {
  ML_NO_QUALIFIED_MODEL: '本工艺尚无完成资格核验的模型',
  ML_DEVELOPMENT_UNQUALIFIED_MODEL: '研发模型未通过本厂生产资格核验',
  ML_DEVELOPMENT_MODEL_NOT_LOADED: '研发模式没有已加载的 ML 模型',
};
const browserWindow = {
  HumanLabels: {
    reason(code) { return reasonLabels[code] ? { known: true, label: reasonLabels[code], code } : { known: false, label: code, code }; },
    reasonText(code) { return reasonLabels[code] ? `${reasonLabels[code]}（${code}）` : code; },
  },
  t(key, params) {
    return String(key).replace(/\{([^}]+)\}/g, (_match, name) => String(params && params[name] != null ? params[name] : `{${name}}`));
  },
  escapeHtml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); },
  icon() { return ''; },
  gwRegisterActions(actions) { Object.assign(registeredActions, actions); },
  EvidenceDrawer: { openConclusion(model) { openedTechnicalModel = model; } },
};
const rendererSandbox = {
  window: browserWindow,
  gwAction(name, ...args) { return `data-test-action="${name} ${args.join(' ')}"`; },
};
vm.createContext(rendererSandbox);
vm.runInContext(threeTierRenderer, rendererSandbox);
const renderedDisclosure = browserWindow.ThreeTierDisclosure.renderMlNotUsedDisclosure([latestOfflineNotUsed]);
check(renderedDisclosure.includes('本次无本厂历史数据支撑'), 'L1 统一写「本次无本厂历史数据支撑」（R17）');
check(!/本次无本厂历史数据支撑（原因/.test(renderedDisclosure) && !renderedDisclosure.includes('本次未使用历史模型参考'),
  'L1 不再把原因拼在结论句里，也不再使用旧口径「未使用历史模型参考」');
check(/title="[^"]*本工艺尚无完成资格核验的模型[^"]*"/.test(renderedDisclosure),
  '原因人话放在 L2「模型资格」一格的说明里');
check(!renderedDisclosure.includes('ML_NO_QUALIFIED_MODEL'), 'L1/L2 不泄露诊断原因码');
check((renderedDisclosure.match(/class="gw-evidence-cell"/g) || []).length === 6,
  'L2 保持项目约定的六格证据卡');
const technicalAction = renderedDisclosure.match(/data-test-action="disclosure\.openTechnical ([^"]+)"/);
check(!!technicalAction && typeof registeredActions['disclosure.openTechnical'] === 'function', 'L3 技术全文触发点可达');
if (technicalAction) registeredActions['disclosure.openTechnical'](technicalAction[1]);
check(openedTechnicalModel && JSON.stringify(openedTechnicalModel.technicalEvidence.reasons.map((item) => item.code)) === JSON.stringify(['ML_NO_QUALIFIED_MODEL']),
  'L3 技术全文保留原始原因码');

const unknownCodeEvidence = {
  ...latestOfflineNotUsed,
  detail_json: JSON.stringify({ decision_evidence: {
    state: 'complete', source_mode: 'offline_import', ml_status: 'not_used',
    first_rule_status: 'not_applicable', rule_status: 'passed', decision_allowed: true,
    reason_codes: ['ML_FUTURE_CODE'],
  } }),
};
const unknownDisclosure = browserWindow.ThreeTierDisclosure.renderMlNotUsedDisclosure([unknownCodeEvidence]);
check(unknownDisclosure && !unknownDisclosure.includes('ML_FUTURE_CODE'), '未知原因码也不会漏到 L1/L2');

// Z1 ㉟：输入侧平台规则只命中软警告时照常分析，不得画成红色「未通过」
const softRuleEvidence = {
  ...latestOfflineNotUsed,
  detail_json: JSON.stringify({ decision_evidence: {
    state: 'complete', source_mode: 'online_cloud', ml_status: 'not_used',
    first_rule_status: 'not_applicable', rule_status: 'violated', decision_allowed: true,
    rule_violations: [{ field_code: 'x', violation_level: 'SOFT_WARNING', rule_description: '[平台·燃爆裕度] 示例' }],
    reason_codes: ['ML_NO_QUALIFIED_MODEL', 'GLOBAL_CONSTRAINT_VIOLATION'],
  } }),
};
const softDisclosure = browserWindow.ThreeTierDisclosure.renderMlNotUsedDisclosure([softRuleEvidence]);
check(softDisclosure.includes('输入提示 1 项') && !softDisclosure.includes('未通过'), '软警告命中应显示「输入提示」而非「未通过」');
check(softDisclosure.includes('见各条建议') && !/>未知</.test(softDisclosure), '数据等级/风险指向各条建议，不再写「未知」');

const developmentDemoEvidence = {
  id: 24,
  action_code: 'MODEL_CALL_SUCCEEDED',
  created_at: '2026-09-24T09:04:00.000Z',
  detail_json: JSON.stringify({ decision_evidence: {
    state: 'complete', source_mode: 'direct', ml_status: 'passed',
    first_rule_status: 'passed', rule_status: 'passed', decision_allowed: true,
    reason_codes: ['ML_DEVELOPMENT_UNQUALIFIED_MODEL'],
  } }),
};
const developmentDemoDisclosure = browserWindow.ThreeTierDisclosure.renderMlNotUsedDisclosure([developmentDemoEvidence]);
check(developmentDemoDisclosure.includes('研发/演示模型参考，未经本厂回测'), '研发演示模型的 L1/L2 明示未经本厂回测');
check(!/已验证|已上岗|佐证/.test(developmentDemoDisclosure), '研发演示模型披露不暗示验证、上岗或本地佐证');
const demoTechnicalAction = developmentDemoDisclosure.match(/data-test-action="disclosure\.openTechnical ([^"]+)"/);
check(!!demoTechnicalAction, '研发演示模型披露保留可达的 L3 技术全文');
if (demoTechnicalAction) registeredActions['disclosure.openTechnical'](demoTechnicalAction[1]);
check(openedTechnicalModel && openedTechnicalModel.technicalEvidence.reasons.some(item => item.code === 'ML_DEVELOPMENT_UNQUALIFIED_MODEL'),
  'L3 技术全文保留研发演示模型原因码');

console.log(`V6.8 A5 disclosure contract: ${checks}/${checks} passed`);
