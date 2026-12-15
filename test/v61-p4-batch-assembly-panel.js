/* V6.1 P4：生产批次组装面板——确认前必检、阻断项人语渲染、乐观并发与角色隐藏写入口。
 * 规格：docs/V6.1/PLAN-导入流水线与生产批次闭环.md 6.3、6.4。node 静态契约测试，参照
 * test/v61-p3-exception-drawer.js：只做源码字符串断言，不依赖 DB/Electron 运行时。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const panelPath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-batch-assembly.js');
const panel = fs.readFileSync(panelPath, 'utf8');
// 注意：index.html 的脚本加载顺序由协调者接线（本任务禁止改动 index.html），
// 此处不对 index.html 做断言，只在交付报告里给出建议插入位置。

// 可执行逻辑：剔除整行注释，避免"注释里提到了"被当成"代码里实现了"。
function executable(src) {
  return src.split('\n').filter(line => line.trim().indexOf('//') !== 0).join('\n');
}
const code = executable(panel);

// ── ① 确认前必须先调 preflightConfirm ───────────────────────────────────
assert(/batchAssembly\.preflightConfirm\s*\(/.test(code), '必须调用 batchAssembly.preflightConfirm 做只读预检');
assert(/_preflight\s*=/.test(code), '预检结果必须缓存，供渲染与确认前置校验复用');
// 确认动作必须在提交前校验 _preflight.ok，而不是无条件放行。
// ⚠ 跨行锚点必须写 `\r?\n`：仓库 `core.autocrlf=true`，Windows 上 checkout 出来的源码是 CRLF，
//   写死 `\n` 会让 `\},\n` 这种"闭合括号紧跟下一行"的锚点**恒假**——门于是恒红，
//   且报的是「必须存在 ba.confirm 动作处理器」，把人引向源码而不是正则。
const confirmActionMatch = code.match(/'ba\.confirm':\s*function[\s\S]*?\r?\n\s*\},\r?\n\s*\}\);/);
assert(confirmActionMatch, '必须存在 ba.confirm 动作处理器');
assert(/_preflight\s*\|\|\s*!_preflight\.ok/.test(confirmActionMatch[0]), 'ba.confirm 必须先校验 preflight.ok 才允许提交，不能跳过预检直接确认');

// ── ② 有阻断项时确认入口 disabled ───────────────────────────────────────
assert(/canConfirm\s*=\s*isAdminRole\(\)\s*&&\s*pf\s*&&\s*pf\.ok\s*&&\s*!_busy/.test(code),
  '确认按钮的可用性必须同时要求管理员、预检通过(pf.ok)且非请求中');
assert(/canConfirm\s*\?\s*''\s*:\s*'\s*disabled'/.test(code), '预检未通过时必须给确认按钮加 disabled 属性');

// ── ③ 写操作均传 token 且有请求中锁 ─────────────────────────────────────
const WRITE_ACTIONS = ['ba.addMaterial', 'ba.removeMaterial', 'ba.submitConfidence', 'ba.bindLab', 'ba.bindProduct', 'ba.confirm'];
/**
 * 取某个动作处理器的**整段函数体**，而不是"从键名往后数 N 个字符"。
 *
 * V6.7 J44 之后，几个写动作把表单读取提到了 `_withLock(` 之前（必须如此：加锁会重绘，
 * 重绘会清空用户刚选的值），处理器因此变长，原先写死的 400/1500 字符窗口把
 * `ba.submitConfidence` 判成"没包在锁里"——**那是窗口不够长，不是锁没了**。
 * 按处理器边界切片后，这两条断言守的仍是同一件事：每个写动作都有并发锁、都取令牌。
 */
function actionBody(action) {
  const key = "'" + action + "':";
  const at = code.indexOf(key);
  assert(at >= 0, `找不到动作处理器 ${action}`);
  const rest = code.slice(at + key.length);
  const next = rest.search(/\n {4}'[a-z]+\.[A-Za-z]+':/);
  return next >= 0 ? rest.slice(0, next) : rest;
}
for (const action of WRITE_ACTIONS) {
  assert(/_withLock\s*\(/.test(actionBody(action)), `写操作 ${action} 必须包在 _withLock 请求中锁内`);
}
for (const action of WRITE_ACTIONS) {
  assert(/_requestToken\(\)/.test(actionBody(action)), `写操作 ${action} 必须调用 _requestToken() 取得 capability token`);
}
assert(/graph\.edit/.test(code), '写操作必须请求 graph.edit capability token（与后端 authorize() 一致）');
assert(/var _busy = false/.test(code) && /_withLock/.test(code), '必须存在集中式请求中锁 _busy/_withLock');
assert(/if\s*\(_busy\)\s*return/.test(code), '_withLock 必须在已有请求进行中时直接短路，不允许并发重入');

// ── ④ updateDraft 真的传了 expectedUpdatedAt ────────────────────────────
const updateDraftCalls = code.match(/updateDraft\(\{[\s\S]{0,300}?\}, token\)/g) || [];
assert(updateDraftCalls.length >= 4, '应有多处 updateDraft 调用（原料批增删、置信度、化验、产品批）');
for (const call of updateDraftCalls) {
  assert(/expectedUpdatedAt\s*:\s*_card\.batch\.updated_at/.test(call), 'updateDraft 调用必须传 expectedUpdatedAt=_card.batch.updated_at：' + call.slice(0, 80));
}
// STALE 冲突不得静默重试/覆盖：只提示并重新读取，不重发原请求。
assert(/BATCH_ASSEMBLY_STALE/.test(code), '必须识别后端返回的 BATCH_ASSEMBLY_STALE 并发冲突码');
assert(/该草稿已被他人修改，请刷新后重试/.test(code), 'STALE 冲突必须提示人语刷新说明');
assert(!/BATCH_ASSEMBLY_STALE[\s\S]{0,200}updateDraft\(/.test(code), 'STALE 冲突分支不得原地重新调用 updateDraft（禁止静默重试）');

// ── ⑤ missing[] 被逐条渲染而非 JSON.stringify ───────────────────────────
assert(!/JSON\.stringify\(\s*(pf\.missing|missing|r\.missing|_preflight\.missing)/.test(code),
  '禁止把 missing[] 整体 JSON.stringify 展示给用户');
assert(/pf\.missing\.map\s*\(\s*function\s*\(m\)/.test(code), '必须逐条 map 渲染 missing[]，而非整体拼接');
assert(/m\.reason/.test(code) && /m\.action/.test(code), '每条阻断项必须展示 reason 与 action（去哪一步补）');

// ── ⑥ 非管理员不显示写入口 ───────────────────────────────────────────────
assert(/function isAdminRole/.test(code), '必须有集中式角色判定 isAdminRole()');
// 每个写表单/按钮的组装函数必须先判 isAdminRole()，不满足则不产出可写 HTML。
assert(/isAdminRole\(\)\s*&&\s*!_card\.batch\.locked_at\s*\)\s*\?/.test(code) ||
  /\(isAdminRole\(\)\s*&&\s*!_card\.batch\.locked_at\)/.test(code),
  '写表单必须以 isAdminRole() && 未锁定 为前提条件才渲染');
assert(/确认生产批次需要管理员权限，请联系管理员处理/.test(code), '非管理员必须看到角色受限说明而非报错后才知道');
for (const action of ['ba.addMaterial', 'ba.removeMaterial', 'ba.submitConfidence', 'ba.bindLab', 'ba.bindProduct', 'ba.confirm']) {
  const re = new RegExp(`'${action.replace('.', '\\.')}':\\s*function[\\s\\S]{0,200}?if\\s*\\(!isAdminRole\\(\\)\\)\\s*return`);
  assert(re.test(code), `写动作 ${action} 处理器内部也必须再次校验 isAdminRole()，防御性双重把关`);
}

// ── ⑦ 无内联 handler、动态内容经 escapeHtml ─────────────────────────────
assert(!/onclick\s*=/i.test(panel), '禁止内联 onclick，事件一律走 action registry');
assert(/gwRegisterActions\s*\(/.test(code), '必须通过 gwRegisterActions 注册动作');
assert(/gwAction\(/.test(code), '按钮必须用 gwAction 绑定');
// 抽样：材料行/化验行/例外行的关键动态字段必须经 escapeHtml 包裹后再拼接。
const rawInterpolations = panel.match(/'\s*\+\s*(?!escapeHtml)[A-Za-z_$][\w$.]*\s*\+\s*'/g) || [];
// 这些变量本身是"已由 escapeHtml 转义的碎片再拼装"的组合 HTML（如整段 <table>/<ul> 或按钮组），
// 不是原始动态值直接落地；真正的动态值（字段名、ID、状态文案等）在组装它们之前都单独过 escapeHtml。
const ALLOWED_COMPOSED_VARS = new Set([
  'removeBtn', 'table', 'addForm', 'editForm', 'bindForm', 'labTable', 'eventsHtml',
  'missingHtml', 'refreshBtn', 'confirmBtn', 'picker', 'body', 'lockedBadge', 'rows',
  'labRows', 'eventRows',
]);
const unexpectedRaw = rawInterpolations.filter(s => {
  const varName = s.replace(/^'\s*\+\s*/, '').replace(/\s*\+\s*'$/, '');
  return !ALLOWED_COMPOSED_VARS.has(varName);
});
assert.strictEqual(unexpectedRaw.length, 0,
  '动态内容必须经 escapeHtml 后再拼接，发现未转义插值：' + unexpectedRaw.join(' | '));

// ── ⑧ 不存在"强制确认/忽略阻断"绕过入口 ─────────────────────────────────
assert(!/force\s*[:=]\s*true/i.test(code), '不得存在 force=true 之类强制绕过标记');
assert(!/ignoreMissing|skipPreflight|bypassBlock/i.test(code), '不得存在忽略阻断/跳过预检的绕过入口');
assert(!/confirm\([\s\S]{0,50}force/i.test(code), 'confirm 调用不得携带任何强制绕过参数');

// ── 数值必须显式校验有限值 ───────────────────────────────────────────────
assert(/isFinite\(/.test(code), '数值必须显式 parseFloat + isFinite 校验');

// 真实注册表与渲染闭包：确认窗不可用、用户未确认、确认期间换窗或换人都不得提交。
async function confirmFlow() {
  const actions = {}, calls = [];
  let agree, tokens = 0;
  const host = { isConnected: true, innerHTML: '' };
  const ctx = {
    currentUserInfo: { id: 1, role: 'admin' }, t: s => s, escapeHtml: String, showToast() {},
    formatUtcDate: String, gwInput: () => '', gwSelect: () => '',
    gwAction: Object.assign(s => s, { on: (_, s) => s }), gwRegisterActions: map => Object.assign(actions, map),
    requestCapabilityToken: async purpose => { tokens++; assert.strictEqual(purpose, 'graph.edit'); return 'proof'; },
    api: {
      batchLineage: { card: async id => ({ok: true, data: {
        batch: { id }, process_windows: [{ id: 'w1' }, { id: 'w2' }], quality: {},
      }}) },
      batchAssembly: {
        preflightConfirm: async batchId => ({ok: true, data: { batchId, ok: true }}),
        listCandidates: async () => ({ok: true, data: {}}),
        confirm: async (input, token) => { calls.push([input.batchId, input.processWindowId, token]); return {ok: true}; },
      },
    },
  };
  ctx.window = ctx;
  require('vm').runInNewContext(panel, ctx);
  await ctx.GwBatchAssembly.render(host, {batchId: 'B'});
  assert.strictEqual(typeof actions['ba.selectWindow'], 'function');
  assert.strictEqual(actions['ba.confirmNow'], undefined, '不得公开绕过确认的委托动作');
  actions['ba.confirm']();
  assert.strictEqual(tokens, 0, '确认框不可用不得进令牌流程');
  ctx.showConfirmModal = (_, onConfirm) => { agree = onConfirm; };
  actions['ba.confirm']();
  assert.strictEqual(tokens, 0, '未确认不得申请令牌');
  actions['ba.selectWindow']('w2');
  await agree();
  actions['ba.confirm']();
  ctx.currentUserInfo = {id: 2, role: 'admin'};
  await agree();
  assert.strictEqual(tokens, 0, '换窗或换人后旧确认失效');
  assert.deepStrictEqual(calls, []);
  actions['ba.confirm']();
  await agree();
  assert.strictEqual(tokens, 1);
  assert.deepStrictEqual(calls, [['B', 'w2', 'proof']]);
}
confirmFlow().then(() => console.log('V6.1 P4 batch assembly panel checks passed'))
  .catch(error => { console.error(error); process.exitCode = 1; });
