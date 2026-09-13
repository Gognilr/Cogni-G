'use strict';
/**
 * TC67-K1-SECURITY-PROFILE · 安全档位（二次验证强度）契约门
 *
 * ── 这道门守什么 ───────────────────────────────────────────────────────────
 * V6.7 K1 把"每次高危写操作都要再输一次密码"改成了"登录即授权 + 最小保留集"。
 * 这是一次**安全边界的放松**，必须同时盯住三个方向：
 *
 *   · 放松得够不够——日常写操作必须真的不再索要密码，否则改了等于没改；
 *   · 放松得过不过头——保留集在任何档位下都必须仍要二次验证，且不可被设置项放开；
 *   · **放松的位置对不对**——只能放在"签发端"（免密拿真令牌），
 *     绝不能放在"校验端"（`verify()` 直接放行）。
 *
 * ── 第三条为什么最要紧 ─────────────────────────────────────────────────────
 * 初版就栽在这里：曾在 `CapabilityManager.verify()` 里直接
 * `if (!isStepUpRequired(op)) return;`，密码框确实不弹了，但**整套令牌语义
 * ——一次性消费、防重放、actor 绑定——在宽松档位下被全部旁路**，
 * 远超"少输一次密码"这一个诉求；`p0a-rule-governance` 等 P0 测试里几十处
 * 「错令牌拒绝／重放拒绝／跨用户拒绝」的断言也会随之集体失效。
 *
 * 现行做法是**免密签发**：档位只作用于 `auth:requestCapability`，
 * 该 op 无需再输密码即可拿到一枚**真令牌**，而 `verify()` 一字未改。
 * 本门因此专门有一条断言盯着 `verify()` 不许再被"优化"成按档位放行。
 *
 * ── 一条纪律 ───────────────────────────────────────────────────────────────
 * 本档位**只影响"要不要再输一次密码"，不影响审计**。所有操作照常写 `audit_logs`
 * （免密签发另有独立动作码 `capability_auto_granted`）。若将来有人用"反正有审计"
 * 当理由去删保留集，那是两回事：审计是事后可查，保留集是事前拦误操作与数据出站。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', gray: '\x1b[90m' };
const failures = [];
let checks = 0;
function ok(m) { checks++; console.log(`  ${C.green}✓${C.reset} ${C.gray}${m}${C.reset}`); }
function bad(m) { checks++; failures.push(m); console.log(`  ${C.red}✗ ${m}${C.reset}`); }
function assert(c, m) { c ? ok(m) : bad(m); }

const mod = require(path.join(ROOT, 'dist', 'main', 'ipc-capabilities'));
const {
  capabilityManager, HIGH_RISK_OPS, ALWAYS_STEP_UP_OPS,
  bindSecurityProfileResolver, isStepUpRequired, DEFAULT_SECURITY_PROFILE,
  SECURITY_PROFILE_SETTING_KEY,
} = mod;

console.log(`${C.bold}TC67-K1-SECURITY-PROFILE · 安全档位契约${C.reset}`);

// ── 1. 默认档位必须是宽松档 ────────────────────────────────────────────────
// 默认值决定 99% 用户的体验；若默认是 controlled，这次改造对真实用户等于没发生。
assert(DEFAULT_SECURITY_PROFILE === 'single_user',
  `K1-1 默认档位必须是 single_user（实测 ${DEFAULT_SECURITY_PROFILE}）`);
assert(typeof SECURITY_PROFILE_SETTING_KEY === 'string' && SECURITY_PROFILE_SETTING_KEY.length > 0,
  'K1-2 档位设置键名已导出（设置页与注入端共用同一常量，避免两处写死字符串）');

// ── 2. 保留集的每一条都必须是真实存在的高危 op ──────────────────────────────
// 写错一个字母，这条保留就永远不会命中——形同虚设且无人察觉。
{
  const bogus = [...ALWAYS_STEP_UP_OPS].filter((op) => !HIGH_RISK_OPS.has(op));
  assert(bogus.length === 0,
    `K1-3 保留集内的 op 必须都存在于 HIGH_RISK_OPS（不存在的：${bogus.join(', ') || '无'}）`);
  assert(ALWAYS_STEP_UP_OPS.size >= 10,
    `K1-4 保留集规模合理（实测 ${ALWAYS_STEP_UP_OPS.size} 条，过少说明放开过头）`);
}

// ── 3. 回归钉：三类关键项逐条钉死 ───────────────────────────────────────────
{
  const nails = [
    ['setting.clearDatabase', '一键清库'],
    ['backup:restore', '恢复备份＝整库被覆盖'],
    ['backup:setPassword', '改了就解不开所有既有备份'],
    ['sandbox.wipe', '清空整个沙箱目录'],
    ['graph.reset', '重置为内置图谱，抹掉自建拓扑'],
    ['datadir.change', '整棵数据目录搬盘并重启'],
    ['task:deleteWithCascade', '级联删除'],
    ['demo.manage', '按标记批量删演示行'],
    ['model:callExternalModel', '把工艺数据发往云端模型'],
    ['cdp:export', '导出离线数据包'],
    ['desensitization:restore', '还原脱敏＝暴露原始敏感值'],
    ['audit:deleteDesensitizationRule', '删脱敏规则＝此后外发不再脱敏'],
    ['setting.setSuperDevPassword', '超级开发者密码'],
    ['runtime.switchMode', '切换运行模式'],
  ];
  const missing = nails.filter(([op]) => !ALWAYS_STEP_UP_OPS.has(op));
  assert(missing.length === 0,
    `K1-5 三类关键项必须在保留集内（缺失：${missing.map(([o, w]) => `${o}（${w}）`).join('；') || '无'}）`);
}

// ── 4. isStepUpRequired 的档位语义 ─────────────────────────────────────────
bindSecurityProfileResolver(() => 'single_user');
{
  const leaked = [...ALWAYS_STEP_UP_OPS].filter((op) => isStepUpRequired(op) !== true);
  assert(leaked.length === 0,
    `K1-6 single_user 下保留集仍要求二次验证（被放开的：${leaked.join(', ') || '无'}）`);

  const daily = [
    'rule.expression.edit', 'industrialLimits.edit', 'prompt.activate',
    'model.activate', 'pack.import', 'historian.import', 'graph.edit',
    'setting.setMultiple', 'settings.control.admin', 'config.changeset.apply',
    'scaleup.edit', 'econ.edit', 'task:delete',
  ].filter((op) => HIGH_RISK_OPS.has(op));
  assert(daily.length >= 10, `K1-7 日常写操作样本取到 ${daily.length} 个（样本过少则下条断言无意义）`);
  const stillAsking = daily.filter((op) => isStepUpRequired(op) !== false);
  assert(stillAsking.length === 0,
    `K1-8 single_user 下日常写操作免二次验证（仍被要求的：${stillAsking.join(', ') || '无'}）`);
}

bindSecurityProfileResolver(() => 'controlled');
{
  const sample = ['rule.expression.edit', 'historian.import', 'pack.import', 'graph.edit', 'task:delete']
    .filter((op) => HIGH_RISK_OPS.has(op));
  const passed = sample.filter((op) => isStepUpRequired(op) !== true);
  assert(passed.length === 0,
    `K1-9 controlled 下全部高危 op 恢复要求二次验证（被放开的：${passed.join(', ') || '无'}）`);
}

// 设置只能更严，不能更松：非法档位值与读取抛错都必须落回默认档。
bindSecurityProfileResolver(() => 'totally_open');
assert([...ALWAYS_STEP_UP_OPS].every((op) => isStepUpRequired(op) === true),
  'K1-10 非法档位值不得放开保留集');
bindSecurityProfileResolver(() => { throw new Error('设置读取失败'); });
assert(isStepUpRequired('setting.clearDatabase') === true,
  'K1-11 档位读取抛错时对保留集仍为 true（fail-safe 方向正确）');

// ── 5. 🔴 校验端必须与档位无关（防止旁路被重新引入）────────────────────────
// 这是初版栽过的坑：在 verify() 里按档位放行会把一次性消费/防重放/actor 绑定一起旁路。
bindSecurityProfileResolver(() => 'single_user');
{
  let threw = false;
  try { capabilityManager.verify('', 'historian.import', { reusable: false }); }
  catch (e) { threw = true; }
  assert(threw,
    'K1-12 🔴 即便在 single_user 档位，verify() 对空令牌**仍须抛错**——'
    + '档位只能作用于签发端，绝不能在校验端旁路令牌语义（一次性/防重放/actor 绑定）');

  const src = fs.readFileSync(path.join(ROOT, 'src/main/ipc-capabilities.ts'), 'utf8');
  const vf = /verify\(token: string, op: string, opts\?[\s\S]*?\n  \}/.exec(src);
  assert(!!vf, 'K1-13 能定位 verify() 实现（定位不到说明结构变了，需重写本门）');
  if (vf) {
    // ⚠ 必须**先剥掉注释行**再判。verify() 的注释里如实记录了"初版曾这样写"的反面教材，
    //   若直接全文匹配，这段解释性文字会把门自己打红（本门写成时就踩了一次）。
    const code = vf[0].split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert(!/if \(!isStepUpRequired\(op\)\)\s*return/.test(code),
      'K1-14 verify() 的**可执行代码**中不得出现按档位提前 return（该写法会旁路整套令牌语义）');
  }
}

// ── 6. 免密签发链路完整 ────────────────────────────────────────────────────
{
  const authIpc = fs.readFileSync(path.join(ROOT, 'src/main/ipc/auth.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src/main/preload.ts'), 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'src/main/ipc-auth-gate.ts'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'src/renderer/app.js'), 'utf8');

  assert(/ipcMain\.handle\('auth:isStepUpRequired'/.test(authIpc),
    'K1-15 后端提供 auth:isStepUpRequired 查询通道');
  assert(/'auth:isStepUpRequired'/.test(gate), 'K1-16 该通道已登记进认证门白名单');
  assert(/isStepUpRequired:\s*\(op: string\)/.test(preload), 'K1-17 preload 暴露 isStepUpRequired');

  // 免密签发必须在**管理员限定判定之后**，否则等于顺带绕过 admin-only 约束。
  const adminIdx = authIpc.indexOf('ADMIN_ONLY_CAPABILITY_OPS.has(op)');
  const autoIdx = authIpc.indexOf('capability_auto_granted');
  assert(adminIdx > 0 && autoIdx > adminIdx,
    'K1-18 免密签发位于管理员限定判定之后（不得顺带绕过 admin-only）');
  assert(/action_code: 'capability_auto_granted'/.test(authIpc),
    'K1-19 免密签发写独立审计动作码（可事后区分"自动授予"与"输密码换取"）');

  const fn = /async function requestCapabilityToken\(op, hint\) \{([\s\S]*?)return new Promise/.exec(appJs);
  assert(!!fn, 'K1-20 能定位前端唯一入口 requestCapabilityToken');
  if (fn) {
    assert(/isStepUpRequired\(op\)/.test(fn[1]),
      'K1-21 弹框之前先查询后端——否则后端放行了前端照样弹，改造对用户完全无感');
    assert(/requestCapability\(''/.test(fn[1]) && /granted\.data\.token/.test(fn[1]),
      'K1-22 免验证时走免密签发拿**真令牌**（而非返回假令牌放行，那会旁路 verify 的保护）');
  }
}

bindSecurityProfileResolver(() => DEFAULT_SECURITY_PROFILE);

console.log('\n' + '='.repeat(72));
if (failures.length) {
  console.log(`${C.red}${C.bold}TC67-K1-SECURITY-PROFILE 失败：${failures.length} / ${checks} 项${C.reset}`);
  failures.forEach((f, i) => console.log(`  ${C.red}${i + 1}. ${f}${C.reset}`));
  process.exit(1);
}
console.log(`${C.green}${C.bold}TC67-K1-SECURITY-PROFILE 通过：${checks} / ${checks} 项${C.reset}`);
process.exit(0);
