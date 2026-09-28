#!/usr/bin/env node
/**
 * 经济模块保鲜链（V6.5 E1 / T1-5）· `npm run verify:econ`
 *
 * 方案：`docs/经济模块暂时下线方案.md` §1 判断一、§5 T1-5、§9 裁定②。
 *
 * ── 为什么必须存在 ────────────────────────────────────────────────────────────
 * 经济代码下线后仍留在仓库、仍在 `tsc` 编译范围内（判断一）。但「编译得过」只保证
 * 类型没漂，不保证**跑得通**：字段字典、任务事实表、ML 契约变了，经济逻辑会在运行
 * 期烂掉而没有任何门发现。本链就是那条低频保鲜链——
 *
 *   **发版前必跑**（负责人 2026-09-06 裁定②）。不跑就等于把「暂时下线」做成慢性删除。
 *
 * ── 怎么跑 ──────────────────────────────────────────────────────────────────
 * 全程以**经济打开态**（COGNIG_ECONOMICS=on）执行，跑的是主链**同一份产物**：
 *   ① `tsc` 保鲜编译（接口漂移即红）
 *   ② 主回归全量（run-tests.js）——打开态下经济域会真的执行（5 个整域跳过 +
 *      S83/SGX-7 两处 assessEcon 真实数值，见 test/run-tests.js 顶部注释）；同时复证
 *      「同一份产物在打开态下整体仍然成立」，不只是经济那几段
 *   ③ 主链已摘出的经济专项门与影子契约门
 *   ④ 经济访问控制门
 *
 * 不走 npm 包装器：直接 spawn `node` / `electron` 可执行文件。
 * （教训：hook/脚本里调 npm 在 Windows 上可能解析到 WSL 的 bash。）
 *
 * 退出码：任一子门非 0 即以该码退出；全绿退 0。收据打印每个子门的真实退出码。
 */
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const { ECONOMICS_ENV_VAR } = require('../dist/shared/economics-flag');

const ROOT = path.resolve(__dirname, '..');
const electronBinary = require('electron');
const tscBinary = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/** 经济保鲜链的全部子门。命令一律用绝对/仓库内路径，不经 shell。 */
const STEPS = [
  { name: 'tsc（经济代码保鲜编译）', bin: process.execPath, args: [tscBinary] },
  { name: '主回归全量（打开态含 7 处经济条件执行点）', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'run-tests.js')] },
  { name: 'J2 批次经济核算', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v60-j2-batch-accounting.js')] },
  { name: 'J3 经济可追溯', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v60-j3-economic-traceability.js')] },
  { name: 'J4 盈亏平衡采购价', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v60-j4-break-even-purchase-price.js')] },
  { name: 'J5 经济黄金对照', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v60-j5-economic-golden.js')] },
  { name: 'B2 成本维度移除', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v64-b2-cost-dimension-removal.js')] },
  { name: 'R40 经济数量口径', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v65-r40-economic-quantity.js')] },
  { name: 'S11 经济审计', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v65-s11-economic-audit.js')] },
  // Z1 孤儿门普查：I7 自 V6.2 起从未接链，期间同毫秒写入按随机 run_id 排序的缺陷无人发现。
  { name: 'I7 经济结果分层与动作包', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v62-i7-action.js')] },
  { name: 'S2D1 经济访问控制', bin: electronBinary, args: ['--no-sandbox', path.join(ROOT, 'test', 'v57-s2d1-econ-access.js')] },
  { name: 'R4 经济诚实性静态门', bin: process.execPath, args: [path.join(ROOT, 'test', 'v56-r4-honest-econ-static.js')] },
  { name: 'Q1 经济基础契约', bin: process.execPath, args: [path.join(ROOT, 'test', 'v63-q1-economic-foundations-contract.js')] },
  { name: 'Q1 What-if 经济放大契约', bin: process.execPath, args: [path.join(ROOT, 'test', 'v63-q1-whatif-economic-scale-contract.js')] },
  { name: 'Q1 经济表达式规则契约', bin: process.execPath, args: [path.join(ROOT, 'test', 'v63-q1-economic-expression-rules-contract.js')] },
  { name: 'Q1 E2 经济维度契约', bin: process.execPath, args: [path.join(ROOT, 'test', 'v63-q1-e2-economic-dimension-contract.js')] },
  { name: 'Q1 J1 v52 经济迁移契约', bin: process.execPath, args: [path.join(ROOT, 'test', 'v63-q1-j1-v52-economic-migration-contract.js')] },
  // 下面两个不是经济专项门，但各含一段只在经济打开态才存在的域：
  // R3 的「账套系数」直改域、UI 冒烟的经济核算与经济中心页。关闭态下它们在主链上
  // 按产品既定形态跳过，这条链负责把这两段真正跑一遍。
  { name: 'R3 高风险直改（含账套系数域）', bin: process.execPath, args: [path.join(ROOT, 'test', 'v64-r3-highrisk-direct.js')] },
  { name: 'UI 冒烟（含经济核算与经济中心页）', bin: process.execPath, args: [path.join(ROOT, 'test', 'ui-smoke.js')] },
];

const env = { ...process.env, [ECONOMICS_ENV_VAR]: 'on' };
const receipts = [];
let firstFailure = 0;

for (const step of STEPS) {
  console.log(`\n[verify:econ] ▶ ${step.name}`);
  const result = spawnSync(step.bin, step.args, { cwd: ROOT, env, stdio: 'inherit' });
  const code = result.status === null ? (result.error ? 1 : 1) : result.status;
  if (result.error) console.error(`[verify:econ] spawn 失败：${result.error.message}`);
  receipts.push({ name: step.name, code });
  if (code !== 0 && firstFailure === 0) firstFailure = code;
  // 保鲜链要给出完整体检报告：不在第一处失败就停，全部跑完再退。
}

console.log('\n[verify:econ] ── 保鲜链收据（经济开关：on）──────────────────────');
for (const r of receipts) console.log(`  ${r.code === 0 ? '✓' : '✗'} exit ${r.code}  ${r.name}`);
console.log(`[verify:econ] 结论：${firstFailure === 0 ? '经济模块在打开态仍然完整（全部子门 exit 0）' : `有子门失败，首个失败退出码 ${firstFailure}`}`);
process.exit(firstFailure);
