/* V6.1 P5：流水线末步生产批次列表——覆盖真实三态 + 未知态兜底、区分两种空态、
 * 已确认批次不出现"继续处理"、详情复用 card() 且不裸 JSON、LIMIT 500 如实提示、
 * 无内联 handler + 动态内容经 escapeHtml + 数值有限值校验。
 * 规格：docs/V6.1/PLAN-导入流水线与生产批次闭环.md 6.2、6.4。
 * node 静态契约测试，参照 test/v61-p3-exception-drawer.js：只做源码字符串断言，
 * 不依赖 DB/Electron 运行时。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const listPath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-batch-list.js');
const src = fs.readFileSync(listPath, 'utf8');

// 可执行逻辑：剔除整行注释，避免"注释里提到了"被当成"代码里实现了"。
function executable(text) {
  return text.split('\n').filter(line => line.trim().indexOf('//') !== 0).join('\n');
}
const code = executable(src);

// ── ① 三类真实状态均可见，未知状态不被吞 ──────────────────────────────────
assert(/'draft'/.test(code) && /'ready_for_confirmation'/.test(code) && /'confirmed'/.test(code),
  '必须覆盖 production_batches.status 的三个真实取值（draft/ready_for_confirmation/confirmed）');
assert(/STATUS_OTHER/.test(code), '必须有未知状态的兜底分组，不能只认三个已知值');
// 未知状态分组必须原样带出真实值，而不是丢弃（default 分支必须把 status 拼进文案）。
assert(/_statusLabel[\s\S]{0,400}default:[\s\S]{0,200}status/i.test(code),
  '未知状态必须在人语标签里原样带出真实取值，不能静默归为固定文案吞掉');

// ── ② 筛选后空态与真正无数据的空态是两条不同文案 ──────────────────────────
assert(/_emptyNoDataHtml/.test(code) && /_emptyFilteredHtml/.test(code),
  '必须有两套独立的空态渲染函数：无数据 vs 筛选后为空');
const noDataMatch = code.match(/function _emptyNoDataHtml\(\)\s*\{[\s\S]*?\n  \}/);
const filteredMatch = code.match(/function _emptyFilteredHtml\(\)\s*\{[\s\S]*?\n  \}/);
assert(noDataMatch && filteredMatch, '两套空态函数体必须存在');
assert(noDataMatch[0] !== filteredMatch[0], '两套空态文案不能相同');
assert(/清除筛选/.test(filteredMatch[0]), '筛选后为空的空态必须提供"清除筛选"下一步动作');
assert(!/清除筛选/.test(noDataMatch[0]), '真正无数据的空态不应出现"清除筛选"（此时清除筛选也无济于事）');
assert(/bl\.clearFilters/.test(code), '必须注册清除筛选的 action');

// ── ③ 已确认批次不出现"继续处理"入口 ──────────────────────────────────────
assert(/row\.status\s*!==\s*'confirmed'/.test(code),
  '继续处理入口必须显式排除 status===confirmed 的已确认批次');
assert(/GwBatchAssembly\.render/.test(code), '继续处理必须挂载既有 GwBatchAssembly.render，不重写组装逻辑');

// ── ④ 详情复用 card()，且无 JSON.stringify 输出给用户 ─────────────────────
assert(/window\.api\.batchLineage\.card\(/.test(code), '详情必须调用 window.api.batchLineage.card()');
assert(!/JSON\.stringify/.test(code), '禁止把 card() 结果整段 JSON.stringify 上屏');
for (const field of ['materials', 'process_windows', 'lab_evidence', 'quality', 'quality_events']) {
  assert(code.includes(field), `详情摘要必须消费 card() 返回的 ${field} 字段`);
}

// ── ⑤ LIMIT 500 有如实提示 ────────────────────────────────────────────────
assert(/500/.test(code), '必须提示服务端 LIMIT 500 的事实');
assert(/最多显示最近/.test(code), '必须如实说明"最多显示最近 N 条"，不得暗示是全量');

// ── ⑥ 无内联 handler、动态内容经 escapeHtml、数值经有限值校验 ─────────────
assert(!/onclick\s*=/i.test(src), '禁止内联 onclick，事件一律走 action registry');
assert(/gwRegisterActions\s*\(/.test(code), '必须通过 gwRegisterActions 注册动作');
assert(/gwAction\s*\(/.test(code) || /gwAction\.on\s*\(/.test(code), '交互必须走 gwAction/gwAction.on 绑定');
// 白名单仅覆盖两类已验证安全、非用户数据的插值：
//  · color —— _statusColor() 返回的固定 CSS var() 字面量，不是数据库/用户输入；
//  · body/rows —— 已由本模块其余分支各自 escapeHtml 过的、拼装完成的 HTML 片段变量，
//    直接拼接是"预转义结果的组合"，不是把生数据插入模板。
const SAFE_INTERP_IDENTIFIERS = new Set(['color', 'body', 'rows']);
const interpolations = (src.match(/'\s*\+\s*(?!escapeHtml)([A-Za-z_$][\w$.]*)\s*\+\s*'/g) || [])
  .filter(m => {
    const name = m.replace(/^'\s*\+\s*/, '').replace(/\s*\+\s*'$/, '');
    return !SAFE_INTERP_IDENTIFIERS.has(name);
  });
assert.strictEqual(interpolations.length, 0,
  '动态内容必须经 escapeHtml 后再拼接，发现未转义插值：' + interpolations.join(' | '));
assert(/isFinite\(/.test(code), '数值必须显式 isFinite 校验');
assert(!/\.toFixed\(\s*\d+\s*\)/.test(code), '禁止硬编码 toFixed(n)，须走 formatQuantityValue');
assert(/formatQuantityValue/.test(code), '数量格式化必须走 window.formatQuantityValue');

// ── 前端过滤：不新增 IPC，状态/工艺/关键字筛选均是对已拉取列表的纯前端过滤 ──
assert(/window\.api\.batchLineage\.list\(/.test(code), '必须复用既有 batchLineage.list()，不新增 IPC');
assert(!/ipcRenderer/.test(code), '渲染层模块不得直接接触 ipcRenderer（走 window.api 既有封装）');

// ── 导出面 ───────────────────────────────────────────────────────────────
assert(/window\.GwBatchList\s*=/.test(code), '必须导出 window.GwBatchList');
assert(/render\s*:\s*render/.test(code), 'GwBatchList 必须导出 render(container, opts)');

console.log('V6.1 P5 batch list checks passed');
