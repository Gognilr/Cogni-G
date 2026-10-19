'use strict';
const assert = require('assert');
const { loadRenderer } = require('./helpers/renderer-vm');

function modules() {
  return { processGraphState: { get: () => null }, processGraphView: {
    allowedModes: () => ['run'], canAccess: () => true, defaultMode: () => 'run',
    definitions: { run: { labelKey: '运行视图', descriptionKey: '查看工艺图谱' } },
  } };
}

async function main() {
  const ui = loadRenderer(['src/renderer/pages/pg-node-types.js', 'src/renderer/pages/page-process-graph.js'], {
    document: { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
    window: {
      GwFeatureModules: modules(),
      api: { measurement: {
        get: async () => ({ ok: true, data: {
          field_code: 'fcc_riser_outlet_temp', field_name: '提升管出口温度与反应区温度测点', unit: '℃',
          instrument_role: 'PV', measurement_status: 'ACTIVE',
        } }),
        evaluateBinding: async () => ({ ok: true, data: { allowed: true, reasons: [] } }),
        select: async () => ({ ok: true, data: { state: 'AVAILABLE', evidence_grade: 'A', value: 520, source_profile_id: 'FCC' } }),
        listExceptions: async () => ({ ok: true, data: [] }),
      } },
    },
  });

  await ui.call('pgMetricEditMeasurement', 'node-1', 'fcc_riser_outlet_temp');
  const editor = ui.modals.at(-1).body;
  assert.ok(editor.includes('过程变量（测量值）'), 'U7_INSTRUMENT_ROLE_USES_CHINESE_LABEL');
  assert.ok(editor.includes('在用'), 'U7_MEASUREMENT_STATUS_USES_CHINESE_LABEL');
  assert.ok(!/>(?:PV|SP|OP|MODE|NONE|ACTIVE|MAINTENANCE|OUT_OF_SERVICE|UNKNOWN)</.test(editor), 'U7_FORM_OPTIONS_MUST_NOT_EXPOSE_ENUM_CODES');
  assert.ok(editor.includes('value="PV"') && editor.includes('value="NONE"'), 'U7_INSTRUMENT_ROLE_SUBMITS_EXISTING_CODES');
  assert.ok(editor.includes('value="ACTIVE"') && editor.includes('value="UNKNOWN"'), 'U7_MEASUREMENT_STATUS_SUBMITS_EXISTING_CODES');

  await ui.call('pgMetricInspectState', 'node-1', 'fcc_riser_outlet_temp', 'fcc');
  const evidence = ui.modals.at(-1);
  assert.ok(evidence.title.includes('提升管出口温度与反应区温度测点'), 'U7_MEASUREMENT_EVIDENCE_TITLE_USES_HUMAN_NAME');
  assert.ok(evidence.body.includes('提升管出口温度与反应区温度测点'), 'U7_MEASUREMENT_EVIDENCE_BODY_USES_HUMAN_NAME');
  assert.ok(evidence.body.includes('字段编码：fcc_riser_outlet_temp'), 'U7_MEASUREMENT_EVIDENCE_CODE_REMAINS_SECONDARY_IDENTIFIER');

  const badge = ui.call('_pgMetricBadgeHtml', {
    field_code: 'fcc_riser_outlet_temp', field_name: '提升管出口温度与反应区温度测点', unit: '℃',
    instrument_role: 'PV', measurement_status: 'ACTIVE',
  }, 'node-1', false);
  assert.ok(badge.includes('提升管出口温度与反应区温度测点'), 'U7_MEASUREMENT_NAME_REMAINS_READABLE');
  assert.ok(!badge.includes('fcc_riser_outlet_temp'), 'U7_VISIBLE_BADGE_MUST_NOT_EXPOSE_FIELD_CODE');

  const picker = ui.call('_pgFieldPickerListHtml', [{
    field_code: 'fcc_riser_outlet_temp', field_name: '提升管出口温度与反应区温度测点',
    field_category: 'process', unit: '℃',
  }], new Set(), 'node-1', '工艺参数', new Set());
  const visibleText = (html) => html.replace(/<[^>]*>/g, '');
  assert.ok(picker.includes('提升管出口温度与反应区温度测点'), 'U7_PICKER_USES_HUMAN_FIELD_NAME');
  assert.ok(!visibleText(picker).includes('fcc_riser_outlet_temp'), 'U7_PICKER_MUST_NOT_EXPOSE_FIELD_CODE');
  assert.ok(picker.includes('data-arg="node-1,fcc_riser_outlet_temp"'), 'U7_PICKER_BIND_ACTION_RETAINS_INTERNAL_FIELD_ID');

  const flowSelect = ui.call('_pgFlowFieldSelectHtml', 'flow-field', 'flow_001', [
    { field_code: 'flow_001', field_name: '提升管进料流量', unit: 't/h' },
  ]);
  assert.ok(flowSelect.includes('提升管进料流量 (t/h)') && !visibleText(flowSelect).includes('flow_001'), 'U7_FLOW_FIELD_OPTION_USES_NAME_AND_UNIT');

  assert.ok(badge.includes('white-space:normal;overflow-wrap:anywhere'), 'U7_LONG_MEASUREMENT_NAME_MUST_WRAP_WITHOUT_CLIPPING');

  console.log('[V69-U7-GRAPH-HUMAN-LANGUAGE] 15/15 passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
