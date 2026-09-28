'use strict';

/**
 * V6.8 Z1 ㊼：共享枚举 → 渲染层中文名表的覆盖门。
 *
 * 装机核实：「规则与约束」列表把 energy_balance / rate_spike 原样上屏——RuleType 枚举后补了
 * 平台安全网三类（燃爆裕度 / 能量平衡 / 变化率突变），app.js 的 ruleTypeLabels 从没跟上；
 * 同一张表还驱动类型筛选下拉，于是这三类连筛都筛不出来。标签经 t(变量) 取词，静态 i18n 门看不见。
 *
 * 本门以 src/shared/enums 为唯一事实源：每个枚举值都必须在对应中文名表里有条目（静态键或
 * 条件赋值 `table.key = '…'` 均可——经济模块下线时的价值优化类型即条件登记），且每个中文名
 * 在 en.js 里有英文（单 / 双引号键均认）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const norm = (s) => s.replace(/\r\n/g, '\n');
const app = norm(fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8'));
const en = fs.readFileSync(path.join(root, 'src', 'renderer', 'locales', 'en.js'), 'utf8');
const enumDir = path.join(root, 'src', 'shared', 'enums');
const enums = norm(fs.readdirSync(enumDir).filter(f => f.endsWith('.ts')).map(f => fs.readFileSync(path.join(enumDir, f), 'utf8')).join('\n'));

const PAIRS = [
  ['RuleType', 'ruleTypeLabels'],
  ['TargetScopeType', 'scopeTypeLabels'],
  ['ExperienceType', 'experienceTypeLabels'],
  ['CaseType', 'caseTypeLabels'],
  ['TaskType', 'taskTypeLabels'],
  ['TaskStatus', 'taskStatusLabels'],
];

function enumValues(source, name) {
  const m = source.match(new RegExp(`export enum ${name} \\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `找不到枚举 ${name}`);
  return [...m[1].matchAll(/=\s*'([^']+)'/g)].map(x => x[1]);
}
/** 静态表（单行或多行）+ 条件赋值，返回 key → 中文名 */
function labelTable(source, name) {
  const m = source.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`));
  assert.ok(m, `找不到中文名表 ${name}`);
  const out = new Map();
  for (const x of m[1].matchAll(/(?:^|[{,\s])'?([a-z_0-9]+)'?\s*:\s*'([^']+)'/g)) out.set(x[1], x[2]);
  for (const x of source.matchAll(new RegExp(`${name}\\.([a-z_0-9]+)\\s*=\\s*'([^']+)'`, 'g'))) out.set(x[1], x[2]);
  return out;
}
function uncovered(appSource, enumSource, enSource) {
  const problems = [];
  for (const [enumName, tableName] of PAIRS) {
    const table = labelTable(appSource, tableName);
    for (const value of enumValues(enumSource, enumName)) {
      const zh = table.get(value);
      if (!zh) { problems.push(`${enumName}.${value} 在 ${tableName} 里没有中文名（界面会露出英文码）`); continue; }
      if (!enSource.includes(`'${zh}':`) && !enSource.includes(`"${zh}":`)) problems.push(`${tableName}.${value}「${zh}」缺英文词条`);
    }
  }
  return problems;
}

let passed = 0;
function test(name, run) { run(); passed += 1; console.log(`  PASS ${name}`); }

test('① 共享枚举的每个值都有中文名，且中文名都有英文词条', () => {
  const problems = uncovered(app, enums, en);
  assert.deepStrictEqual(problems, [], problems.join('\n'));
});

test('② 反例：删掉 ruleTypeLabels 的 energy_balance → 指名报出；删掉英文词条 → 指名报出', () => {
  const noLabel = app.replace(/\n\s*energy_balance: '[^']+',?/, '\n');
  assert.notStrictEqual(noLabel, app, '反例前提：ruleTypeLabels 里须有 energy_balance');
  assert.ok(uncovered(noLabel, enums, en).some(p => p.startsWith('RuleType.energy_balance ')));
  const zh = labelTable(app, 'ruleTypeLabels').get('rate_spike');
  const noEn = en.split('\n').filter(l => !l.includes(`'${zh}':`) && !l.includes(`"${zh}":`)).join('\n');
  assert.ok(uncovered(app, enums, noEn).some(p => p.includes('rate_spike') && p.includes('缺英文')));
});

test('③ 条件登记也认：经济模块下线时按条件赋值的价值优化任务类型不算漏', () => {
  const table = labelTable(app, 'taskTypeLabels');
  for (const key of ['profit_max', 'energy_min', 'cost_min']) assert.ok(table.has(key), `taskTypeLabels.${key} 条件登记未被识别`);
});

console.log(`v68-z1-enum-label-coverage: ${passed}/3 passed`);
