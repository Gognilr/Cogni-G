'use strict';

/*
 * V6.7 J17 · 稳态识别 0 候选诊断的持久性门（TC67-J17-STEADY-DIAGNOSTICS-STATE）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 同一个「识别稳态窗」按钮，在两条入口路径下行为不一致：
 *   · 高级数据工具 → 稳态样本 Tab：诊断**完整显示**——
 *     「反应温度 — 数据点太少：119 小时内只采到 120 个点，平均每个稳态窗约 2 个点
 *      （每窗至少要 5 个才能判稳）／建议：…把窗长调大或提高采样密度」；
 *   · 导入流水线 → 第 5 步「稳态与对齐」：**只剩一句「0 个稳态窗候选」**。
 *
 * 原因：识别完成后会调 `GwPipelineShell.notifyMutation()` 触发整片重渲染，
 * `#dgWindowList` 容器被换掉，而 `_dgRenderNoWindowDiagnostics` 开头就是 `if (!el) return;`
 * ——后端算好、前端也写好的那份诊断，被丢进了一个已脱离文档的节点。
 *
 * 而流水线恰恰是**新用户最自然会走的那条路**（六步引导）。
 * 根因与 K8（选来源档案抹掉刚带入的行）同型：**状态只活在 DOM 里，重渲染即丢**。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * 守"诊断必须先进状态、且容器重建后能补回去"，而不是守某一处 DOM 写法。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
const serviceSource = fs.readFileSync(
  path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');

let passed = 0;
function ok() { passed += 1; }

/** 去注释后再断言——本修复的注释里原样引用了缺陷写法。 */
const exec = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*)/.test(line))
  .join('\n');

// J17-1 诊断必须存进模块状态，而不是只写 DOM。
{
  assert(/var _dgSteadyDiagnostics = null/.test(exec),
    'J17-1：没有把 0 候选诊断存进状态——只写 DOM 的话，一次重渲染就把它丢了');
  assert(/_dgSteadyDiagnostics = \(r\.data && r\.data\.diagnostics\) \|\| null/.test(exec),
    'J17-1：识别返回的诊断没有写进状态');
  ok();
}

// J17-2 容器重建后必须把诊断补回去。
{
  const loader = exec.match(/async function _dgLoadWindows\(\)[\s\S]*?\n\}/);
  assert(loader, 'J17-2：未找到 _dgLoadWindows');
  assert(/if \(_dgSteadyDiagnostics\) \{[\s\S]*?_dgRenderNoWindowDiagnostics\(_dgSteadyDiagnostics\)/.test(loader[0]),
    'J17-2：列表重新加载时没有把上一次的诊断补回去——'
    + '流水线路径下容器每次重建，用户就只剩一句「0 个稳态窗候选」');
  ok();
}

// J17-3 有候选时必须作废旧诊断，别让过期的瓶颈说明一直挂着。
{
  assert(/_dgSteadyDiagnostics = null; \/\/ 有候选了，旧诊断作废/.test(source)
    || /_wins\.length > 0[\s\S]{0,400}_dgSteadyDiagnostics = null/.test(exec),
    'J17-3：识别出候选后没有清空旧诊断，过期的瓶颈说明会一直显示');
  ok();
}

// J17-4 诊断补回时必须同步锁定三个操作按钮（0 候选状态下不能可点）。
{
  const loader = exec.match(/async function _dgLoadWindows\(\)[\s\S]*?\n\}/)[0];
  const idx = loader.indexOf('_dgSteadyDiagnostics');
  assert(idx >= 0, 'J17-4：补回分支不存在');
  assert(/_dgSetSteadyActionsEnabled\(false\)/.test(loader.slice(idx, idx + 400)),
    'J17-4：补回诊断时没有锁定「确认为训练样本 / 生成分析任务 / 拒绝」——'
    + '0 候选下这些按钮可点是误导');
  ok();
}

// J17-5 后端诊断结构必须仍然齐全（前端再好，后端不给就没得显示）。
{
  for (const field of ['windows_total', 'min_window_points', 'missing_keys',
    'fail_insufficient', 'fail_volatile', 'is_blocker', 'est_points_per_window']) {
    assert(new RegExp(field).test(serviceSource),
      `J17-5：服务端诊断结构缺少 ${field}`);
  }
  assert(/diagnostics: SteadyDiagnostics/.test(serviceSource),
    'J17-5：detectSteadyWindows 不再返回诊断');
  ok();
}

// J17-6 诊断文案必须给出**可执行的下一步**，不能只陈述现象（J8 的老毛病）。
{
  const el = {};
  const ctx = { document:{getElementById: () => el}, t: s => s, escapeHtml: String, gwRegisterActions() {} };
  ctx.window = ctx;
  require('vm').runInNewContext(source,ctx);
  const render = (sparse,volatile) => {
    el.innerHTML = '';
    ctx._dgRenderNoWindowDiagnostics({windows_total:2, min_window_points:5, fields:[
      {is_blocker:true, field_code:'test', fail_insufficient:sparse, fail_volatile:volatile},
    ]});
    return el.innerHTML;
  };
  const sparse = render(2,0);
  assert(sparse.includes('把窗长调大或提高采样密度') && sparse.includes('取消它的「参与稳态判定」'),
    'J17-6：采样过稀须提示调整窗长、密度及关键字段');
  const volatile = render(0,2);
  assert(volatile.includes('把窗长调短') && volatile.includes('已自动适配') && !volatile.includes('把波动容差放宽'),
    'J17-6：波动超限应告知如何调整窗长，不能指导操作已撤下的手调容差');
  ok();
}

console.log(`TC67-J17 通过：${passed}/6`);
