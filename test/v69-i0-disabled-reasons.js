'use strict';

// I0: 动态核验条件禁用控件的同屏原因与真实定位目标，不以静态字面扫描代替行为。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const passed = [];
function scenario(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed.push(name);
    process.stdout.write(`PASS ${name}\n`);
  });
}
function checkReason(markup, text, action) {
  assert(markup.includes(text), `missing visible reason: ${text}`);
  assert(markup.includes(`data-gw-action="${action}"`), `missing data-action target: ${action}`);
}
function createContext(extra = {}) {
  const actions = Object.create(null);
  const focusTargets = Object.create(null);
  const ctx = {
    console,
    Promise,
    Date,
    Math,
    setTimeout,
    clearTimeout,
    currentUserInfo: { role: 'admin' },
    actions,
    focusTargets,
    document: {
      getElementById(id) { return focusTargets[id] || null; },
      addEventListener() {},
    },
    window: null,
    gwAction(name, ...args) {
      const suffix = args.map(value => ` data-arg="${String(value)}"`).join('');
      return `data-gw-action="${name}"${suffix}`;
    },
    t(key, values) {
      return String(key).replace(/\{([^}]+)\}/g, (_, name) => values && values[name] != null ? String(values[name]) : `{${name}}`);
    },
    escapeHtml(value) { return String(value == null ? '' : value); },
    icon() { return ''; },
    gwRegisterActions(registry) { Object.assign(actions, registry); },
    gwActionOn: undefined,
    gwUnwrap(_result, fallback) { return fallback; },
    gwApiErr(_result, fallback) { return fallback; },
    gwEmpty(opts) { return `<section>${opts.title || ''}${opts.desc || ''}</section>`; },
    gwSelect(opts) {
      const attrs = opts.attrs || '';
      return `<select id="${opts.id || ''}" ${attrs}></select>`;
    },
    showModal(_title, body) { ctx.lastModal = body; },
    closeModal() {},
    showToast() {},
    requestCapabilityToken: async () => null,
    formatDate: String,
    formatUtcDate: String,
    ...extra,
  };
  ctx.window = ctx;
  ctx.gwAction.on = (event, name, ...args) => `data-gw-event="${event}" data-gw-action="${name}"` + args.map(value => ` data-arg="${String(value)}"`).join('');
  return vm.createContext(ctx);
}
function runFile(ctx, relativePath) {
  vm.runInContext(fs.readFileSync(path.join(root, relativePath), 'utf8'), ctx, { filename: relativePath });
}
function expectRegressionGuardRejectsMissingReason(markup, text, action) {
  const withoutReason = markup.replace(text, '');
  assert.throws(() => checkReason(withoutReason, text, action), /missing visible reason/);
}

(async () => {
  await scenario('I0_SETTINGS_PASSWORD_REASON_AND_DIRECT_TARGET', async () => {
    const ctx = createContext({ lastDangerHtml: '' });
    ctx.window.api = { setting: { getSuperDevPasswordStatus: async () => ({ isSet: false }) } };
    runFile(ctx, 'src/renderer/pages/page-settings.js');
    const tab = { innerHTML: '' };
    ctx.focusTargets.settingsTabContent = tab;
    ctx.actions['settings.toggleDangerZone']();
    await ctx.renderDangerZoneTab(tab);
    assert(tab.innerHTML.includes('打开一键清库') && tab.innerHTML.includes('disabled'));
    checkReason(tab.innerHTML, '还未设置超级密码，完成设置后才能打开一键清库。', 'settings.openSetSuperDevPasswordModal');
    expectRegressionGuardRejectsMissingReason(tab.innerHTML, '还未设置超级密码，完成设置后才能打开一键清库。', 'settings.openSetSuperDevPasswordModal');
  });

  await scenario('I0_SETTINGS_PASSWORD_SET_HAS_NO_STALE_BLOCKER', async () => {
    const ctx = createContext();
    ctx.window.api = { setting: { getSuperDevPasswordStatus: async () => ({ isSet: true }) } };
    runFile(ctx, 'src/renderer/pages/page-settings.js');
    const tab = { innerHTML: '' };
    ctx.focusTargets.settingsTabContent = tab;
    ctx.actions['settings.toggleDangerZone']();
    await ctx.renderDangerZoneTab(tab);
    assert(tab.innerHTML.includes('打开一键清库') && !tab.innerHTML.includes('还未设置超级密码'));
  });

  await scenario('I0_BINDING_CORRECTION_REASON_AND_FOCUS_TARGET', async () => {
    const ctx = createContext();
    let focusId = '';
    const selectTarget = { scrollIntoView() {}, focus() { focusId = 'bcChoice'; } };
    const unitTarget = { scrollIntoView() {}, focus() { focusId = 'bcSourceUnit'; } };
    ctx.focusTargets.bcChoice = selectTarget;
    ctx.focusTargets.bcSourceUnit = unitTarget;
    ctx.window.api = { sourceProfile: {
      receiptColumnMappings: async () => ({ ok: true, data: { columns: [{ raw_tag: 'TIC-01', disposition: 'DEFER' }], jobs: [] } }),
      receiptColumnCandidates: async () => ({ ok: true, data: {
        decision: { raw_tag: 'TIC-01', candidates: [{ field_name: '反应温度', field_unit: '℃', unit_options: [{ unit_code: '℃', display_label: '摄氏度' }] }] },
        current_mapping_revision: 3,
      } }),
    } };
    runFile(ctx, 'src/renderer/pages/data-gateway/binding-correction-panel.js');
    await ctx.GwBindingCorrection.open(7);
    await ctx.actions['bc.edit']('TIC-01');
    let markup = ctx.lastModal;
    assert(markup.includes('disabled'));
    checkReason(markup, '请先选择对应参数，或选择“不导入此列 / 以后再说”后再保存。', 'bc.focusMissingChoice');
    expectRegressionGuardRejectsMissingReason(markup, '请先选择对应参数，或选择“不导入此列 / 以后再说”后再保存。', 'bc.focusMissingChoice');
    await ctx.actions['bc.select']({ value: '0' });
    await ctx.actions['bc.unit']({ value: '' });
    markup = ctx.lastModal;
    checkReason(markup, '该参数要求来源单位；请选择来源单位后再保存。', 'bc.focusMissingChoice');
    ctx.actions['bc.focusMissingChoice']();
    assert.strictEqual(focusId, 'bcSourceUnit');
  });

  await scenario('I0_LEGACY_MAPPING_SELECTION_REASON_AND_ROW_TARGET', async () => {
    const ctx = createContext();
    let scrolled = false;
    let focused = false;
    const firstChoice = { focus() { focused = true; } };
    ctx.focusTargets.srcLegacyRows = {
      scrollIntoView() { scrolled = true; },
      querySelector() { return firstChoice; },
    };
    ctx.window.api = {
      graph: { listProcesses: async () => ({ ok: true, data: [] }) },
      sourceProfile: {
        list: async () => ({ ok: true, data: [] }),
        listLegacyExactMappings: async () => ({ ok: true, data: [{
          legacy_mapping_id: 31, assignment_status: 'PENDING_ASSIGNMENT', enabled: 1,
          tag_name: 'TIC-01', field_code: 'fcc_rxn_temp', scale_factor: 1, offset_value: 0,
        }] }),
      },
    };
    runFile(ctx, 'src/renderer/pages/data-gateway/source-onboarding-studio.js');
    const container = { innerHTML: '' };
    await ctx.GwSourceOnboarding.render(container);
    ctx.actions['src.switchSection']('legacy');
    await new Promise(resolve => setImmediate(resolve));
    const markup = container.innerHTML;
    assert(markup.includes('把所选 0 条一起带入映射规则发布') && markup.includes('disabled'));
    checkReason(markup, '请先勾选至少一条待归属且启用的位号。', 'src.focusLegacyRows');
    expectRegressionGuardRejectsMissingReason(markup, '请先勾选至少一条待归属且启用的位号。', 'src.focusLegacyRows');
    ctx.actions['src.focusLegacyRows']();
    assert(scrolled && focused, 'the data-action must scroll to and focus an actual selectable row');
  });

  await scenario('I0_BATCH_ASSEMBLY_BUSY_REASON_IS_VISIBLE_DURING_REQUEST', async () => {
    const ctx = createContext();
    let preflightCalls = 0;
    let releasePreflight;
    ctx.window.api = {
      batchLineage: { card: async () => ({ ok: true, data: {
        batch: { batch_no: 'B-1', process_code: 'fcc', batch_type: 'process', start_time: '2026-01-01T00:00:00', end_time: '2026-01-01T01:00:00', status: 'draft', updated_at: 'now', locked_at: null },
        materials: [], process_windows: [], lab_evidence: [], product_batches: [], quality_events: [], controlled_fact_lineage_count: 0,
      } }) },
      batchAssembly: {
        preflightConfirm: async () => {
          preflightCalls += 1;
          if (preflightCalls === 1) return { ok: true, data: { ok: false, missing: [] } };
          return new Promise(resolve => { releasePreflight = resolve; });
        },
        listCandidates: async () => ({ ok: true, data: { materialLots: [], labLineage: [], productBatches: [], truncated: {} } }),
      },
    };
    runFile(ctx, 'src/renderer/pages/data-gateway/pipeline-batch-assembly.js');
    const container = { innerHTML: '' };
    await ctx.GwBatchAssembly.render(container, { batchId: 'batch-1' });
    const pending = ctx.actions['ba.runPreflight']();
    assert(container.innerHTML.includes('role="status"') && container.innerHTML.includes('正在处理批次信息，请等待本次操作完成后再继续。'));
    expectRegressionGuardRejectsMissingReason(container.innerHTML, '正在处理批次信息，请等待本次操作完成后再继续。', 'ba.runPreflight');
    releasePreflight({ ok: true, data: { ok: false, missing: [] } });
    await pending;
    await new Promise(resolve => setImmediate(resolve));
    assert(!container.innerHTML.includes('正在处理批次信息，请等待本次操作完成后再继续。'));
  });

  await scenario('I0_CASE_REVIEW_SOP_BLOCKER_IS_VISIBLE_BESIDE_DISABLED_ACTION', async () => {
    const ctx = createContext({ gwParseNum: value => value == null || String(value).trim() === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null) });
    runFile(ctx, 'src/renderer/pages/page-case-review.js');
    const markup = ctx._renderGoldenEconPanel([{
      formal_eligible: false, task_id: 41, task_code: 'T-41', warnings: ['缺少经济数据'],
    }], []);
    assert(markup.includes('disabled') && markup.includes('生成 SOP'));
    checkReason(markup, '经济输入不完整，补齐该任务的经济数据后才能生成 SOP。', 'case.generateSop');
    expectRegressionGuardRejectsMissingReason(markup, '经济输入不完整，补齐该任务的经济数据后才能生成 SOP。', 'case.generateSop');
  });

  await scenario('I0_SCALEUP_MISSING_BINDING_IS_VISIBLE_WITH_EDIT_ACTION', async () => {
    const ctx = createContext({
      GwFeatureModules: { scaleupState: { get: () => null }, scaleupApi: { unwrap: result => result } },
      gwToolbar: () => '',
      gwDataTable(options) {
        return options.columns.map(column => column.render ? column.render({
          id: 8, name: '机理约束', criterion_type: 'ratio', deviation_pct: 5,
          placeholder_labels_json: '{"$温度":"温度"}', binding_json: '{}',
          process_code: 'fcc', severity: 'hard', enabled: 0,
        }) : '').join('');
      },
    });
    runFile(ctx, 'src/renderer/pages/page-scaleup-center.js');
    const markup = ctx._mechRenderListHtml([{
      id: 8, name: '机理约束', criterion_type: 'ratio', deviation_pct: 5,
      placeholder_labels_json: '{"$温度":"温度"}', binding_json: '{}',
      process_code: 'fcc', severity: 'hard', enabled: 0,
    }], true);
    assert(markup.includes('disabled') && markup.includes('启用'));
    checkReason(markup, '还缺少以下占位符对应：$温度', 'scaleup.showMechanismModal');
    expectRegressionGuardRejectsMissingReason(markup, '还缺少以下占位符对应：$温度', 'scaleup.showMechanismModal');
  });

  process.stdout.write(`V69_I0_DISABLED_REASONS passed=${passed.length} failed=0 total=${passed.length}\n`);
})().catch(error => {
  process.stderr.write(`${error && error.stack || error}\n`);
  process.exitCode = 1;
});
