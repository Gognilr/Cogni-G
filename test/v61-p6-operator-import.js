/* V6.1 P6：普通操作员三步导入面板——三类计数取自服务端 plan.summary（不本地计数）、
 * BLOCKED 时禁止继续、禁露 field_code/scale/offset/header_fingerprint 等内部标识、
 * 未知字段类问题只提供"提交管理员处理"（无创建入口）、previewFacts/commitFacts 确有调用、
 * 无内联 handler、动态内容经 escapeHtml、数值经有限值校验、写操作有 token 与请求中锁。
 * 规格：docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.5、5 节；裁定 23/27。
 * node 静态契约测试，参照 test/v61-p5-batch-list.js：只做源码字符串断言，
 * 不依赖 DB/Electron 运行时。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const filePath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js');
const src = fs.readFileSync(filePath, 'utf8');

// 可执行逻辑：剔除整行注释，避免"注释里提到了"被当成"代码里实现了"。
function executable(text) {
  return text.split('\n').filter(line => line.trim().indexOf('//') !== 0).join('\n');
}
const code = executable(src);

// ── ① 三步结构齐全 ─────────────────────────────────────────────────────────
assert(/_step1Html/.test(code) && /_step2Html/.test(code) && /_step3Html/.test(code),
  '必须有三个步骤渲染函数：选文件 / 系统处理摘要 / 确认生成任务');
assert(/选择文件/.test(code), '第一步必须是选择文件');
assert(/系统处理摘要/.test(code), '第二步必须是系统处理摘要');
assert(/确认生成任务/.test(code), '第三步必须是确认生成任务');

// ── ② 三类计数取自服务端 plan.summary，不本地计数 ──────────────────────────
assert(/plan\.summary/.test(code), '必须读取服务端 automaticMapping.plan.summary');
assert(/s\.auto_apply/.test(code) && /s\.needs_confirmation/.test(code) && /s\.blocked/.test(code),
  '三类计数必须直接取用 summary.auto_apply / needs_confirmation / blocked 字段');
// 禁止用 decisions 数组长度自行统计三个桶（只允许用 decisions 做逐条列表渲染）。
assert(!/decisions\.length/.test(code), '禁止用 decisions.length 自行统计三类计数，必须用服务端 summary');
assert(!/filter[\s\S]{0,60}disposition[\s\S]{0,40}\.length/.test(code),
  '禁止对 decisions 按 disposition 过滤后取 .length 冒充官方计数');

// ── ③ BLOCKED 时禁止继续 ────────────────────────────────────────────────────
assert(/status\s*===\s*'BLOCKED'/.test(code), '必须显式判断 automaticMapping.status===BLOCKED');
assert(/blockReason/.test(code), 'BLOCKED 时必须展示 blockReason');
assert(/_canShowStep3[\s\S]{0,300}status\s*!==\s*'READY'[\s\S]{0,10}return false|_canShowStep3[\s\S]{0,300}status\s*===\s*'READY'/.test(code),
  '第三步（确认生成任务）必须显式要求 automaticMapping.status===READY 才可显示');

// ── ④ 禁露内部标识（用户可见渲染层面，整份源码一律不得出现这些标识）──────────
const FORBIDDEN = ['field_code', 'scale_factor', 'offset_value', 'header_fingerprint'];
for (const word of FORBIDDEN) {
  assert(!new RegExp(word, 'i').test(src), `渲染层源码不得出现禁露标识：${word}`);
}
assert(!/profile_id/.test(src), '渲染层不得渲染 source profile id');
assert(!/node_id/.test(src), '渲染层不得渲染图节点 id');

// ── ⑤ 未知字段/单位/跨工艺/图谱绑定只提供"提交管理员处理"，无创建入口 ────────
assert(/提交管理员处理/.test(code), '需确认/已阻断项必须提供"提交管理员处理"入口');
assert(!/dict\.upsertField|graph\.bindMetric|fieldMapping\.publishRevision|sourceProfile\.publish/.test(code),
  '操作员面板禁止调用任何创建字段字典/绑图/发布映射版本的写接口');
assert(!/新建字段|绑定图节点|发布映射/.test(code), '操作员面板文案不得出现创建系统真相的入口');

// ── ⑥ previewFacts/commitFacts 确有调用，入参对齐 zod schema 字段 ───────────
assert(/window\.api\.handoverTemplate\.previewFacts\(/.test(code), '必须调用 handoverTemplate.previewFacts');
assert(/window\.api\.handoverTemplate\.commitFacts\(/.test(code), '必须调用 handoverTemplate.commitFacts');
for (const field of ['filePath', 'processCode', 'sourceSystem', 'sourceDeclaredAt']) {
  assert(code.includes(field), `previewFacts 入参必须包含 ${field}`);
}
for (const field of ['expectedSha256', 'expectedPlanHash', 'acceptedRows']) {
  assert(code.includes(field), `commitFacts 入参必须包含 ${field}`);
}
// commit 必须原样复用 preview 阶段固定的 sourceDeclaredAt，不能重新生成（否则 planHash 校验必失败）。
assert(/_factsDeclaredAt/.test(code), '必须有单一 sourceDeclaredAt 状态贯穿 preview 与 commit');

// ── ⑦ 无内联 handler、动态内容经 escapeHtml、数值经有限值校验 ───────────────
assert(!/onclick\s*=/i.test(src), '禁止内联 onclick，事件一律走 action registry');
assert(/gwRegisterActions\s*\(/.test(code), '必须通过 gwRegisterActions 注册动作');
assert(/gwAction\s*\(/.test(code) || /gwAction\.on\s*\(/.test(code), '交互必须走 gwAction/gwAction.on 绑定');
assert(!/\.toFixed\(\s*\d+\s*\)/.test(code), '禁止硬编码 toFixed(n)');
// 白名单：本模块唯一未经 escapeHtml 直接拼接的动态片段是已各自处理过 HTML 的组合变量。
// · color —— 固定 CSS var() 字面量，不是数据库/用户输入（同 P5 测试白名单口径）；
// · d.raw_tag —— 拼接的是内部状态 key（非 HTML 输出），真正上屏处一律经 escapeHtml(d.raw_tag)；
// · c.field_unit —— 拼进 gwSelect() 的 label 字段，gwSelect 内部对 label 统一 _esc() 转义。
const SAFE_INTERP_IDENTIFIERS = new Set(['body', 'rows', 'head', 'candHtml', 'btn', 'unmappedHtml', 'color', 'd.raw_tag', 'c.field_unit']);
const interpolations = (src.match(/'\s*\+\s*(?!escapeHtml)([A-Za-z_$][\w$.]*)\s*\+\s*'/g) || [])
  .filter(m => {
    const name = m.replace(/^'\s*\+\s*/, '').replace(/\s*\+\s*'$/, '');
    return !SAFE_INTERP_IDENTIFIERS.has(name);
  });
assert.strictEqual(interpolations.length, 0,
  '动态内容必须经 escapeHtml 后再拼接，发现未转义插值：' + interpolations.join(' | '));

// ── ⑧ 写操作有 token 与请求中锁 ─────────────────────────────────────────────
assert(/requestCapabilityToken\(/.test(code), '写操作必须先取 Capability Token');
assert(/_tsImporting/.test(code) && /_factsCommitting/.test(code), '写操作必须有进行中标志防止重复提交');
assert(/importFile\([\s\S]{0,400}\},\s*token\)/.test(code), 'historian.importFile 必须携带 token');
assert(/commitFacts\(input,\s*token\)/.test(code), 'handoverTemplate.commitFacts 必须携带 token');

// ── 导出面 ───────────────────────────────────────────────────────────────
assert(/window\.GwOperatorImport\s*=/.test(code), '必须导出 window.GwOperatorImport');
assert(/render\s*:\s*render/.test(code), 'GwOperatorImport 必须导出 render(container, opts)');

// ── 面向用户文案不得出现阶段开发代号 ─────────────────────────────────────────
assert(!/\bP6\b/.test(code.replace(/GwOperatorImport|v61-p6/gi, '')), '面向用户文案不得出现 P6 阶段代号');

console.log('V6.1 P6 operator import panel checks passed');
