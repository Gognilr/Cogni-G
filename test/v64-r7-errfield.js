'use strict';

/** V6.4 R7 · TC64-ERRFIELD：IPC errorMsg/errorCode/messageCode 必须到达用户提示。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const FILES = {
  audit: path.join(ROOT, 'src/renderer/pages/page-audit-center.js'),
  changeset: path.join(ROOT, 'src/renderer/pages/page-config-changeset.js'),
  graph: path.join(ROOT, 'src/renderer/pages/page-process-graph.js'),
  components: path.join(ROOT, 'src/renderer/pages/ui-components.js'),
};

function check(name, fn, results) {
  try { fn(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: String(error && error.message || error) }); }
}

function read(file) { return fs.readFileSync(file, 'utf8'); }

function loadGwApiErr() {
  const source = read(FILES.components);
  // ⚠ V6.7 J72：`gwApiErr` 已收口成 `gwFailure` 的字符串外壳（同一条 IPC 通道禁止两种信封
  //   各读各的字段名）。所以抽取范围必须从 `gwFailure` 那一族的第一行开始，
  //   否则 eval 出来的 `gwApiErr` 会报 `gwFailure is not defined`。
  //   **本函数只改"抽多少源码"，三条断言一个字没动。**
  const start = source.indexOf('var _GW_INVOKE_PREFIX');
  const end = source.indexOf('window.gwApiErr = gwApiErr;', start);
  assert(start >= 0 && end > start, '无法从 ui-components.js 定位 gwFailure / gwApiErr');
  const slice = source.slice(start, end);
  assert(slice.includes('function gwFailure(') && slice.includes('function gwApiErr('),
    '抽取范围没覆盖到 gwFailure 与 gwApiErr —— 判据主语不完整');
  const context = {
    window: { t: (value) => value },
    console: { warn() {} },          // gwFailure 会把无法人语化的原文打进控制台
    String,
    RegExp,
  };
  vm.runInNewContext(`${slice}; this.gwApiErr = gwApiErr;`, context, { filename: FILES.components });
  return context.gwApiErr;
}

function loadChangeSetErr(source, gwApiErr) {
  const context = {
    window: { gwRegisterActions: () => {} },
    document: {},
    t: (value) => value,
    escapeHtml: (value) => String(value == null ? '' : value),
    gwAction: () => '',
    gwApiErr,
    Number,
    String,
    Object,
    Array,
    JSON,
  };
  vm.runInNewContext(source, context, { filename: FILES.changeset });
  assert.strictEqual(typeof context._ccsErr, 'function', '_ccsErr 未加载');
  return context._ccsErr;
}

// R14：变更集页改为只读「配置修改记录」，_ccsErr 的兜底文案随之改为「读取修改记录失败」。
// 静态门守「接入 gwApiErr」这一能力，兜底文案取页面实际写的那个，不把文案本身当判据。
const CCS_FALLBACK = '读取修改记录失败';

function staticGate(sources) {
  assert(!/res\.error\s*\|\|/.test(sources.audit), 'audit-center 仍裸读 res.error');
  assert(!/res\.error\s*\|\|/.test(sources.graph), 'process-graph 仍裸读 res.error');
  assert(!/r\.error\s*\|\|\s*r\.message/.test(sources.changeset), 'config-changeset 仍裸读 r.error/r.message');
  assert(sources.audit.includes("gwApiErr(res, t('保存失败'))"), '字段分级保存未接入 gwApiErr');
  assert(sources.audit.includes("gwApiErr(res, t('删除失败'))"), '字段分级删除未接入 gwApiErr');
  assert(sources.changeset.includes(`gwApiErr(r, t('${CCS_FALLBACK}'))`), '_ccsErr 未接入 gwApiErr');
  assert(sources.graph.includes("gwApiErr(res, t('未知错误'))"), '工厂日历保存未接入 gwApiErr');
}

function main() {
  const sources = {
    audit: read(FILES.audit),
    changeset: read(FILES.changeset),
    graph: read(FILES.graph),
  };
  const results = [];
  const { ipcErr } = require(path.join(ROOT, 'dist/main/ipc-result'));
  const serverFailure = ipcErr('CAPABILITY_EXPIRED', 'R7 服务端真实原因：令牌已过期，请重新验证');
  const gwApiErr = loadGwApiErr();

  check('TC64-ERRFIELD · 四处失败分支统一使用 gwApiErr（修复前此处应转红）', () => staticGate(sources), results);
  check('TC64-ERRFIELD · 真实 ipcErr 的 errorMsg 到达配置变更集提示', () => {
    const ccsErr = loadChangeSetErr(sources.changeset, gwApiErr);
    const message = ccsErr(serverFailure);
    assert(message.includes('R7 服务端真实原因'), `toast 丢失服务端原因：${message}`);
    assert(!message.includes(CCS_FALLBACK), `toast 被 fallback 覆盖：${message}`);
  }, results);
  check('TC64-ERRFIELD · gwApiErr 保留旧 error 字段兼容回退', () => {
    assert.strictEqual(gwApiErr({ ok: false, error: 'legacy error' }, 'fallback'), 'legacy error');
  }, results);

  const mutationMode = process.env.R7_ERROR_REVERT === '1';
  if (mutationMode) {
    const mutatedSources = {
      ...sources,
      changeset: sources.changeset.replace(
        `gwApiErr(r, t('${CCS_FALLBACK}'))`,
        `r.error || r.message || t('${CCS_FALLBACK}')`,
      ),
    };
    const mutationResults = [];
    check('TC64-ERRFIELD mutation · 改回 res.error 后动态门必须转红', () => {
      const ccsErr = loadChangeSetErr(mutatedSources.changeset, gwApiErr);
      const message = ccsErr(serverFailure);
      assert(message.includes('R7 服务端真实原因'), `mutation 仍错误地吞掉原因：${message}`);
    }, mutationResults);
    const mutationRed = mutationResults.some((item) => !item.ok);
    console.log(`[TC64-ERRFIELD mutation] mutationRed=${mutationRed}`);
    if (mutationRed) {
      for (const item of mutationResults) console.log(`  ${item.ok ? '✓' : '✗'} ${item.name}${item.ok ? '' : ` — ${item.error}`}`);
      process.exit(0);
    }
  }

  const failed = results.filter((item) => !item.ok);
  for (const item of results) console.log(`  ${item.ok ? '✓' : '✗'} ${item.name}${item.ok ? '' : ` — ${item.error}`}`);
  console.log(`[TC64-ERRFIELD] ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

try { main(); }
catch (error) { console.error(error && error.stack ? error.stack : error); process.exit(1); }
