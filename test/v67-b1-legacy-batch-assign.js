'use strict';

/*
 * V6.7 B1 · 旧映射批量归属专项门（TC67-B1-LEGACY-BATCH-ASSIGN）
 *
 * 首客生产环境验收实测（D3e）：把 29 条旧全局位号映射归属到来源作用域时，
 * 「旧映射待归属」列表只有逐条「在映射规则发布中引用」一条路，而**每点一次就会
 * 切到「映射规则发布」区，要再手动切回来**——29 条 = 58 次往返，中途任何一次
 * 刷新都会把已填内容丢掉。这不是"慢一点"，是实际做不完。
 *
 * 本门守两件事：
 *   ① 批量入口确实存在，且勾选/全选/批量带入三个 action 都注册了
 *      （gwAction 未注册只会在控制台报错，界面表现为"点了没反应"）；
 *   ② **治理不被绕过**：批量只负责"把行带进发布表单"，正式归属仍必须走
 *      选择目标档案 → 填变更摘要/审批理由 → previewImpact → 发布。
 *      这一条是本门存在的真正理由：批量操作最容易顺手变成"批量直接落库"。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const studioPath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'source-onboarding-studio.js');
const studio = fs.readFileSync(studioPath, 'utf8');

let passed = 0;
function ok() { passed += 1; }

/** 去掉注释后再断言——注释里会出现被禁止的写法，匹配到注释就是恒真。 */
const exec = studio
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*)/.test(line))
  .join('\n');

// B1-1 三个 action 全部注册（漏一个就是"点了没反应"）。
{
  for (const name of ['src.legacyToggle', 'src.legacyToggleAll', 'src.legacyUseSelected']) {
    assert(new RegExp(`'${name.replace('.', '\\.')}':\\s*function`).test(exec),
      `B1-1：action ${name} 未在 gwRegisterActions 中注册——gwAction 未注册时只在控制台报错，界面表现为按钮点了没反应`);
  }
  ok();
}

// B1-2 三个 action 都有渲染处的绑定点（注册了没渲染同样等于没有）。
{
  assert(/gwAction\.on\('change', 'src\.legacyToggle', String\(row\.legacy_mapping_id\)\)/.test(exec),
    'B1-2：逐行复选框未绑定 src.legacyToggle');
  assert(/gwAction\.on\('change', 'src\.legacyToggleAll'\)/.test(exec), 'B1-2：全选框未绑定');
  assert(/gwAction\('src\.legacyUseSelected'\)/.test(exec), 'B1-2：批量带入按钮未绑定');
  ok();
}

// B1-3 可勾选范围 = 待归属且启用（已归属/停用的不该出现复选框）。
{
  const fn = exec.match(/function _useSelectedLegacyInPublish\(\)[\s\S]*?\n  \}/);
  assert(fn, 'B1-3：未找到 _useSelectedLegacyInPublish');
  assert(/assignment_status === 'PENDING_ASSIGNMENT'/.test(fn[0]) && /row\.enabled/.test(fn[0]),
    'B1-3：批量带入必须只取"待归属且启用"的行——否则会把已归属或已停用的映射重复带进新版本');
  ok();
}

// B1-4 批量带入之后跳转只发生一次（这就是 B1 要解决的那 58 次往返）。
{
  const fn = exec.match(/function _useSelectedLegacyInPublish\(\)[\s\S]*?\n  \}/)[0];
  assert(/_appendPubRows\(picked\.map\(_legacyToPubRow\)\)/.test(fn),
    'B1-4：批量必须一次性把所有所选行追加进发布表单');
  const jumps = (fn.match(/_section = 'publish'/g) || []).length;
  assert.strictEqual(jumps, 0,
    'B1-4：跳转应集中在 _appendPubRows 一处，批量函数里不得再各跳一次');
  ok();
}

// B1-5 单条路径复用同一套构造，不再各写一份（两份实现迟早语义分家）。
{
  const single = exec.match(/function _useLegacyInPublish\(legacyIdStr\)[\s\S]*?\n  \}/);
  assert(single, 'B1-5：未找到 _useLegacyInPublish');
  assert(/_appendPubRows\(\[_legacyToPubRow\(row\)\]\)/.test(single[0]),
    'B1-5：单条引用必须复用 _legacyToPubRow / _appendPubRows');
  assert(!/raw_tag: row\.tag_name/.test(single[0]),
    'B1-5：单条路径里不得再内联一份行构造——两份实现会在字段增删时悄悄分家');
  ok();
}

// B1-6 带入携带 legacy_mapping_id（归属回填全靠它，丢了就永远显示"待归属"）。
{
  const builder = exec.match(/function _legacyToPubRow\(row\)[\s\S]*?\n  \}/);
  assert(builder, 'B1-6：未找到 _legacyToPubRow');
  assert(/legacy_mapping_id: row\.legacy_mapping_id/.test(builder[0]),
    'B1-6：带入的行必须携带 legacy_mapping_id，否则发布后无法回填归属，列表会永远停在"待归属"');
  ok();
}

// B1-7 **治理不被绕过**：批量链路上不得直接调用发布/写库 IPC。
{
  const fns = [
    exec.match(/function _useSelectedLegacyInPublish\(\)[\s\S]*?\n  \}/)[0],
    exec.match(/function _appendPubRows\(prefilled\)[\s\S]*?\n  \}/)[0],
    exec.match(/function _legacyToPubRow\(row\)[\s\S]*?\n  \}/)[0],
  ].join('\n');
  assert(!/window\.api\./.test(fns),
    'B1-7：批量带入链路上出现了 IPC 调用——批量只负责把行填进表单，'
    + '正式归属必须继续走「选目标档案 → 填变更摘要与审批理由 → previewImpact → 发布」');
  ok();
}

// B1-8 发布前置未被削弱：previewImpact 仍是硬前置。
{
  assert(/mappingRevision\.previewImpact\(/.test(exec),
    'B1-8：previewImpact 前置消失');
  assert(/_pubPreview = null/.test(exec),
    'B1-8：带入新行后必须作废上一次预览——否则会拿旧预览去发布新内容');
  const append = exec.match(/function _appendPubRows\(prefilled\)[\s\S]*?\n  \}/)[0];
  assert(/_pubPreview = null/.test(append),
    'B1-8：作废预览必须发生在追加行的那一处，不能只在别处作废');
  ok();
}

// B1-9 勾选态在批量带入后清空（留着会让人以为还选着，重复带入产生重复行）。
{
  const fn = exec.match(/function _useSelectedLegacyInPublish\(\)[\s\S]*?\n  \}/)[0];
  assert(/_legacySelected = Object\.create\(null\)/.test(fn),
    'B1-9：批量带入后必须清空勾选态');
  ok();
}

// B1-10 人语：界面不得把「区④」这类内部编号上屏。
{
  const uiStrings = exec.match(/t\('[^']*'/g) || [];
  const offenders = uiStrings.filter(item => /区[①②③④⑤]/.test(item));
  assert.strictEqual(offenders.length, 0,
    `B1-10：界面文案出现内部分区编号（违反人语优先）：${offenders.join(' / ')}`);
  ok();
}

// ════ K8：带进来的行不得被下一步静默抹掉 ═══════════════════════════════
//
// 现场实测：批量带入会自动切到「映射规则发布」区。此时若还没选目标档案
// （多数人的自然顺序就是"先带进来，再选给谁"），一选档案，`_pubSelectProfile`
// 原先**无条件**执行 `_pubRows = [_emptyPubRow()]`，刚带进来的 N 行当场消失且毫无提示，
// 人只会以为"带入没成功"。K4 把 29 条从 58 次往返压到 1 次，
// 如果这一步把结果静默抹掉，那 1 次也是白做的。

// B1-11 选同一个档案不得重置（重复渲染/重复 change 事件都会触发它）。
{
  const sel = exec.match(/function _pubSelectProfile\(key\)[\s\S]*?\n  \}/);
  assert(sel, 'B1-11：未找到 _pubSelectProfile');
  assert(/if \(key === _pubProfileKey\) return;/.test(sel[0]),
    'B1-11：选中同一个档案必须直接返回，不得重置待发布行');
  ok();
}

// B1-12 尚未选过档案时带进来的行必须被带过去，而不是被清空。
{
  const sel = exec.match(/function _pubSelectProfile\(key\)[\s\S]*?\n  \}/)[0];
  assert(/carried/.test(sel),
    'B1-12：首次选择档案时没有保留已带入的行——这正是批量带入结果被吃掉的那一步');
  assert(/_pubRows = carried \|\| \[_emptyPubRow\(\)\]/.test(sel),
    'B1-12：保留逻辑必须落在赋值处，否则仍会被覆盖');
  ok();
}

// B1-13 真要丢内容时必须先问——静默丢失是本条的核心，不是"换档案该不该清空"。
{
  const sel = exec.match(/function _pubSelectProfile\(key\)[\s\S]*?\n  \}/)[0];
  assert(/_pubHasContent\(\)/.test(sel) && /confirm\(/.test(sel),
    'B1-13：切换档案会丢弃非空待发布行时必须先确认');
  assert(/function _pubHasContent\(\)[\s\S]*?raw_tag \|\| row\.field_code/.test(exec),
    'B1-13：判定"有内容"必须看真实字段，空白模板行不算');
  ok();
}

console.log(`TC67-B1 通过：${passed}/13`);
