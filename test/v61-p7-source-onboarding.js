/* V6.1 P7：管理员数据源接入配置台静态契约。
 * 覆盖 TC61-ONBOARD-001～008 中可由渲染源码证明的部分：管理员边界、来源档案
 * draft/approve/disable 状态机入口、受控单位换算/字段绑定、发布前影响预览、
 * 显式选择回执才可回灌，以及版本不可变语义。运行：
 *   node test/v61-p7-source-onboarding.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const sourcePath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'source-onboarding-studio.js');
const src = fs.readFileSync(sourcePath, 'utf8');
const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
const code = src.split('\n').filter(line => line.trim().indexOf('//') !== 0).join('\n');

// 001: R59 separates an operator's scoped proposal projection from administrator-only configuration.
const ordinary=code.slice(code.indexOf('if (!_isAdminRole())'),code.indexOf('await _ensureProcesses();'));
assert(ordinary.includes('mappingChange.sources({})') && !ordinary.includes('sourceProfile.list('));
assert(code.includes('if (!_isAdminRole()) { _container.innerHTML=_publishSectionHtml(); return; }'));
// 002/003：来源档案必须走真实 draft/publish/disable IPC，并带 token、幂等键和 revision。
for (const action of ['saveDraft', 'publish', 'disable']) {
  assert(new RegExp(`window\\.api\\.sourceProfile\\.${action}\\(`).test(code),
    `必须调用 sourceProfile.${action}，不能用前端状态伪造档案状态`);
}
assert(/requestCapabilityToken\('historian\.import'/.test(code), '来源档案写操作必须取得 historian.import token');
assert(/idempotency_key/.test(code) && /expected_revision/.test(code),
  '档案写操作必须携带幂等键和并发 revision');
assert(/status === 'draft'/.test(code) && /status === 'approved'/.test(code) && /status === 'disabled'/.test(code),
  '档案列表必须覆盖 draft/approved/disabled 三种真实状态');

// 004：单位换算与字段绑定只能提交服务端支持的受控 DTO；不得前端创建字典或自动绑图。
for (const field of ['scale_factor', 'offset_value', 'source_unit', 'target_unit', 'field_code']) {
  assert(code.includes(field), `映射 DTO 必须包含 ${field}`);
}
assert(/window\.api\.dict\.listFields\(/.test(code), '目标字段必须从既有字段字典读取');
assert(!/dict\.upsertField|graph\.bindMetric|graph\.createNode/.test(code),
  'P7 不得伪造字段创建或图谱绑定闭环');

// 005：旧候选仅作为待归属资料；正式生效只能进入带来源档案作用域的新 revision。
assert(/listLegacyExactMappings\(/.test(code), '必须读取旧映射待归属列表');
assert(/PENDING_ASSIGNMENT/.test(code) && /在映射规则发布中引用/.test(code),
  '旧候选必须经人工复核后带入正式发布流程');
// 006: governance is now owned by the shared native review and main process, not by a page-local publish token.
const review=fs.readFileSync(path.join(path.dirname(sourcePath),'mapping-change-review.js'),'utf8');
assert(code.includes("entry:'STUDIO'") && code.includes('profile_version:_pubProfile.version'));
assert(code.includes('expected_mapping_revision:_pubProfile.current_mapping_revision'));
assert(code.includes('GwMappingChangeReview.open') && !code.includes('fieldMapping.publishRevision('));
assert(review.includes('mappingChange.preview(') && review.includes('mappingChange.propose(') && review.includes('mappingChange.decide('));
// Runtime stale/denied/cancelled paths are exercised in the real browser renderer, not inferred from this static check.
// 007：旧手动直写回灌已退役；发布映射的持久作业接管补齐，追溯入口只读。
assert(/mappingRevision\.listReceiptsByScope\(/.test(code), '仍须可追溯冻结回执');
assert(!/mappingRevision\.backfillSelectedReceipts\(/.test(code + preload), '不得留下投影直写回灌出口');
assert(review.includes('p.rebind_job_id') && review.includes('尚不表示重算完成'), '不得将已排队当成重算完成');
assert(/无需另行回灌/.test(code), '界面必须告知补齐已由作业接管');
assert(!/gwAction\('src\.confirmBackfill'/.test(code), '不得留下已退役的执行按钮');

// 008：版本不可变；回退必须读取旧快照，再走影响预览与审批发布新的 revision。
assert(/基于已发布版本创建新版本/.test(code), '来源档案修订必须基于已发布版本创建新版本');
assert(/mappingRevision\.listHistory\(/.test(code) && /mappingRevision\.getSnapshot\(/.test(code),
  '必须通过管理员只读 IPC 读取映射版本历史与旧快照');
assert(/以此快照创建回退版本/.test(code) && /_pubRows = mappings\.map/.test(code),
  '选中旧快照后必须带入编辑区形成新的待发布规则');
assert(!code.includes('fieldMapping.publishRevision(') && code.includes('恢复映射版本'), '恢复快照也必须通过共享提议链');
assert(/listHistory: \(input: unknown\)/.test(preload) && /getSnapshot: \(input: unknown\)/.test(preload),
  'preload 必须暴露映射版本历史与快照的只读出口');

// 集成可达性：脚本必须在 page-data-gateway 前加载，入口只出现在 admin 高级区。
const scripts = [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map(m => m[1]);
const gatewayIndex = scripts.indexOf('pages/page-data-gateway.js');
const onboardingIndex = scripts.indexOf('pages/data-gateway/source-onboarding-studio.js');
const reviewIndex = scripts.indexOf('pages/data-gateway/mapping-change-review.js');
assert(reviewIndex >= 0 && reviewIndex < onboardingIndex && onboardingIndex < gatewayIndex,
  '必须依次加载共享映射复核、配置台、数据接入页，不按标签间字符数猜测');
assert(/isAdmin && _dgAdvancedMode \?[\s\S]{0,180}_dgTabBtn\('onboarding'/.test(shell),
  '配置台入口只能出现在 admin 展开的高级数据工具中');
assert(/window\.GwSourceOnboarding\.render/.test(shell),
  '数据接入页面必须真实挂载 GwSourceOnboarding');

// 通用渲染约束。
assert(!/onclick\s*=/i.test(src), '禁止内联 onclick，交互必须走 action registry');
assert(/gwRegisterActions\s*\(/.test(code), '必须注册 action handler');
assert(/window\.GwSourceOnboarding\s*=/.test(code) && /render\s*:\s*render/.test(code),
  '必须导出 GwSourceOnboarding.render');

console.log('V6.1 P7 source onboarding checks passed');
