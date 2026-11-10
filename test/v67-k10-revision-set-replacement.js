'use strict';

/*
 * V6.7 K10/K11 · 映射版本「整集替换」的可见性与可操作性门
 *                （TC67-K10-REVISION-SET-REPLACEMENT）
 *
 * ── 现场实测出来的危险组合 ───────────────────────────────────────────────
 * 发布映射版本是**整集替换**：`publishMappingRevision` 用提交的 mappings 生成新 revision，
 * 没提交的位号在新版本里就不存在了。这本身是合理的版本语义。危险的是它外面那两层：
 *
 *   ① **当前版本无法带进编辑区**。映射版本历史里，非当前版本有「以此快照创建回退版本」
 *      按钮，**当前版本只有一个「当前版本」标签**。于是"给现有 14 条加 1 条"的唯一走法是
 *      把 14 条全部手工重录；不重录就直接发布 = 把它们整批删掉。
 *      几百个位号的真实装置上，这条路等于不存在。
 *   ② **影响预览把新增与移除混成一个列表**。服务端的 `changed_raw_tags` 是
 *      「旧集 ∪ 新集」里签名不同的全部位号，界面原样显示为「变化的原始位号：N 个」。
 *      于是"本次会删掉 14 条已发布映射"和"本次新增 14 条"在界面上**长得一模一样**。
 *
 * 单看任何一层都不算错：整集替换是对的，`changed_raw_tags` 的定义也是对的。
 * 错的是**两者相遇**——没有安全的增量入口，而唯一的警示信号又分辨不出方向。
 *
 * ── 本门的边界 ───────────────────────────────────────────────────────────
 * 差集**只在显示层做**，绝不碰 `impact_scope` 与 `impact_scope_sha256`——
 * 那是发布时服务端要逐位复核的契约，动它就是动证据链。`K10-5` 守住这条。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const studio = fs.readFileSync(
  path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'source-onboarding-studio.js'), 'utf8');
const repo = fs.readFileSync(
  path.join(root, 'src', 'repositories', 'mapping-revision-repository.ts'), 'utf8');

let passed = 0;
function ok() { passed += 1; }

const exec = studio
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*)/.test(line))
  .join('\n');

function fn(name) {
  const matched = exec.match(new RegExp('function ' + name + '\\([^)]*\\)[\\s\\S]*?\\n  \\}'));
  assert(matched, `K10 夹具：未找到 ${name}`);
  return matched[0];
}

// K10-1 当前版本必须有把自己带进编辑区的入口。
{
  const history = fn('_pubHistoryHtml');
  const currentBranch = history.match(/item\.is_current[\s\S]*?:\s*'<button/);
  assert(currentBranch, 'K10-1：未找到当前版本分支');
  assert(/gwAction\('src\.pubUseHistory', String\(item\.mapping_revision\)\)/.test(currentBranch[0]),
    'K10-1：当前版本分支里没有带入按钮——没有它，"加一条"只能把已有的全部重录，'
    + '否则发布就是整批删除');
  ok();
}

// K10-2 两个入口的文案必须不同：回退和继续编辑是两件事。
{
  assert(/以当前版本为基础继续编辑/.test(studio), 'K10-2：缺少"继续编辑"文案');
  assert(/以此快照创建回退版本/.test(studio), 'K10-2：回退文案不该被替换掉');
  ok();
}

// K10-3 预览时必须先取基线，否则差集无从算起。
{
  assert(/'src\.previewMappingImpact': function \(\) \{ _loadPubBaselineTags\(\)\.then\(_previewMappingImpact\); \}/.test(exec),
    'K10-3：预览前没有加载基线映射集');
  assert(/mappingRevision\.getSnapshot\(/.test(fn('_loadPubBaselineTags')),
    'K10-3：基线必须取自权威快照接口，不得由界面自行拼凑');
  ok();
}

// K10-4 预览必须把「移除」单独、显著地讲出来，并指出正确走法。
{
  const breakdown = fn('_pubChangeBreakdownHtml');
  assert(/removed/.test(breakdown), 'K10-4：未计算移除集');
  assert(/danger/.test(breakdown), 'K10-4：移除未用危险色显著标出');
  assert(/将不再有映射规则/.test(studio), 'K10-4：没有说清移除的后果');
  assert(/以当前版本为基础继续编辑/.test(breakdown) || /以当前版本为基础继续编辑/.test(studio),
    'K10-4：没有告诉用户"若只是想新增"该怎么走');
  ok();
}

// K10-5 **差集只在显示层**：不得改动 impact_scope 的形状或其哈希。
{
  assert(/changed_raw_tags: changedRawTags/.test(repo),
    'K10-5：impact_scope 的 changed_raw_tags 字段被改动了');
  assert(!/removed_raw_tags|added_raw_tags/.test(repo),
    'K10-5：不得往 impact_scope 里加字段——它参与 impact_scope_sha256，'
    + '而该哈希是发布时服务端逐位复核的契约，动它就是动证据链');
  const breakdown = fn('_pubChangeBreakdownHtml');
  assert(!/impact_scope_sha256/.test(breakdown), 'K10-5：显示层差集不得触碰契约哈希');
  ok();
}

// K10-6 读不到基线时必须**如实说读不到**，不得猜。
{
  const breakdown = fn('_pubChangeBreakdownHtml');
  assert(/if \(!_pubBaselineTags\)/.test(breakdown), 'K10-6：没有处理基线缺失');
  assert(/未能读取当前版本用于比对/.test(studio),
    'K10-6：基线缺失时必须明说无法区分新增与移除——猜错的方向恰好是"少报删除"');
  ok();
}

// K10-7 位号比对必须规范化，否则大小写/全角差异会把"修改"误判成"新增+移除"。
{
  const breakdown = fn('_pubChangeBreakdownHtml');
  assert(/_normTag\(/.test(breakdown), 'K10-7：差集比对未做位号规范化');
  // 不只看"做没做规范化"，而是逐例比对渲染层与服务端 `normalizeMappingRawTag` 的结果。
  // 两侧口径一旦分家，"修改"会被误判成"新增 + 移除"，而移除是本门重点警示的方向。
  const { normalizeMappingRawTag } =
    require(path.join(root, 'dist', 'repositories', 'mapping-revision-repository'));
  const normSrc = exec.match(/function _normTag\(tag\) \{(.*?)\}\r?\n/);
  assert(normSrc, 'K10-7 夹具：未找到 _normTag 实现');
  const rendererNorm = new Function('tag', normSrc[1]);
  for (const sample of ['tic-100.pv', ' TIC-100.PV ', 'ＴＩＣ－１００', 'FI-5001', 'ai_4101']) {
    assert.strictEqual(rendererNorm(sample), normalizeMappingRawTag(sample),
      `K10-7：位号规范化与服务端不一致：${JSON.stringify(sample)}`);
  }
  ok();
}

console.log(`TC67-K10 通过：${passed}/7`);
