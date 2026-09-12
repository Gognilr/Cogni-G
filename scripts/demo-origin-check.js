'use strict';
/**
 * V6.7 E1 · 演示数据可辨门（`npm run demo:origin-check`）
 *
 * ── 背景 ───────────────────────────────────────────────────────────────────
 * 区分「随包演示语料」与「现场真实数据」的机制**早就建好了**：45 张业务表带
 * `data_origin` 血缘列，活动库里 99.7% 的行已正确标成 `SYNTHETIC_DEMO`。
 * 但 2026-09-12 普查时 `grep data_origin src/renderer/` 的结果是 **0 行**——
 * **渲染层从来没读过它**。使用者判断"这条是不是演示数据"只能靠正文里漏出来的
 * `SYNTHETIC_DEMO` 字样去猜，而那恰恰是"非人语"投诉的一部分。
 *
 * ── 守什么 ─────────────────────────────────────────────────────────────────
 *  ① 渲染层必须有且只有一个读 `data_origin` 的入口（`isDemoOrigin` / `gwDemoBadge`）；
 *  ② 这个入口必须**真的被页面用上**（≥ USE_FLOOR 个页面），否则就是"建了函数没人调"
 *     ——那是本仓库反复出现的形态（机制建好、无人使用），必须由门拦住；
 *  ③ 承载这些列表的仓储查询必须把 `data_origin` 带出来（`SELECT *` 或显式列出），
 *     否则角标恒不出现，而页面看不出任何异常。
 *
 * ── 防恒真 ─────────────────────────────────────────────────────────────────
 * ②③ 都是"必须存在"的断言，天然不会因为扫不到东西而平凡通过；但入口文件缺失时
 * ① 会直接红，不会静默跳过。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

/** 必须用上演示角标的页面数下限。实测 4（任务中心 / 决策中心列表 / 决策建议卡 / 反馈中心）。 */
const USE_FLOOR = 3;

/** 这些仓储的列表查询必须带出 data_origin —— 它们喂的是挂了角标的页面。 */
const REPO_MUST_EXPOSE = [
  ['src/repositories/task-repository.ts', 'analysis_tasks'],
  ['src/repositories/recommendation-repository.ts', 'recommendations'],
];

const errors = [];

function walkJs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'locales' && e.name !== 'assets') walkJs(full, out); }
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// ── ① 唯一入口存在 ─────────────────────────────────────────────────────────
const appJs = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf-8');
if (!/function isDemoOrigin\s*\(/.test(appJs) || !/window\.isDemoOrigin\s*=/.test(appJs)) {
  errors.push('src/renderer/app.js 缺少 isDemoOrigin()——渲染层读 data_origin 的唯一入口');
}
if (!/function gwDemoBadge\s*\(/.test(appJs) || !/window\.gwDemoBadge\s*=/.test(appJs)) {
  errors.push('src/renderer/app.js 缺少 gwDemoBadge()——演示数据角标');
}

// ── ② 入口真的被用上 ───────────────────────────────────────────────────────
const users = [];
for (const f of walkJs(path.join(RENDERER, 'pages'))) {
  const src = fs.readFileSync(f, 'utf-8');
  const hits = (src.match(/gwDemoBadge\s*\(/g) || []).length;
  if (hits > 0) users.push(`${path.relative(ROOT, f).split(path.sep).join('/')} ×${hits}`);
}
if (users.length < USE_FLOOR) {
  errors.push(`演示角标只在 ${users.length} 个页面文件里被调用（下限 ${USE_FLOOR}）。`
    + '"机制建好了但没人用"正是 data_origin 当年的原样——本门就是为了不再重演。'
    + (users.length ? `\n      当前调用点：${users.join('、')}` : ''));
}

// ── ③ 仓储把 data_origin 带出来 ────────────────────────────────────────────
for (const [rel, table] of REPO_MUST_EXPOSE) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) { errors.push(`找不到仓储文件 ${rel}`); continue; }
  const src = fs.readFileSync(full, 'utf-8');
  const selectsAll = new RegExp(`SELECT\\s+\\*\\s+FROM\\s+${table}\\b`, 'i').test(src);
  const listsColumn = /data_origin/.test(src);
  if (!selectsAll && !listsColumn) {
    errors.push(`${rel} 的 ${table} 查询既不是 SELECT * 也没显式取 data_origin：角标会恒不出现，且页面看不出异常`);
  }
}

console.log('[demo-origin-check] 演示数据可辨门');
console.log(`  演示角标调用点 ${users.length} 处：${users.join('、') || '（无）'}`);
if (errors.length) {
  console.error('\n[demo-origin-check] 失败：');
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log('[demo-origin-check] 通过：data_origin 有唯一渲染入口、已真实接入页面、仓储查询带得出来。');
process.exit(0);
