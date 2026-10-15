'use strict';

/**
 * V6.8 S1-1 · 导入确认页只显示一份确认表；候选只有一个单位时自动选中，规范单位排第一。
 *
 * 复审 F10：三步导入的「需确认」位号先在只读列表里出现一遍，紧接着在「确认表头和来源单位」里又出现一遍，
 * 操作员会以为是两件事。本门在 vm 沙盘里加载真实的 operator-import-panel.js，选文件、渲染，逐条断言：
 *   ① 需确认的位号在页面里只作为一行标题出现一次；「标记待管理员处理」只留给已阻断的位号；
 *   ② 候选只有一个可选单位 → 自动选中，不再让操作员从一个选项里选；
 *   ③ 字段有规范单位 → 单位下拉里规范单位排第一；
 *   该挡的仍挡：
 *   ④ 唯一单位与字段规范单位不一致时，只自动选单位，「换算 / 停止」仍须操作员显式选择——确认按钮保持禁用；
 *   ⑤ 有多个单位可选时不自动选（系统不瞎猜）；
 *   ⑥ 全部就绪后确认按钮才可用（唯一单位与规范单位一致 → 直接放行）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

function candidate(overrides) {
  return Object.assign({
    field_name: '反应温度', field_unit: '℃', requires_source_unit_confirmation: true, conflicts: [],
    unit_options: [], sample_values: [10, 11], rank_score: 5,
  }, overrides);
}
function decision(rawTag, candidates, disposition) {
  // 使用服务实际返回的明确名称匹配；未知方法不能获得 OBS-9 的预选资格。
  return { raw_tag: rawTag, disposition: disposition || 'NEEDS_CONFIRMATION', method: 'FIELD_NAME', candidates, reason: { message: '需确认' }, source_unit: null };
}

/** 加载面板，选择一个文件，返回渲染后的 HTML 与内部动作表。 */
async function renderWith(decisions) {
  const actions = {};
  const container = { innerHTML: '' };
  const win = {
    _dgProcess: 's1proc',
    localStorage: null,
    api: {
      graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 's1proc', process_name: '演示工艺' }] }) },
      historian: {
        pickFile: async () => ({ ok: true, data: 'C:/data/演示.csv' }),
        previewFile: async () => ({
          ok: true,
          data: {
            automaticMapping: {
              status: 'READY', layout: 'wide',
              plan: {
                summary: {
                  auto_apply: 0, ignored: 0,
                  needs_confirmation: decisions.filter((d) => d.disposition === 'NEEDS_CONFIRMATION').length,
                  blocked: decisions.filter((d) => d.disposition === 'BLOCKED').length,
                },
                decisions, source_profile: null, source_profile_candidates: [], controlled_template: null,
              },
            },
          },
        }),
      },
      handoverTemplate: { recognize: async () => ({ ok: true, data: { recognized: false } }) },
    },
  };
  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const gwAction = (name, arg) => `data-act="${name}" data-arg="${esc(arg == null ? '' : arg)}"`;
  gwAction.on = (evt, name, arg) => `data-on-${evt}="${name}" data-arg="${esc(arg == null ? '' : arg)}"`;
  const sandbox = {
    window: win, console,
    t: (key, params) => String(key).replace(/\{(\w+)\}/g, (_, k) => (params && params[k] != null ? params[k] : '')),
    escapeHtml: esc,
    gwAction,
    gwRegisterActions: (map) => Object.assign(actions, map),
    // 只保留断言需要的信息：id、当前值、选项顺序
    gwSelect: (o) => `<select id="${esc(o.id)}" data-value="${esc(o.value)}" ${o.attrs || ''}>` +
      (o.options || []).map((opt) => `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`).join('') + '</select>',
    gwApiErr: (r, fallback) => fallback,
    icon: () => '',
    requestCapabilityToken: async () => null,
    showToast: () => {}, document: { getElementById: () => null },
  };
  win.window = win;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'operator-import-panel.js' });
  const panel = sandbox.window.GwOperatorImport;
  assert.ok(panel && typeof panel.render === 'function', '面板未导出 render');
  await panel.render(container, { processCode: 's1proc' });
  await actions['op.pickFile']();
  await new Promise((resolve) => setImmediate(resolve));
  return { html: container.innerHTML, actions };
}

const count = (text, needle) => text.split(needle).length - 1;
const selectOf = (html, id) => (html.match(new RegExp(`<select id="${id}"[^>]*>([\\s\\S]*?)</select>`)) || [])[0] || '';
const optionLabels = (selectHtml) => [...selectHtml.matchAll(/<option value="[^"]*">([^<]*)<\/option>/g)].map((m) => m[1]);

(async () => {
  const single = decision('TI-101', [candidate({ unit_options: [{ unit_code: 'K', display_label: 'K（开尔文）' }] })]);
  const multi = decision('TI-102', [candidate({ unit_options: [{ unit_code: 'K', display_label: 'K（开尔文）' }, { unit_code: '℃', display_label: '℃（摄氏度）' }] })]);
  const same = decision('PI-201', [candidate({ field_name: '塔顶压力', field_unit: 'MPa', unit_options: [{ unit_code: 'MPa', display_label: 'MPa' }] })]);
  const blocked = decision('XX-9', [candidate({ unit_options: [] })], 'BLOCKED');

  await test('① 需确认的位号只出现一次；「标记待管理员处理」只给已阻断的位号', async () => {
    const { html } = await renderWith([single, multi, same, blocked]);
    for (const tag of ['TI-101', 'TI-102', 'PI-201']) {
      assert.strictEqual(count(html, `>${tag}</div>`), 1, `${tag} 在确认页出现了 ${count(html, `>${tag}</div>`)} 次`);
    }
    assert.strictEqual(count(html, '以下位号需要逐列确认'), 0, '不应再有只读的「需要逐列确认」列表');
    assert.strictEqual(count(html, '标记待管理员处理'), 1, '「标记待管理员处理」应只对应 1 个已阻断位号');
    assert.ok(html.includes('以下位号已被阻断，无法自动处理') && html.includes('>XX-9</div>'), '已阻断段必须保留');
    assert.ok(html.includes('确认表头和来源单位'), '确认表必须保留');
  });

  await test('② 候选只有一个可选单位 → 自动选中', async () => {
    const { html } = await renderWith([single, multi, same]);
    assert.ok(/data-value="K"[^>]*data-on-change="op.setSourceUnit" data-arg="TI-101"|data-on-change="op.setSourceUnit" data-arg="TI-101"[^>]*data-value="K"|id="opSourceUnit_0" data-value="K"/.test(html),
      `TI-101 应自动选中唯一单位 K：${selectOf(html, 'opSourceUnit_0')}`);
  });

  await test('③ 字段有规范单位 → 规范单位排在单位下拉第一位', async () => {
    const { html } = await renderWith([multi]);
    const labels = optionLabels(selectOf(html, 'opSourceUnit_0'));
    assert.strictEqual(labels[0], '请选择源文件单位');
    assert.strictEqual(labels[1], '℃（摄氏度）', `规范单位应排第一：${labels.join(' | ')}`);
    assert.strictEqual(labels[2], 'K（开尔文）');
  });

  await test('④ 该挡的仍挡：唯一单位与规范单位不一致 → 只选单位，换算/停止仍须显式选择，确认按钮禁用', async () => {
    const { html } = await renderWith([single]);
    assert.ok(html.includes('单位不一致'), '应出现「单位不一致」处理方式选择');
    assert.ok(/data-value=""[^>]*data-on-change="op.setUnitAction"/.test(html) || /id="opUnitAction_0" data-value=""/.test(html), '处理方式不得被自动选中');
    assert.ok(/<button class="gw-btn primary" disabled data-act="op.confirmOperatorMappings"/.test(html), '未显式选择换算时确认按钮必须禁用');
  });

  await test('⑤ 有多个单位可选时不自动选（系统不瞎猜）', async () => {
    const { html } = await renderWith([multi]);
    assert.ok(/id="opSourceUnit_0" data-value=""/.test(html), `多个单位时应留空：${selectOf(html, 'opSourceUnit_0')}`);
    assert.ok(/<button class="gw-btn primary" disabled data-act="op.confirmOperatorMappings"/.test(html));
  });

  await test('⑥ 唯一单位与规范单位一致 → 自动放行，确认按钮可用', async () => {
    const { html } = await renderWith([same]);
    assert.ok(/id="opSourceUnit_0" data-value="MPa"/.test(html), '应自动选中 MPa');
    assert.ok(/<button class="gw-btn primary" data-act="op.confirmOperatorMappings"/.test(html), `全部就绪后确认按钮应可用：${(html.match(/<button class="gw-btn primary"[^>]*op.confirmOperatorMappings[^>]*>/) || [])[0]}`);
  });

  console.log(`[V68-S1-IMPORT-CONFIRM-ONCE] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
