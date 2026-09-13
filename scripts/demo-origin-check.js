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

// ── ④ 种子写入端：内部标记不得落进人读的「谁做的」列 ───────────────────────
//
// V6.7 H2。实机普查（2026-09-12）：63 个「表.列」/ 95284 行把 `V65_SYNTHETIC_DEMO`
// 写进了人会读的位置，光 `audit_logs.operator_name` 一列就 6680 行——审计中心
// 「操作人」整列显示的都是这个内部标记。演示数据本身没错，错在**内部标记跑到了人读的位置**：
// 区分演示/真实是 `data_origin` 血缘列的职责（本门 ①②③ 已守住它真的接进了 UI）。
//
// 判据只看**写入端**（种子工厂源码），不看库——库里是历史数据，按"开发阶段无生产数据"
// 的永久规则不做回填，重跑种子即可。
const SEED_FACTORY = path.join(ROOT, 'src', 'tools', 'seed-factory', 'service.ts');
/** 人读的「谁做的 / 什么名字」列。这些位置必须写 DEMO_ACTOR，不能写 MARKER。 */
const PERSON_COLUMNS = [
  'operator_name', 'operatorName', 'created_by_name', 'createdByName', 'approved_by_name',
  'owner_expert_name', 'feedback_user', 'locked_by', 'verified_by', 'assessed_by',
  'performed_by', 'performedBy', 'executed_by', 'validated_by', 'changed_by', 'created_by',
  'rule_approved_by_name', 'expert_comment',
];
if (!fs.existsSync(SEED_FACTORY)) {
  errors.push('找不到种子工厂 src/tools/seed-factory/service.ts');
} else {
  const seed = fs.readFileSync(SEED_FACTORY, 'utf-8');
  if (!/const DEMO_ACTOR\s*=/.test(seed)) {
    errors.push('种子工厂缺少 DEMO_ACTOR 常量：人读的「谁做的」列必须与机器键 MARKER 分开');
  }
  const actorUses = (seed.match(/DEMO_ACTOR/g) || []).length;
  if (actorUses < 12) {
    errors.push(`种子工厂只用了 ${actorUses} 处 DEMO_ACTOR（下限 12）——人读列多半还写着内部标记`);
  }
  const leaks = [];
  const lines = seed.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;            // 注释行不算
    for (const col of PERSON_COLUMNS) {
      const re = new RegExp(`\\b${col}\\s*:\\s*MARKER\\b`);
      if (re.test(line)) leaks.push(`service.ts:${i + 1}  ${col}: MARKER  →  应为 DEMO_ACTOR`);
    }
  });
  if (leaks.length) {
    errors.push('种子工厂把内部标记写进了人读的「谁做的」列（界面上会原样显示 V65_SYNTHETIC_DEMO）：');
    for (const x of leaks) errors.push(`    ${x}`);
  }

  // ⑤ **写入端改了、查询端没改**——本轮实测踩过的坑，单独立一条。
  //
  // `imported_by` 既是人读的「导入人」列，又是 8 处 SQL 的过滤键。只把写入端从 MARKER
  // 改成 DEMO_ACTOR、查询端仍按 MARKER 找，结果是整条「导入 → 稳态窗 → 质量评估 → 训练准入」
  // 链一行都查不到，最后炸在一个**看起来毫不相干**的错误上：
  //   「数据等级 未评估 不可通过批准放行正式训练」
  // 判据：这几个既是显示名又是过滤键的列，其 `col=?` 查询点必须绑 DEMO_ACTOR。
  const KEYED_PERSON_COLUMNS = ['imported_by', 'feedback_user', 'owner_expert_name', 'created_by'];
  const stale = [];
  // 只认**单参数 markRows 调用**：SQL 里恰好一个 `?`，那唯一的绑定值必须是 DEMO_ACTOR。
  // 多参数绑定（markRows(sql, MARKER, DEMO_ACTOR)）靠正则分不清哪个 ? 配哪个值，不在本判据内，
  // 宁可少管也不误报——但也绝不能写成恒真：下方 seedMarkRowsSeen 会为 0 时报错。
  let seedMarkRowsSeen = 0;
  const MARK_ROWS = /markRows\(\s*db\s*,\s*'[^']*'\s*,\s*([`'])([\s\S]*?)\1\s*,\s*([^;]*?)\);/g;
  let call;
  while ((call = MARK_ROWS.exec(seed))) {
    const sql = call[2];
    const args = call[3].trim();
    if (!KEYED_PERSON_COLUMNS.some((c) => sql.includes(`${c}=?`))) continue;
    seedMarkRowsSeen += 1;
    if ((sql.match(/\?/g) || []).length !== 1) continue;      // 多参数绑定不在本判据内
    if (args !== 'DEMO_ACTOR') {
      stale.push(`markRows(… ${sql.replace(/\s+/g, ' ').slice(0, 70)} …) 绑的是 ${args}，应为 DEMO_ACTOR`);
    }
  }
  if (seedMarkRowsSeen === 0) {
    errors.push('没有在种子工厂里找到任何按「人读兼过滤键」列打标的 markRows 调用——本判据此刻是恒真的，解析很可能已失效');
  }
  if (stale.length) {
    errors.push('种子工厂里这些列的**写入端已改人读名、查询端还按内部标记找**（会让整条链查不到行，且报错点与真因无关）：');
    for (const x of stale) errors.push(`    ${x}`);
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
