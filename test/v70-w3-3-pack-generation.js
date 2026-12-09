'use strict';
/**
 * W3-3 Q-205：用实际两个 CLI 在隔离目录重建随包资产，不能用源码字符串代替。
 * 先 npm run build，再 node test/v70-w3-3-pack-generation.js（有 Electron GUI 会话）。
 */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const assets = path.join(root, 'resources', 'industry-packs');
const { parsePackFile, computePackHash } = require('../dist/services/industry-pack-service');
const { BUNDLED_PACK_DIGESTS } = require('../dist/services/bundled-pack-digests');
const { hardenPackPayload } = require('../scripts/lib/pack-hardening');

const names = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.cgpack')).sort();
const read = (dir, name) => parsePackFile(fs.readFileSync(path.join(dir, name), 'utf8'));
const fingerprint = ({ manifest, payload }) => createHash('sha256')
  .update(JSON.stringify({ manifest, payload }), 'utf8').digest('hex');

function run(program, args) {
  const r = spawnSync(program, args, { cwd: root, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `${path.basename(args[0])} exit=${r.status}:\n${r.stdout}\n${r.stderr}`);
}

function quality({ payload: p }, file) {
  const byField = new Map(p.field_dictionary.map((f) => [f.field_code, f]));
  const classes = new Map(p.field_classification.map((c) => [c.field_code, c.classification]));
  // 与真实种子保持同口径：馏程是区间；长度、膨胀系数和热值没有相应枚举，不充作标量计量。
  const documentedUnknown = file === 'needle-coke-demo.cgpack' ? [
    'prod_light_hc_distillation', 'prod_needle_coke_crystallite_size', 'prod_needle_coke_cte', 'rm_fuel_gas_heat_value',
  ] : [];
  assert.deepEqual([...byField.values()].filter(f => f.quantity_kind === 'UNKNOWN').map(f => f.field_code).sort(),
    documentedUnknown, `${file} 未识别量类不能由单位后缀猜测`);
  for (const code of documentedUnknown) {
    const row = byField.get(code);
    assert.equal(row.standard_field_type, null, `${code} 不得进入标准量纲计算`);
    assert.equal(row.canonical_unit, null, `${code} 未知量类不能自封规范单位`);
    assert.equal(row.decision_role, 'UNKNOWN');
    assert.equal(row.is_manipulable, 0);
  }
  if (file === 'needle-coke-demo.cgpack') {
    const totals = [...byField.values()].filter(f => f.field_code.endsWith('_qty'));
    assert.equal(totals.length, 6);
    for (const row of totals) assert.equal(row.value_semantics, 'TOTAL', `${row.field_code} 是总量而非瞬时或化验值`);
  }
  // 循环比只知道量类；种子未声明编码口径，不能假设其按 1 或百分数记录。
  const unscaledRatio = file === 'needle-coke-demo.cgpack' ? 'recycle_ratio' : null;
  if (unscaledRatio) {
    const ratio = byField.get(unscaledRatio);
    assert.equal(ratio.quantity_kind, 'RATIO');
    assert.equal(ratio.unit, null);
    assert.equal(ratio.canonical_unit, null);
  }
  const noCanonicalUnit = new Set([...documentedUnknown, ...(unscaledRatio ? [unscaledRatio] : [])]);
  for (const [code, f] of byField) {
    assert.ok(['A', 'B', 'C'].includes(classes.get(code)), `${file}:${code} 未分级`);
    assert.equal(f.mapping_status, 'APPROVED', `${file}:${code} 未确认预置映射`);
    assert.ok(f.quantity_kind && (noCanonicalUnit.has(code) || f.canonical_unit), `${file}:${code} 缺语义列`);
  }
  const denied = new Set();
  for (const c of p.field_classification) {
    if (c.classification === 'C') {
      assert.ok(c.restore_whitelist === undefined || c.restore_whitelist === 0, `${file} C 类禁止还原白名单`);
      assert.ok(c.external_send_allowed === undefined || c.external_send_allowed === 0, `${file} C 类必须禁外发`);
      denied.add(c.field_code);
    }
    if (Object.hasOwn(c, 'external_send_allowed') && c.external_send_allowed !== 1) denied.add(c.field_code);
  }
  for (const row of p.node_metrics) {
    if (denied.has(row.field_code)) assert.equal(row.is_external_send, 0, `${file} 显式禁止外发不得变更`);
  }
  for (const r of p.constraint_rules || []) {
    if (r.rule_type === 'energy_constraint' && r.lower_bound == null && r.upper_bound == null
        && !r.binding && !r.binding_json && !r.binding_form) {
      assert.equal(r.enabled, 0, `${file}:${r.rule_code} 空壳能耗约束不可启用`);
    }
  }
  const defaults = new Map(p.instrument_precision_defaults.map((row) => [row.instrument_class, row.relative_precision]));
  assert.equal(defaults.get('FLOW'), 0.01, file);
  assert.equal(defaults.get('WEIGHING'), 0.005, file);
}

function checkPreservation() {
  const sample = {
    field_dictionary: [
      { field_code: 'demo_known', field_category: 'product', unit: 'mm', mapping_status: 'DRAFT', repeatability_r: null, repeatability_note: '待实验室确认' },
      { field_code: 'demo_unknown', field_category: 'product', unit: 'Nm³', mapping_status: 'REVOKED', mapping_confidence: 0 },
      { field_code: 'demo_curated', field_category: 'process', unit: 'kg/s', standard_field_type: 'flow', precision_abs: 0.25 },
      { field_code: 'demo_range', field_category: 'product', unit: '℃', quantity_kind: 'UNKNOWN', standard_field_type: null },
    ],
    field_classification: [{ field_code: 'demo_curated', classification: 'C' }],
    node_metrics: [{ field_code: 'demo_curated', is_external_send: 1 }],
    expression_rules: [{ name: '已审核', enabled: 0 }],
    constraint_rules: [
      { rule_type: 'energy_constraint', rule_code: 'empty', enabled: 1 },
      { rule_type: 'energy_constraint', rule_code: 'one-side', upper_bound: 1, enabled: 1 },
    ],
  };
  hardenPackPayload('fcc', sample);
  const [known, unknown, curated, range] = sample.field_dictionary;
  assert.equal(known.standard_field_type, 'length');
  assert.equal(known.repeatability_r, null);
  assert.equal(known.repeatability_note, '待实验室确认');
  assert.equal(known.mapping_status, 'DRAFT');
  assert.equal(known.mapping_confidence, 0);
  assert.equal(range.standard_field_type, null, '明确未定的馏程不能冒充温度标量');
  assert.equal(unknown.standard_field_type, undefined, '标况不是几何体积');
  assert.equal(unknown.mapping_status, 'REVOKED');
  assert.equal(unknown.mapping_confidence, 0);
  assert.equal(curated.standard_field_type, 'flow');
  assert.equal(curated.precision_abs, 0.25);
  assert.equal(sample.node_metrics[0].is_external_send, 0);
  assert.deepEqual(sample.expression_rules, [{ name: '已审核', enabled: 0 }]);
  assert.deepEqual(sample.constraint_rules.map((x) => [x.rule_code, x.enabled]), [['empty', 0], ['one-side', 1]]);
  const sealed = computePackHash(sample);
  hardenPackPayload('fcc', sample);
  assert.equal(computePackHash(sample), sealed, '加固须幂等');
}

function differences(shipped, regenerated) {
  const diffs = [];
  const { created_at: _shippedTime, ...shippedMeta } = shipped.manifest;
  const { created_at: _newTime, ...newMeta } = regenerated.manifest;
  if (computePackHash(shippedMeta) !== computePackHash(newMeta)) diffs.push('manifest');
  const keys = [...new Set([...Object.keys(shipped.payload), ...Object.keys(regenerated.payload)])];
  for (const key of keys) {
    if (computePackHash({ [key]: shipped.payload[key] }) !== computePackHash({ [key]: regenerated.payload[key] })) diffs.push(key);
  }
  return diffs;
}

checkPreservation();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-w33-pack-regeneration-'));
try {
  const shipped = names(assets);
  assert.equal(shipped.length, 19);
  assert.deepEqual(Object.keys(BUNDLED_PACK_DIGESTS).sort(), shipped, '信任清单必须逐个对应随包文件');
  run(process.execPath, ['scripts/build-industry-packs.js', '--out-dir', temp]);
  run(require('electron'), ['scripts/build-needle-coke-demo-pack.js', '--out-dir', temp]);
  assert.deepEqual(names(temp), shipped, '两个生成器恰好重建全部 19 包');
  const drift = [], failures = [];
  for (const file of shipped) {
    const old = read(assets, file), fresh = read(temp, file);
    assert.equal(fingerprint(old), BUNDLED_PACK_DIGESTS[file], `${file} 出厂摘要不匹配`);
    for (const pack of [old, fresh]) {
      try { quality(pack, file); } catch (e) { failures.push(e.message); }
    }
    const diff = differences(old, fresh);
    if (diff.length) drift.push(`${file}: ${diff.join(', ')}`);
  }
  assert.deepEqual(failures.concat(drift), [], '随包资产质量或重建一致性失配');
  console.log('W3-3 Q-205：实际重建 19/19 包；分级、C 类、空壳能耗、出厂摘要及手工修正保真通过。');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
