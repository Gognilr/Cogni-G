'use strict';

/*
 * V6.7 K7 · 映射单位的低摩擦声明门（TC67-K7-MAPPING-UNITS）
 *
 * ── 现场实测出来的死路 ───────────────────────────────────────────────────
 * B2 认领表头之后，31 个位号的阻断原因从「缺强指纹」演进到
 * **「来源单位与受控规则或目标字段单位不兼容」**（29 条）。根因链是闭合的：
 *   · `historian_tag_mappings`（旧全局位号映射）**没有单位列**，
 *     其 CSV 批量导入格式也只有 `tag_name, field_code[, scale_factor, offset_value]`；
 *   · 引用到来源作用域后，`source_profile_mappings.source_unit` 自然全为 NULL；
 *   · 而 `checkUnitCompatibility()` 对 `sourceUnit` 为空的情形直接判
 *     「来源列缺少单位，无法证明与目标字段兼容」；
 *   · 文件本身是裸宽表、来源档案未登记 `unit_row`，也拿不到列单位。
 * ⇒ **凡是走批量路径建立的映射，终点必然是 UNIT_CONFLICT**，而唯一出路是回到
 * 「映射规则发布」逐条敲 29 次单位。这与 B1/J8 是同一个病：批量路径存在，
 * 但比受控路径的要求**少一格**。
 *
 * ── 这道门守的边界（比功能本身更重要）─────────────────────────────────────
 * 修法必须区分两种"单位"：
 *   · **目标单位**是目标字段自己登记的属性，系统本就知道 ⇒ 自动带出，不需要人承担判断；
 *   · **源单位**是对"来源系统导出的是什么单位"的**断言**，系统没有任何依据 ⇒
 *     **绝不能自动填充**，否则就是替用户伪造出处。只能做成一次显式声明。
 * `K7-4` / `K7-5` 就是守这条线的：源单位只能由用户按钮触发，且只从目标单位复制、
 * 不从字段字典直接灌。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const studio = fs.readFileSync(
  path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'source-onboarding-studio.js'), 'utf8');
const decisionSource = fs.readFileSync(
  path.join(root, 'src', 'services', 'automatic-mapping-decision-service.ts'), 'utf8');

let passed = 0;
function ok() { passed += 1; }

/** 去注释后再断言——注释里写了被禁止的写法，匹配到注释就是恒真。 */
const exec = studio
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*)/.test(line))
  .join('\n');

function fn(name) {
  const matched = exec.match(new RegExp('function ' + name + '\\([^)]*\\)[\\s\\S]*?\\n  \\}'));
  assert(matched, `K7 夹具：未找到 ${name}`);
  return matched[0];
}

// K7-1 阻断前提仍在：`sourceUnit` 为空必须仍然判冲突（本门不是来放宽校验的）。
{
  assert(/来源列缺少单位，无法证明与目标字段兼容/.test(decisionSource),
    'K7-1：缺少源单位时的阻断被移除了——K7 是让声明变容易，不是让证明变可选');
  ok();
}

// K7-2 带入旧映射时自动带出目标单位（客观事实的搬运）。
{
  const builder = fn('_legacyToPubRow');
  assert(/target_unit: \(matched && matched\.unit\) \|\| ''/.test(builder),
    'K7-2：带入旧映射时未从字段字典带出目标单位');
  ok();
}

// K7-3 带入旧映射时**不得**自动填源单位。
{
  const builder = fn('_legacyToPubRow');
  assert(/source_unit: ''/.test(builder),
    'K7-3：源单位必须留空——它是对来源系统的断言，系统没有依据，替用户填就是伪造出处');
  ok();
}

/**
 * 「补齐目标单位」这条链路会拆成带提示 / 不带提示两个函数（选档案后自动补用的是后者），
 * 所以断言对**整条链路**做，不钉死在某个函数名上——钉函数名就是守实现不守能力。
 * 入口函数必须仍在；其余参与者按存在与否纳入。
 */
function fillPath() {
  const names = ['_pubFillTargetUnits', '_pubFillTargetUnitsSilently']
    .filter(name => new RegExp('function ' + name + '\\(').test(exec));
  assert(names.indexOf('_pubFillTargetUnits') !== -1, 'K7 夹具：补齐目标单位入口消失');
  return names.map(fn).join('\n');
}

// K7-4 整列补齐目标单位：只读字段字典，不碰源单位。
{
  const filler = fillPath();
  assert(/row\.target_unit = unit/.test(filler), 'K7-4：未写入目标单位');
  assert(!/\.source_unit\s*=/.test(filler),
    'K7-4：补齐目标单位的链路不得顺手写源单位——那会让"声明"变成系统推断');
  assert(/missing/.test(filler),
    'K7-4：字段字典里没登记单位的行必须单独计数并告知，不能静默跳过');
  ok();
}

// K7-5 源单位声明：只从目标单位复制，且必须是用户触发的独立动作。
{
  const copier = fn('_pubCopyTargetUnit');
  assert(/row\.source_unit = row\.target_unit/.test(copier), 'K7-5：未把目标单位复制到源单位');
  assert(!/_dictFieldsByProcess/.test(copier),
    'K7-5：源单位不得直接取自字段字典——必须经由用户已看见的目标单位这一步，'
    + '保证他声明的就是他看到的');
  assert(/'src\.pubCopyTargetUnit': function \(\) \{ _pubCopyTargetUnit\(\); \}/.test(exec),
    'K7-5：声明动作未注册，按钮点了没反应');
  ok();
}

// K7-6 两个按钮都在渲染处有绑定点。
{
  assert(/gwAction\('src\.pubFillTargetUnits'\)/.test(exec), 'K7-6：补齐目标单位按钮未渲染');
  assert(/gwAction\('src\.pubCopyTargetUnit'\)/.test(exec), 'K7-6：声明源单位按钮未渲染');
  assert(/'src\.pubFillTargetUnits': function/.test(exec), 'K7-6：补齐目标单位 action 未注册');
  ok();
}

// K7-7 改了行内容必须作废上一次影响预览（否则会拿旧预览发布新内容）。
{
  for (const body of [fillPath(), fn('_pubCopyTargetUnit')]) {
    assert(/_pubPreview = null/.test(body),
      'K7-7：改了待发布内容却没作废上一次 previewImpact 结果');
  }
  ok();
}

// K7-8 两个动作都不得直接落库——治理前置一条不减（与 B1-7 同口径）。
{
  const bodies = [fillPath(), fn('_pubCopyTargetUnit')].join('\n');
  assert(!/window\.api\./.test(bodies),
    'K7-8：单位填充链路上出现 IPC 调用——它只该改表单，正式发布仍走'
    + '「填变更摘要与审批理由 → previewImpact → 发布」');
  ok();
}

// K7-9 界面必须说清"源单位为什么必须你来声明"，而不是只给个按钮。
{
  assert(/源单位必须由你声明/.test(studio),
    'K7-9：缺少对源单位语义的说明——用户不知道自己在声明什么，按钮就成了一个无脑步骤');
  ok();
}

console.log(`TC67-K7 通过：${passed}/9`);
