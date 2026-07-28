#!/usr/bin/env node
/* eslint-disable no-console */
'use strict';

const { _electron } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveDiagnosticOutput } = require('./diagnostic-output');

const ROOT = path.resolve(__dirname, '..');
const BASELINE_DIR = path.join(ROOT, 'docs', 'V5.2');
const OUTPUT = resolveDiagnosticOutput(process.argv.slice(2), {
  name: 'perf-baseline',
  baselineDir: BASELINE_DIR,
});
const OUT_MD = path.join(OUTPUT.outputDir, 'perf-baseline.md');
const OUT_JSON = path.join(OUTPUT.outputDir, 'metrics', 'perf-baseline-2026-07-10.json');
const ADMIN = { displayName: '性能基线管理员', username: 'perfadmin', password: 'Perf@12345' };

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function nowIso() {
  return new Date().toISOString();
}

function ms(start) {
  return Math.round(performance.now() - start);
}

function mdCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function mdTable(headers, rows) {
  return [
    `| ${headers.map(mdCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(mdCell).join(' | ')} |`),
  ].join('\n');
}

function unwrap(res) {
  if (Array.isArray(res)) return res;
  if (res && typeof res === 'object') {
    if (Array.isArray(res.tasks)) return res.tasks;
    if (Array.isArray(res.data)) return res.data;
    if (res.ok && res.data !== undefined) return res.data;
    if (res.success && res.data !== undefined) return res.data;
  }
  return res;
}

async function dismissModals(win) {
  await win.evaluate(() => {
    try { if (typeof closeModal === 'function') closeModal(); } catch (_) {}
    document.querySelectorAll('dialog[open]').forEach((dialog) => {
      try { dialog.close(); } catch (_) {}
    });
  }).catch(() => {});
}

async function handleAdminGate(win, password) {
  const input = win.locator('#adminAuthPwd');
  if (!(await input.isVisible({ timeout: 1200 }).catch(() => false))) return false;
  await input.fill(password);
  await win.click('[onclick*="_adminAuthSubmit"]');
  await win.waitForTimeout(400);
  return true;
}

async function setupAuth(win, timings) {
  const waitAuthStart = performance.now();
  await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
  timings.auth_init_form_ms = ms(waitAuthStart);
  await win.fill('#initDisplayName', ADMIN.displayName);
  await win.fill('#initUsername', ADMIN.username);
  await win.fill('#initPassword', ADMIN.password);
  await win.fill('#initPasswordConfirm', ADMIN.password);
  const submitStart = performance.now();
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const hidden = (el) => !el || getComputedStyle(el).display === 'none' ||
      getComputedStyle(el).visibility === 'hidden' || el.style.display === 'none';
    return hidden(document.getElementById('authOverlay')) && hidden(document.getElementById('startupOverlay'));
  }, { timeout: 40000 });
  timings.init_submit_to_main_ms = ms(submitStart);
  await win.waitForTimeout(500);
}

async function enableFlagshipFeatures(win) {
  await win.evaluate(() => {
    window.__licenseStatus = {
      valid: true,
      in_grace_period: false,
      tier: 'flagship',
      features: ['econ.advanced', 'scaleup', 'doe'],
    };
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
    if (typeof applyFeatureVisibility === 'function') applyFeatureVisibility();
  });
}

async function routeMetric(win, pageId, label, opts = {}) {
  const start = performance.now();
  let status = 'ok';
  let note = '';
  await dismissModals(win);
  try {
    await win.evaluate((pid) => {
      if (typeof window.switchPage !== 'function') throw new Error('window.switchPage unavailable');
      window.switchPage(pid);
    }, pageId);
    await handleAdminGate(win, ADMIN.password);
    await win.waitForFunction((pid) => {
      const el = document.getElementById(pid);
      return !!(el && el.classList.contains('active'));
    }, pageId, { timeout: opts.timeout || 12000 });
    await win.waitForFunction((pid) => {
      const el = document.getElementById(pid);
      if (!el) return false;
      const content = el.querySelector('.content') || el;
      const text = (content.textContent || '').trim();
      return text.length > 8 && text.indexOf('加载中…') === -1;
    }, pageId, { timeout: opts.settleTimeout || 12000 }).catch(() => {
      status = 'degraded';
      note = '页面 active 已切换，但内容 settle 判定超时';
    });
    if (opts.extraWait) await win.waitForTimeout(opts.extraWait);
    const dom = await win.evaluate((pid) => {
      const el = document.getElementById(pid);
      const content = el ? (el.querySelector('.content') || el) : null;
      return {
        active: !!(el && el.classList.contains('active')),
        textLength: content ? (content.textContent || '').trim().length : 0,
        nodeCount: content ? content.querySelectorAll('*').length : 0,
        hasX6: !!(el && el.querySelector('.x6-graph, .x6-graph-svg')),
      };
    }, pageId);
    return { id: pageId, label, kind: 'route', status, duration_ms: ms(start), note, dom };
  } catch (e) {
    return { id: pageId, label, kind: 'route', status: 'failed', duration_ms: ms(start), error: String(e && e.message || e) };
  }
}

async function apiMetric(win, id, label, fnSource) {
  const start = performance.now();
  try {
    const details = await win.evaluate(fnSource);
    return { id, label, kind: 'api', status: 'ok', duration_ms: ms(start), details };
  } catch (e) {
    return { id, label, kind: 'api', status: 'failed', duration_ms: ms(start), error: String(e && e.message || e) };
  }
}

function buildMarkdown(result) {
  const lines = [];
  lines.push('# 性能基线报告');
  lines.push('');
  lines.push(`生成时间：${result.generated_at}`);
  lines.push('');
  lines.push('## 一、结论');
  lines.push('');
  lines.push('本报告是 V5.2 P1 的本机性能基线，使用隔离 `userData` 启动 Electron，并在 smoke 模式下跳过 ML 服务自启动。结果只做趋势记录，不进入阻断门。');
  lines.push('');
  lines.push(mdTable(
    ['指标', '数值'],
    [
      ['平台', `${result.environment.platform} ${result.environment.release} ${result.environment.arch}`],
      ['CPU', result.environment.cpus],
      ['内存', `${result.environment.total_mem_gb} GB`],
      ['Node', result.environment.node],
      ['Electron', result.environment.electron],
      ['隔离 userData', result.user_data],
      ['launch → firstWindow', `${result.startup.launch_to_first_window_ms} ms`],
      ['等待初始化表单', `${result.startup.auth_init_form_ms} ms`],
      ['初始化管理员 → 主界面', `${result.startup.init_submit_to_main_ms} ms`],
      ['launch → 主界面可用', `${result.startup.launch_to_main_ready_ms} ms`],
    ],
  ));
  lines.push('');
  lines.push('## 二、场景耗时');
  lines.push('');
  lines.push(mdTable(
    ['场景', '类型', '状态', '耗时', 'DOM 节点/API 明细', '备注'],
    result.metrics.map((item) => [
      item.label,
      item.kind,
      item.status,
      `${item.duration_ms} ms`,
      item.kind === 'route'
        ? `nodes=${item.dom ? item.dom.nodeCount : '-'}, text=${item.dom ? item.dom.textLength : '-'}`
        : JSON.stringify(item.details || {}).slice(0, 160),
      item.note || item.error || '',
    ]),
  ));
  lines.push('');
  lines.push('## 三、读法');
  lines.push('');
  lines.push('- `route` 代表真实切页后的首屏可见耗时，包含页面 render 与首批异步读接口。');
  lines.push('- `api` 代表当前隔离 demo 库上的关键读路径耗时，用来辅助定位页面慢是 UI 还是数据访问。');
  lines.push('- `degraded` 不代表失败，只表示页面 active 已切换但通用 settle 判定未等到，需结合截图/后续 UI 专项确认。');
  lines.push('');
  lines.push('## 四、后续建议');
  lines.push('');
  lines.push('1. 后续每次做 R/P/S 波次前后复跑 `npm run perf:baseline`，保留 JSON 作为趋势样本。');
  lines.push('2. P2 慢查询结果应和本报告 API 耗时交叉看：页面慢但 API 快，优先查 DOM/渲染；API 慢则查 SQL/服务层。');
  lines.push('3. 本脚本暂不进 `npm run verify`，避免本机性能波动造成误阻断。');
  lines.push('');
  lines.push('## 五、产物');
  lines.push('');
  lines.push(`- JSON 明细：\`${rel(OUT_JSON)}\``);
  lines.push('- 复跑命令：`npm run perf:baseline`');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const runStart = performance.now();
  const userData = path.join(os.tmpdir(), `gzt_perf_${Date.now()}`);
  fs.mkdirSync(userData, { recursive: true });

  const result = {
    generated_at: nowIso(),
    user_data: userData,
    environment: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpus: `${os.cpus().length} x ${os.cpus()[0] ? os.cpus()[0].model : 'unknown'}`,
      total_mem_gb: Math.round(os.totalmem() / 1024 / 1024 / 1024),
      node: process.version,
      electron: null,
    },
    startup: {},
    metrics: [],
    warnings: [],
  };

  let app;
  try {
    const launchStart = performance.now();
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    result.environment.electron = await app.evaluate(({ app: electronApp }) => process.versions.electron || electronApp.getVersion()).catch(() => 'unknown');
    const win = await app.firstWindow();
    result.startup.launch_to_first_window_ms = ms(launchStart);
    win.on('console', (msg) => {
      if (msg.type() === 'error') result.warnings.push({ type: 'console.error', message: msg.text().slice(0, 240) });
    });
    win.on('pageerror', (err) => {
      result.warnings.push({ type: 'pageerror', message: String((err && err.stack) || err).slice(0, 500) });
    });
    win.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));

    await setupAuth(win, result.startup);
    result.startup.launch_to_main_ready_ms = ms(runStart);
    await enableFlagshipFeatures(win);

    result.metrics.push(await routeMetric(win, 'page-dashboard', '首次打开首页'));
    result.metrics.push(await routeMetric(win, 'page-process-graph', '首次进入图谱', { timeout: 18000, settleTimeout: 18000, extraWait: 700 }));
    result.metrics.push(await routeMetric(win, 'page-ml-monitor', '首次进入 ML 监控', { timeout: 16000, settleTimeout: 16000 }));
    result.metrics.push(await routeMetric(win, 'page-economics-center', '首次进入经济中心', { timeout: 16000, settleTimeout: 16000 }));
    result.metrics.push(await apiMetric(win, 'econ-calc-task', '经济中心核算 API', async () => {
      const listRes = await window.api.task.list({ page: 1, pageSize: 20 });
      let tasks = Array.isArray(listRes) ? listRes : (listRes && (listRes.tasks || listRes.data && listRes.data.tasks || listRes.data)) || [];
      let task = tasks.find((t) => t && t.id) || null;
      let createdForBaseline = false;
      if (!task) {
        task = await window.api.task.create({
          task_name: 'P1 性能基线临时任务',
          task_type: 'current_optimization',
          task_source: 'perf_baseline',
          confidentiality_level: 'normal',
          target_summary: 'P1 performance baseline isolated task',
        });
        createdForBaseline = true;
      }
      const started = performance.now();
      const calc = await window.api.econ.calcTask(task.id);
      return {
        taskId: task.id,
        createdForBaseline,
        ok: !!(calc && (calc.ok || calc.success || calc.data)),
        inner_ms: Math.round(performance.now() - started),
      };
    }));
    result.metrics.push(await routeMetric(win, 'page-doe-center', '首次打开 DOE 列表', { timeout: 16000, settleTimeout: 16000 }));
    result.metrics.push(await apiMetric(win, 'doe-list-campaigns', 'DOE 列表 API', async () => {
      const started = performance.now();
      const res = await window.api.doe.listCampaigns();
      const rows = Array.isArray(res) ? res : (res && res.data) || [];
      return { count: Array.isArray(rows) ? rows.length : null, inner_ms: Math.round(performance.now() - started) };
    }));
    result.metrics.push(await routeMetric(win, 'page-scaleup-center', '首次打开放大项目页', { timeout: 16000, settleTimeout: 16000 }));
    result.metrics.push(await apiMetric(win, 'scaleup-project-summary', '放大项目列表/摘要 API', async () => {
      const started = performance.now();
      const listRes = await window.api.scaleup.listProjects();
      const rows = Array.isArray(listRes) ? listRes : (listRes && listRes.data) || [];
      const first = Array.isArray(rows) && rows.length ? rows[0] : null;
      let summaryOk = false;
      if (first && first.id) {
        const summary = await window.api.scaleup.projectSummary(first.id);
        summaryOk = !!(summary && (summary.ok || summary.success || summary.data));
      }
      return { count: Array.isArray(rows) ? rows.length : null, firstProjectId: first ? first.id : null, summaryOk, inner_ms: Math.round(performance.now() - started) };
    }));
  } finally {
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  }

  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  fs.writeFileSync(OUT_MD, buildMarkdown(result), 'utf8');
  console.log(`Wrote ${rel(OUT_MD)}`);
  console.log(`Wrote ${rel(OUT_JSON)}`);
  for (const item of result.metrics) {
    console.log(`${item.status.padEnd(8)} ${String(item.duration_ms).padStart(5)} ms  ${item.label}`);
  }
}

main().catch((err) => {
  console.error('[perf-baseline] failed:', err);
  process.exit(1);
});
