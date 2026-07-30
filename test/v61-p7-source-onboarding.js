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

// 001：非管理员不得加载数据、不得得到任何写入口；服务端仍是最终授权边界。
assert(/function _isAdminRole\(\)/.test(code), '必须有管理员角色判断');
assert(/if \(!_isAdminRole\(\)\) \{[\s\S]{0,700}return;/.test(code),
  'render 必须在任何加载请求前拒绝非管理员');
assert(/仅管理员可用/.test(code), '非管理员必须看到明确的权限说明');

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
assert(/profile_id[\s\S]{0,180}profile_version[\s\S]{0,260}process_code/.test(code),
  '映射发布必须同时携带来源档案、版本和工艺作用域');

// 006：影响预览为发布硬前置；改动任一映射行后此前预览失效。
assert(/mappingRevision\.previewImpact\(/.test(code), '发布前必须调用真实影响预览 IPC');
assert(/_pubPreviewSignature/.test(code) && /currentSignature !== _pubPreviewSignature/.test(code),
  '映射变更后必须使已有影响预览失效');
assert(/映射内容尚未预览或已发生变化/.test(code), '未预览或预览过期时必须拒绝发布');
assert(/governance:\s*\{[\s\S]{0,240}change_summary:[\s\S]{0,120}approval_reason:[\s\S]{0,160}expected_impact_scope_sha256:\s*_pubPreview\.impact_scope_sha256/.test(code),
  '发布必须携带审批说明和刚完成预览的影响范围 hash');

// 007：安全回灌必须来自用户逐行显式勾选，且不提供全选/默认选择路径。
assert(/mappingRevision\.listReceiptsByScope\(/.test(code), '必须经真实回执列表检索可回灌对象');
assert(/mappingRevision\.backfillSelectedReceipts\(/.test(code), '必须经真实安全回灌 IPC 写入');
assert(/_bfToggleReceipt/.test(code) && /selected_receipt_ids:\s*unique/.test(code),
  '回灌入参只能来自逐行显式勾选的回执集合');
assert(/if \(!unique\.length\)/.test(code), '空选择必须拒绝回灌');
assert(!/bfSelectAll|bfCheckAll|selectAllReceipts|checkAllReceipts/.test(code),
  '禁止提供全选/默认全选回灌 action');

// 008：版本不可变；回退必须读取旧快照，再走影响预览与审批发布新的 revision。
assert(/基于已发布版本创建新版本/.test(code), '来源档案修订必须基于已发布版本创建新版本');
assert(/mappingRevision\.listHistory\(/.test(code) && /mappingRevision\.getSnapshot\(/.test(code),
  '必须通过管理员只读 IPC 读取映射版本历史与旧快照');
assert(/以此快照创建回退版本/.test(code) && /_pubRows = mappings\.map/.test(code),
  '选中旧快照后必须带入编辑区形成新的待发布规则');
assert(/不可原地改写/.test(code) && /发布新的映射版本/.test(code),
  '回退不得原地改写历史 revision');
assert(/listHistory: \(input: unknown\)/.test(preload) && /getSnapshot: \(input: unknown\)/.test(preload),
  'preload 必须暴露映射版本历史与快照的只读出口');

// 集成可达性：脚本必须在 page-data-gateway 前加载，入口只出现在 admin 高级区。
assert(/source-onboarding-studio\.js[\s\S]{0,200}page-data-gateway\.js/.test(html),
  '配置台脚本必须在数据接入页面脚本之前加载');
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
