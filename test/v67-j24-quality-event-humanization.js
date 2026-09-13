'use strict';

/*
 * V6.7 J23 / J24 / J25 · 质量例外与稳态样本的人语与刷新门
 *  （TC67-J24-QUALITY-EVENT-HUMANIZATION）
 *
 * ── 现场（首客真机）────────────────────────────────────────────────────────
 * J24　「处理质量例外」抽屉实测 200 行里：严重度列直接上屏 `major` / `minor` 两个英文码
 *      （HumanLabels 的 severity 枚举只登记了 critical/high/medium/low/info，
 *      而数据质量事件用的是 critical/major/minor/info——**两套取值域，只登记了一套**）；
 *      例外类型列上屏 `calibration_unknown`（全库 262 条例外里它占 145 条，是最多的一类）。
 * J23　稳态样本页的「批次」下拉换了不刷新列表：导入任意新回执后，默认选中的是最新那份
 *      （往往是刚导的化验/交接文件、零稳态窗），已识别出的候选窗从界面上消失；
 *      选回原批次**仍然是空的**，只能重新识别——而重新识别会作废旧候选窗、重建新 ID，
 *      此前绑定该窗的训练候选与专家批准随之作废。
 * J25　识别完成的提示里关键字段直接给 `fcc_regen_dense_temp` 这类 field_code。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 质量门**可能产出的每一个事件类型**都要有中文名（取值域从服务源码取，不在门里另抄）；
 * ② 质量门**可能产出的每一个严重度**都要有中文名；
 * ③ 批次下拉必须绑定刷新，且刷新复用同一份加载逻辑（不另写一份）；
 * ④ 字段上屏走中文名，字典未命中才退回编码（绝不显示空白）。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const gateSource = fs.readFileSync(path.join(root, 'src', 'services', 'data-quality-gate-service.ts'), 'utf8');
const pageSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
const labelsSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'human-labels.js'), 'utf8');

let passed = 0;
const ok = () => { passed += 1; };

// ── ① 事件类型：取值域来自质量门服务本身 ────────────────────────────────────
const eventTypes = [...new Set([...gateSource.matchAll(/eventType:\s*'([a-z0-9_]+)'/g)].map(m => m[1]))].sort();
assert(eventTypes.length >= 15,
  `只从质量门解析出 ${eventTypes.length} 个事件类型（应 >=15），本段会变成恒真断言`);
const labelBlockStart = pageSource.indexOf('_DG_Q_EVENT_LABELS');
const labelBlockEnd = pageSource.indexOf('function _dgQEventLabel');
assert(labelBlockStart > 0 && labelBlockEnd > labelBlockStart, '找不到质量例外类型的人语表');
const labelBlock = pageSource.slice(labelBlockStart, labelBlockEnd);
const missingTypes = eventTypes.filter(type => !new RegExp(`(^|[^a-z_])${type}\\s*:`).test(labelBlock));
assert.deepStrictEqual(missingTypes, [],
  `质量例外类型缺中文名，界面会直接上屏英文码：${missingTypes.join('、')}`);
ok();

// ── ② 严重度：同样以服务的取值域为准 ────────────────────────────────────────
const severities = [...new Set([...gateSource.matchAll(/severity:\s*'([a-z]+)'/g)].map(m => m[1]))].sort();
assert(severities.length >= 3,
  `只解析出 ${severities.length} 个严重度取值（应 >=3），本段会变成恒真断言`);
const severityBlock = /severity:\s*\{([\s\S]*?)\}/.exec(labelsSource);
assert(severityBlock, 'human-labels.js 必须登记 severity 枚举');
const missingSeverities = severities.filter(
  value => !new RegExp(`${value}\\s*:\\s*['"][^'"]*[\\u4e00-\\u9fff][^'"]*['"]`).test(severityBlock[1]));
assert.deepStrictEqual(missingSeverities, [],
  `质量事件严重度缺中文名：${missingSeverities.join('、')}（数据质量域用的是 critical/major/minor/info，与安全告警域不是同一套）`);
ok();

// ── ③ 批次下拉必须绑定刷新，且复用同一份加载逻辑 ────────────────────────────
const selectHtml = /<select id="dgSteadyBatch"[^>]*/.exec(pageSource);
assert(selectHtml, '找不到稳态样本页的批次下拉');
const changeAction = /gwAction\.on\('change',\s*'([a-zA-Z.]+)'\)/.exec(selectHtml[0]);
assert(changeAction, '批次下拉没有绑定 change 动作——换批次后列表不会刷新');
const actionName = changeAction[1];
const registered = new RegExp(`'${actionName.replace('.', '\\.')}':\\s*function`).test(pageSource);
assert(registered, `动作 ${actionName} 没有注册，点了等于没点（K8/J6 同型的"静默失效"）`);
assert(/window\.dgReloadWindows = function/.test(pageSource) && /_dgLoadWindows\(\);/.test(pageSource),
  '刷新入口必须复用既有的 _dgLoadWindows，不得另写一份加载逻辑');
ok();

// ── ④ 字段上屏走中文名 ──────────────────────────────────────────────────────
{
  const start = pageSource.indexOf('function _dgFieldLabel(');
  assert(start > 0, '必须有 field_code → 中文名的映射函数');
  const end = pageSource.indexOf('\n}', start);
  const sandbox = { _dgDictFields: [{ field_code: 'fcc_rxn_temp', field_name: '反应温度' }] };
  vm.createContext(sandbox);
  vm.runInContext(pageSource.slice(start, end + 2) + '\nthis.__fn = _dgFieldLabel;', sandbox);
  assert.strictEqual(sandbox.__fn('fcc_rxn_temp'), '反应温度', '字典里有中文名时必须显示中文名');
  assert.strictEqual(sandbox.__fn('fcc_unknown_field'), 'fcc_unknown_field',
    '字典没有时原样返回编码，绝不显示空白');
  assert(/keyFields \|\| \[\]\)\.map\(_dgFieldLabel\)/.test(pageSource),
    '识别完成提示里的关键字段必须走中文名映射');
}
ok();

console.log(`v67-j24-quality-event-humanization: ${passed}/4 passed`);
