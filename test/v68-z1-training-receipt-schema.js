'use strict';
/**
 * V6.8 Z1 D1 装机实测（2026-09-29）：正式训练收据必须声明特征列与目标列。
 *
 * 注册闸（model-registry-service）第一步就查 `training_config_json.feature_field_codes / target_field_codes`，
 * 缺任一即拒「训练配置未声明特征/目标字段，注册已阻断」。V6.7 J34 只给数据接入的两条入池路径补了这两项，
 * 「从已完成任务训练」（ml:trainFromArchived）漏了 ⇒ 装机上正式训练成功（status=validated）之后，
 * 模型门里收据恒为「不可注册」——D1 正式训练链的第三堵墙。
 *
 * 判据（结构）：仓库里每一处 openGatedTrainingRun 调用，只要不是写死 `purpose: 'RESEARCH'`，
 * 其 trainingConfig 必须声明特征 / 目标列——直接写 feature_field_codes + target_field_codes，
 * 或展开 trainingSchemaFacts（同一文件里的 `const trainingConfig = …` 也算）。
 * 探针自检：缺声明的调用点必须被认出来，研发专用的调用点必须放过。
 *
 * 第五堵墙（同一病根，J36 只修了数据接入两条路）：收据指标须按注册闸要的 status / version 两层摆放
 * 并带回工件清单，否则恒报「训练收据缺少可验证的目标指标」。判据：有正式训练入口的文件都经 registrableMetrics 成形。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** 取出每个 openGatedTrainingRun(...) 调用的实参文本（按括号配对）。 */
function callSites(code, name = 'openGatedTrainingRun(') {
  const out = [];
  let from = 0;
  for (;;) {
    const at = code.indexOf(name, from);
    if (at < 0) break;
    const open = at + name.length;
    let depth = 1; let i = open;
    for (; i < code.length && depth > 0; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') depth -= 1;
    }
    out.push(code.slice(open, i - 1));
    from = i;
  }
  return out;
}

const declares = (text) => /feature_field_codes[\s\S]*target_field_codes|target_field_codes[\s\S]*feature_field_codes|trainingSchemaFacts\s*\(/.test(text);

/** 该调用点的 trainingConfig 是否声明了特征 / 目标列；返回 null 表示研发专用、豁免。 */
function siteDeclaresSchema(site, fileCode) {
  if (/purpose:\s*'RESEARCH'/.test(site)) return null;
  const inline = site.match(/trainingConfig\s*:\s*(\{[\s\S]*?\})\s*,?\s*(?:\n|dataOrigin|\})/);
  if (inline) return declares(inline[1]);
  if (/\btrainingConfig\s*[,}\n]/.test(site)) {
    const def = fileCode.match(/const\s+trainingConfig\s*=\s*([^;]+);/);
    return !!def && declares(def[1]);
  }
  return false;
}

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`  ✓ ${name}`); };

check('探针自检：缺声明的正式调用被认出、研发调用放过、变量形式按定义判', () => {
  const bad = "openGatedTrainingRun(db, { purpose: trainingPurpose, trainingConfig: { entry: 'x' },\n dataOrigin: o })";
  const good = "openGatedTrainingRun(db, { purpose: 'FORMAL', trainingConfig: { entry: 'x', feature_field_codes: a, target_field_codes: b },\n dataOrigin: o })";
  const research = "openGatedTrainingRun(db, { purpose: 'RESEARCH', trainingConfig: { entry: 'x' } })";
  const viaVar = "const trainingConfig = { entry: 'y', ...trainingSchemaFacts(db, subs) };\nopenGatedTrainingRun(db, { purpose: 'FORMAL',\n trainingConfig,\n dataOrigin: o })";
  assert.strictEqual(siteDeclaresSchema(callSites(bad)[0], bad), false);
  assert.strictEqual(siteDeclaresSchema(callSites(good)[0], good), true);
  assert.strictEqual(siteDeclaresSchema(callSites(research)[0], research), null);
  assert.strictEqual(siteDeclaresSchema(callSites(viaVar)[0], viaVar), true);
});

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.ts')) files.push(p);
  }
})(path.join(ROOT, 'src'));

check('每个非研发的正式训练闸门调用都在收据里声明特征 / 目标列', () => {
  const offenders = [];
  let formalSites = 0;
  for (const file of files) {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    if (!code.includes('openGatedTrainingRun(') || /export function openGatedTrainingRun\(/.test(code)) continue;
    for (const site of [...callSites(code), ...callSites(code, 'openGateForConfirm(').filter(s => !/^\s*db:/.test(s))]) {
      const verdict = siteDeclaresSchema(site, code);
      if (verdict === null) continue;
      formalSites += 1;
      if (!verdict) offenders.push(path.relative(ROOT, file));
    }
  }
  assert(formalSites >= 3, `只找到 ${formalSites} 个正式训练调用点，判据失明`);
  assert.deepStrictEqual(offenders, [], `这些正式训练入口的收据没有声明特征 / 目标列，注册闸会拒：${offenders.join(', ')}`);
});

check('有正式训练入口的文件都经 registrableMetrics 成形收据指标（注册闸要 status / version 两层 + 工件清单）', () => {
  const missing = [];
  for (const file of files) {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    if (!code.includes('openGatedTrainingRun(') || /export function openGatedTrainingRun\(/.test(code)) continue;
    const formal = callSites(code).some(site => siteDeclaresSchema(site, code) !== null);
    if (formal && !/registrableMetrics\(/.test(code)) missing.push(path.relative(ROOT, file));
  }
  assert.deepStrictEqual(missing, [], `这些正式训练入口没有按注册闸要的形状写收据指标：${missing.join(', ')}`);
});

console.log(`v68-z1-training-receipt-schema: ${passed}/3 passed`);
if (passed !== 3) process.exit(1);
