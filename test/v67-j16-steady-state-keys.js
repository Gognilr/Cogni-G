'use strict';

/*
 * V6.7 J16 · 稳态判定关键字段预设门（TC67-J16-STEADY-STATE-KEYS）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 首客验收把数据导进去之后，走到导入流水线第 5 步「稳态与对齐」，被一句
 * 「尚未指定任何稳态判定关键字段。请先在『工艺组态中心 → 字典管理 → 字段字典』中
 * 勾选参与稳态判定的关键字段（is_steady_key）」挡住——
 * **19 个随包工艺包一个都没预设**。
 *
 * 提示本身是好的（给了三级路径和字段名，与 J8「只说缺什么不说去哪补」正相反），
 * 但「哪几个参数稳了才算稳态」恰恰是工艺包最该替客户回答的问题，
 * 不该让每个客户每装一次都去勾一遍。
 *
 * ⚠ **这个问题早在 V6.5 就被记录过**（`seed-data.ts` 的 `initializeSteadyPairingDemo`
 * 注释第一句就是「针状焦行业包对所有字段 is_steady_key 都为 0 → 识别稳态窗直接报错」），
 * 当时的处理是**绕过**：种子直接插一个已确认稳态窗、不走识别步骤。而那段种子只在
 * DEMO/DEVELOPMENT 模式植入，**生产模式会被 `PRODUCTION_DEMO_SEED_BLOCKED` 跳过** ——
 * 真实客户永远享受不到那个绕过，只会撞上原始问题。
 * 也就是说：**用种子数据测，这个缺陷被种子的绕过掩盖了；从空库走真实流程才暴露**。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * 守"每个随包工艺包装上就能走到稳态识别"这件能力，而不是某一行代码长什么样。
 * 同时守住选取规则的**方向性**：宁可多选（稳态窗变少，用户会去调），
 * 不可漏选（非稳态被误判成稳态，会一路污染训练样本）。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
let passed = 0;
function ok() { passed += 1; }

const { isSteadyStateKey, applySteadyStateKeys } =
  require(path.join(root, 'scripts', 'lib', 'steady-state-keys'));

const packDir = path.join(root, 'resources', 'industry-packs');
const files = fs.readdirSync(packDir).filter(n => n.endsWith('.cgpack'));
assert(files.length >= 15, `J16 夹具：只找到 ${files.length} 个预制包，解析大概率已失效`);
const packs = files.map(name => ({
  name: name.replace('.cgpack', ''),
  payload: JSON.parse(fs.readFileSync(path.join(packDir, name), 'utf8')).payload,
}));

// J16-1 每个包都必须预设至少一个稳态判定关键字段。
{
  const offenders = packs
    .filter(p => !(p.payload.field_dictionary || []).some(f => f.is_steady_key === 1))
    .map(p => p.name);
  assert.strictEqual(offenders.length, 0,
    `J16-1：以下包没有预设任何稳态判定关键字段，客户装上后走到「稳态与对齐」必然卡住：`
    + `\n  ${offenders.join('、')}`);
  ok();
}

// J16-2 选中的字段必须确实符合规则（防"随便勾几个凑数"）。
{
  const offenders = [];
  let checked = 0;
  for (const pack of packs) {
    const limited = new Set((pack.payload.industrial_limits || []).map(l => l.param_code));
    for (const field of pack.payload.field_dictionary || []) {
      if (field.is_steady_key !== 1) continue;
      checked += 1;
      if (!isSteadyStateKey(field, limited)) {
        offenders.push(`${pack.name}: ${field.field_code}（${field.field_category}/${field.sensitivity_level}/`
          + `${limited.has(field.field_code) ? '有限值' : '无限值'}）`);
      }
    }
  }
  assert(checked >= 50, `J16-2：只检查了 ${checked} 个被选中的字段，夹具大概率已失效`);
  assert.strictEqual(offenders.length, 0, `J16-2：以下字段不符合选取规则：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J16-3 符合规则的字段一个都不能漏——漏选会把非稳态误判成稳态。
{
  const offenders = [];
  for (const pack of packs) {
    const limited = new Set((pack.payload.industrial_limits || []).map(l => l.param_code));
    for (const field of pack.payload.field_dictionary || []) {
      if (isSteadyStateKey(field, limited) && field.is_steady_key !== 1) {
        offenders.push(`${pack.name}: ${field.field_code}`);
      }
    }
  }
  assert.strictEqual(offenders.length, 0,
    'J16-3：以下字段符合规则却未被勾选——漏选会让非稳态段被判成稳态，'
    + `一路污染到训练样本：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J16-4 选中的必须是"操作条件"而不是原料/产品的质量指标。
{
  const offenders = [];
  for (const pack of packs) {
    for (const field of pack.payload.field_dictionary || []) {
      if (field.is_steady_key !== 1) continue;
      if (field.field_category !== 'process') {
        offenders.push(`${pack.name}: ${field.field_code}（${field.field_category}）`);
      }
    }
  }
  assert.strictEqual(offenders.length, 0,
    'J16-4：以下被选中的字段不是 process 类——结果指标稳定是"稳态的表现"，'
    + `不该拿来当"稳态的判据"：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J16-5 规则函数本身：一个都选不出时必须抛错，不得静默交付一个走不下去的包。
{
  assert.throws(
    () => applySteadyStateKeys({
      field_dictionary: [{ field_code: 'a', field_category: 'product', sensitivity_level: 'low' }],
      industrial_limits: [],
    }, 'fixture'),
    /未能选出任何稳态判定关键字段/,
    'J16-5：选不出关键字段时必须当场抛错——交付一个"走到第 5 步必然卡住"的包比生成失败更糟');
  // 空字典不算异常（有些包可能还没写字典），不应误炸
  assert.doesNotThrow(() => applySteadyStateKeys({ field_dictionary: [], industrial_limits: [] }, 'empty'),
    'J16-5：空字典不该被判为异常');
  ok();
}

// J16-6 两个包生成器必须共用同一条规则，不得各写一份。
{
  const industry = fs.readFileSync(path.join(root, 'scripts', 'build-industry-packs.js'), 'utf8');
  const demo = fs.readFileSync(path.join(root, 'scripts', 'build-needle-coke-demo-pack.js'), 'utf8');
  for (const [label, src] of [['build-industry-packs', industry], ['build-needle-coke-demo-pack', demo]]) {
    assert(/steady-state-keys/.test(src) && /applySteadyStateKeys\(/.test(src),
      `J16-6：${label} 没有使用共享的稳态关键字段规则——两处各写一份迟早分家`);
  }
  ok();
}

const total = packs.reduce(
  (n, p) => n + (p.payload.field_dictionary || []).filter(f => f.is_steady_key === 1).length, 0);
console.log(`TC67-J16 通过：${passed}/6（${packs.length} 个预制包 / 共 ${total} 个稳态判定关键字段）`);
