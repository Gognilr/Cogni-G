'use strict';

// V6.9 U2/U3/U4/U5/U6：小范围真实 renderer VM 门；不依赖 dist/Electron。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const source = (name) => fs.readFileSync(path.join(root, 'src/renderer/pages', name), 'utf8');
const pass = [];
const fail = [];
async function check(name, fn) {
  try { await fn(); pass.push(name); console.log('PASS ' + name); }
  catch (e) { fail.push({ name, error: String(e && e.message || e) }); console.error('FAIL ' + name + ': ' + (e && e.message || e)); }
}

function modules() {
  return {
    scaleupState: { get: () => null },
    scaleupApi: { unwrap: (r) => r && r.ok ? r.data : r },
    processGraphState: { get: () => null },
    processGraphView: {
      allowedModes: () => ['run'], canAccess: () => true, defaultMode: () => 'run',
      definitions: { run: { labelKey: '运行视图', descriptionKey: '查看工艺图谱' } },
    },
  };
}
function baseGlobals(extra = {}) {
  const pageEl = { innerHTML: '' };
  const econBody = { innerHTML: '' };
  const els = {
    pgViewMode: { value: '', innerHTML: '', disabled: false, setAttribute() {}, removeAttribute() {} },
    pgViewModeLabel: { textContent: '', setAttribute() {}, removeAttribute() {} },
    pgViewModeHint: { textContent: '', setAttribute() {}, removeAttribute() {} },
    pgViewRoleLabel: { textContent: '', setAttribute() {}, removeAttribute() {} },
  };
  const window = {
    GwFeatureModules: modules(), _runtimeMode: 'PRODUCTION',
    isOperatorRole: () => false,
    api: {
      scaleup: { listProjects: async () => ({ ok: true, data: [] }), getProject: async () => ({ ok: true, data: null }) },
      task: { list: async () => ({ tasks: [] }) },
    },
  };
  const document = {
    getElementById: (id) => id === 'econTabBody' ? econBody : (els[id] || null),
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  return {
    window, currentUserInfo: { role: 'admin' },
    getPageContentEl: () => pageEl,
    document,
    gwEmptyState: (opts) => `<empty>${(opts.actions || []).map((a) => `<button>${a.label}|${a.onclick}</button>`).join('')}</empty>`,
    gwEmpty: () => '<empty-list/>',
    ...extra,
    __pageEl: pageEl,
    __econBody: econBody,
    __els: els,
  };
}

(async () => {
  await check('U2_SCALEUP_PRODUCTION_EMPTY_STATE_HAS_NO_DEMO_ACTION', async () => {
    const g = baseGlobals();
    const r = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], g);
    await r.call('renderScaleupCenter');
    assert.doesNotMatch(g.__pageEl.innerHTML, /一键载入演示|onboardingOpenFromEmpty/);
    assert.match(g.__pageEl.innerHTML, /去新建项目/);
  });

  await check('U2_ECONOMICS_PRODUCTION_EMPTY_STATE_HAS_NO_DEMO_ACTION', async () => {
    const g = baseGlobals();
    const r = loadRenderer(['src/renderer/pages/page-economics-center.js'], g);
    await r.call('renderEconomicsCenter');
    assert.doesNotMatch(g.__econBody.innerHTML, /一键载入演示|onboardingOpenFromEmpty/);
    assert.match(g.__econBody.innerHTML, /去任务中心/);
  });

  await check('U2_DEMO_ACTION_LABEL_NAMES_THE_OPENED_WIZARD', async () => {
    const g = baseGlobals();
    g.window._runtimeMode = 'DEVELOPMENT';
    const scaleup = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], g);
    await scaleup.call('renderScaleupCenter');
    assert.match(g.__pageEl.innerHTML, /打开演示数据向导\|onboardingOpenFromEmpty\('page-scaleup-center','scaleup'\)/);

    const econGlobals = baseGlobals();
    econGlobals.window._runtimeMode = 'DEVELOPMENT';
    const economics = loadRenderer(['src/renderer/pages/page-economics-center.js'], econGlobals);
    await economics.call('renderEconomicsCenter');
    assert.match(econGlobals.__econBody.innerHTML, /打开演示数据向导\|onboardingOpenFromEmpty\('page-economics-center','economics'\)/);
  });

  await check('U3_SCALEUP_SCROLL_CARDS_ARE_FLEX_CONTAINERS', async () => {
    const r = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], baseGlobals());
    await r.call('renderScaleupCenter');
    const html = r.context.__pageEl ? r.context.__pageEl.innerHTML : '';
    assert.strictEqual((html.match(/<div class="gw-card flex-col overflow-hidden" style="display:flex;flex-direction:column;min-height:0">/g) || []).length, 2,
      '两个推演卡片都应具有display:flex列布局和可收缩高度');
  });

  await check('U4_BOUNDARY_EDIT_ACTION_SAYS_MODIFY', async () => {
    const r = loadRenderer(['src/renderer/pages/page-rules-center.js'], baseGlobals());
    const html = r.call('_bcRowHtml', {
      type: 'safe_range', field_name: '反应温度', source_name: '字段字典',
      lower: 10, upper: 20, unit: '°C', editor: { kind: 'field_dictionary' },
    });
    assert.match(html, />修改<\/button>/);
    const conflict = r.call('boundaryConflictsHtml', { process_code: 'p', conflicts: [{
      kind: 'bounds_inverted', field_code: 'temp', field_name: '反应温度', lower: 20, upper: 10,
      editor: { kind: 'field_dictionary' },
    }] });
    assert.match(conflict, />修改<\/button>/, '矛盾提示入口也应使用直接动作文案');
  });

  await check('U5_PROCESS_GRAPH_HIDES_ROLE_MICROCOPY_AND_STAR', async () => {
    const g = baseGlobals();
    const r = loadRenderer(['src/renderer/pages/pg-node-types.js', 'src/renderer/pages/page-process-graph.js'], g);
    r.call('_pgApplyViewMode');
    assert.strictEqual(g.__els.pgViewRoleLabel.textContent, '', '工具栏不得显示角色名');
    assert.doesNotMatch(source('page-process-graph.js'), /t\('★ 设为默认'\)/);
  });

  await check('U6_CODE_RULE_EDITOR_USES_PLAIN_LANGUAGE_AND_VISIBLE_SAVE', async () => {
    const r = loadRenderer(['src/renderer/pages/pg-node-types.js', 'src/renderer/pages/page-process-graph.js'], baseGlobals());
    const html = r.call('_pgBuildCodeRuleEditorHtml');
    assert.doesNotMatch(html, /\{prefix\}|\{segment\}|\{seq(?::\d+)?\}/);
    assert.match(html, /类型前缀/);
    assert.match(html, /区域段/);
    assert.match(html, /流水号/);
    assert.ok(html.indexOf('保存规则') < html.indexOf('<table'), '保存入口须在较长规则表格之前显著出现');
    assert.strictEqual(r.call('_pgCodePatternForStorage', '类型前缀-区域段补足2位序号'), '{prefix}-{segment}{seq:02}',
      '人语插入格式保存前仍须转换为兼容的内部规则');
    const input = { value: '', selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
    const patternInput = { ...input, value: '类型前缀-区域段补足2位序号' };
    let savedRule = null;
    r.window.withCapability = async (_op, _reason, run) => run('test-token');
    r.window.api.settingsControl = { setNodeCodeRule: async (raw, token) => { assert.strictEqual(token, 'test-token'); savedRule = JSON.parse(raw); return { ok: true }; } };
    r.context.clearCapabilityTokenCache = () => {};
    r.context.document.getElementById = (id) => id === 'pgCodePattern' ? patternInput
      : (id === 'pgCodeSeqStart' ? { value: '1' } : (id === 'pgCodeSeqStep' ? { value: '1' } : null));
    patternInput.value = '';
    r.call('_pgInsertCodeToken', 'prefix');
    assert.strictEqual(patternInput.value, '类型前缀', '点击插入显示人语而不是内部标记');
    patternInput.value = '类型前缀-区域段补足2位序号';
    await r.call('_pgSaveCodeRule');
    assert.strictEqual(savedRule.pattern, '{prefix}-{segment}{seq:02}', '保存时应写原有内部规则格式');
  });

  console.log(JSON.stringify({ passed: pass.length, failed: fail.length, failures: fail }, null, 2));
  process.exitCode = fail.length ? 1 : 0;
})();
