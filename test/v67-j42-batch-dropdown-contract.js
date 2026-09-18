'use strict';
/**
 * V6.7 J42 · 调用方传给 IPC 的参数形状必须与服务端 schema 对得上，对不上要**看得见**。
 *
 * 缺陷背景（2026-09-17 走任务分析链时撞到）：业务职责授权弹层里的「生产批次」下拉恒空。
 * 根因是调用处写成 `window.api.batchLineage.list({ limit: 200 })`，
 * 而 `batchLineage:list` 的 schema 是 `z.string().trim().max(64).optional()`（工艺码）⇒
 * 服务端一律回「参数 不合法」；调用处又 `.catch(() => null)`、非 ok 当空数组 ⇒
 * **下拉恒空且不报错**。后果：PRODUCTION_BATCH 这一类职责（建分析任务冻结权威证据快照要的那条）
 * 在界面上根本授不出去——与 J37/J38 同一条链上的第三处。
 *
 * 判据守两件事：① 参数形状与 schema 一致；② 读取失败必须在界面上说出来，不许静默空列表。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const settings = read('src', 'renderer', 'pages', 'page-settings.js');
const monitor = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
const ipc = read('src', 'main', 'ipc', 'batch-lineage.ts');

let passed = 0;
const ok = () => { passed += 1; };

// ── ① 服务端 schema 就是"可选的工艺码字符串"（判据从服务端现读，门自己不抄）──
const handlerAt = ipc.indexOf("ipcMain.handle('batchLineage:list'");
assert.ok(handlerAt > 0, 'batchLineage:list handler 必须在');
const handlerBody = ipc.slice(handlerAt, handlerAt + 400);
assert.ok(handlerBody.includes('z.string()') && handlerBody.includes('optional()'),
  'batchLineage:list 的入参 schema 应是可选字符串（工艺码）；schema 改了这道门要一起改');
ok();

// ── ② 两处调用方都不得再传对象字面量 ────────────────────────────────────────
for (const [label, src] of [['设置页职责授权', settings], ['模型门预测台账', monitor]]) {
  const bad = src.indexOf('batchLineage.list({');
  assert.strictEqual(bad, -1,
    `${label}不得给 batchLineage.list 传对象——服务端要的是工艺码字符串，传对象会被判「参数 不合法」，`
    + '而调用处把失败当成空列表，于是下拉恒空还不报错');
  ok();
}

// ── ③ 读取失败必须在界面上说出来（静默空列表正是这次没人发现的原因）─────────
const dutyAt = settings.indexOf('_renderGovernanceDutyBlock');
assert.ok(dutyAt > 0, '职责授权块必须在');
const dutyBlock = settings.slice(dutyAt, dutyAt + 6000);
assert.ok(dutyBlock.includes('batchListFailed'),
  '职责授权块必须区分"读取失败"和"确实没有批次"');
assert.ok(dutyBlock.includes('生产批次读取失败：'),
  '读取失败必须在弹层里明说，不许只留一个空下拉');
assert.ok(dutyBlock.includes('当前没有可授权的生产批次'),
  '确实没有批次时也要给一句话，告诉人下一步去哪做');
ok();

console.log(`v67-j42-batch-dropdown-contract: ${passed}/4 passed`);
