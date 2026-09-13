'use strict';

/*
 * V6.7 K6 · 设置项取值域一致性门（TC67-K6-SETTING-DOMAIN）
 *
 * ── 抓的是哪一类缺陷 ─────────────────────────────────────────────────────
 * `tray_on_close`（「关闭按钮」的行为）实测**永远保存不上**：
 *   · 设置界面写的是 `'minimize'` / `'exit'`（`_stToggleBtn`）；
 *   · `index.ts` 读它时比的也是 `'exit'`；
 *   · 但 `settings-control-service` 的取值域写成 `['0','1']` ⇒ 每次保存都被校验拒掉；
 *   · 而 `tray_on_close` 恰好在渲染层的 `_silentSettingKeys` 里 ⇒ 失败被 `console.warn`
 *     吞掉，**界面上按钮看着选上了**，实际一个字节没落库，重启后回到最小化。
 *
 * 三个正确的组件（界面、读取方、校验器）各自都"对"，只有**两两之间的约定**是错的，
 * 而错的那一侧还被静默降级掩盖。与 K5 的"设置是死的"是同一个家族：
 * **界面上有 ≠ 真的能用**。
 *
 * 本门只断言**静态可判定**的那部分：写入方明确写死的字面量，必须落在校验器的枚举域内。
 * 判不了的（boundedInteger / boundedText）不猜，直接跳过并在计数里说清楚——
 * 宁可覆盖窄一点，也不做"看起来覆盖很广其实恒真"的断言。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const serviceSource = fs.readFileSync(path.join(root, 'src', 'services', 'settings-control-service.ts'), 'utf8');
const settingsPage = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-settings.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');

let passed = 0;
function ok() { passed += 1; }

/** 抽 PUBLIC_PREFERENCES 块。抽不到即红，绝不退化成"跳过本门"的假绿。 */
function preferenceBlock() {
  const matched = serviceSource.match(
    /const PUBLIC_PREFERENCES: Readonly<Record<string, PreferenceValidator>> = Object\.freeze\(\{([\s\S]*?)\n\}\);/);
  assert(matched, 'K6 夹具：无法从 settings-control-service.ts 抽取 PUBLIC_PREFERENCES');
  return matched[1];
}

/** key → 枚举域（仅 enumValue 的项；其余返回 null 表示静态不可判定）。 */
function enumDomains() {
  const block = preferenceBlock()
    .split('\n')
    .filter(line => !/^\s*\/\//.test(line))
    .join('\n');
  const domains = new Map();
  const re = /(\w+):\s*enumValue\(\[([^\]]*)\]\)/g;
  let m;
  while ((m = re.exec(block)) !== null) {
    const values = m[2].split(',').map(part => part.trim().replace(/^'|'$/g, '')).filter(Boolean);
    domains.set(m[1], values);
  }
  assert(domains.size >= 6,
    `K6：只解析出 ${domains.size} 个枚举型设置，远少于预期——解析大概率已失效，此时断言全部恒真`);
  return domains;
}

/** 设置界面里写死的写入值：_stToggleBtn('<key>', '<value>', …)。 */
function writtenLiterals() {
  const pairs = [];
  const re = /_stToggleBtn\('([a-z_]+)',\s*'([^']*)'/g;
  let m;
  while ((m = re.exec(settingsPage)) !== null) pairs.push({ key: m[1], value: m[2] });
  assert(pairs.length >= 6,
    `K6：只解析出 ${pairs.length} 个写入字面量，远少于预期——解析大概率已失效`);
  return pairs;
}

const domains = enumDomains();
const literals = writtenLiterals();

// K6-1 每个写死的写入值都必须落在校验器的枚举域内。
{
  const offenders = literals
    .filter(item => domains.has(item.key))
    .filter(item => domains.get(item.key).indexOf(item.value) === -1)
    .map(item => `${item.key}='${item.value}'（域为 ${domains.get(item.key).join('/')}）`);
  assert.strictEqual(offenders.length, 0,
    `K6-1：设置界面写入的值不在校验器取值域内，保存必被拒：${offenders.join('；')}`);
  ok();
}

// K6-2 tray_on_close 的具体形态（本门的起因，单独钉死，防止被"顺手改回去"）。
{
  assert.deepStrictEqual(domains.get('tray_on_close'), ['minimize', 'exit'],
    'K6-2：tray_on_close 的取值域必须是 minimize/exit——index.ts 读它时比的就是 exit');
  assert(/settingsRepository\.get\('tray_on_close'\)/.test(
    fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8')),
    'K6-2：tray_on_close 的读取方消失了');
  ok();
}

// K6-3 静默降级名单里的键，取值域必须是静态可判定的。
//      理由：静默键保存失败没有任何用户可见反馈，唯一能兜住的就是这道静态门；
//      若某个静默键的域是 boundedInteger/boundedText，本门覆盖不到它，必须显式暴露。
{
  const silent = appSource.match(/var _silentSettingKeys = new Set\(\[([\s\S]*?)\]\);/);
  assert(silent, 'K6-3：未找到 _silentSettingKeys');
  const keys = silent[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
  assert(keys.length >= 5, `K6-3：静默键只解析出 ${keys.length} 个，解析大概率已失效`);
  const writtenSilentKeys = new Set(literals.map(item => item.key).filter(key => keys.indexOf(key) !== -1));
  const uncovered = [...writtenSilentKeys].filter(key => !domains.has(key));
  assert.strictEqual(uncovered.length, 0,
    `K6-3：这些键既在静默失败名单里、又用写死字面量保存、但取值域不是枚举，本门覆盖不到：${uncovered.join('、')}`);
  ok();
}

console.log(
  `TC67-K6 通过：${passed}/3（枚举型设置 ${domains.size} 项、写死写入值 ${literals.length} 处已逐一核对；`
  + '非枚举取值域静态不可判定，本门不覆盖）');
