/**
 * V6.2 H1 · 局部机理片段规范 — 门 TC62-MECH
 *
 * 反例重点：规范覆盖完整但未批准不得运行；缺参数/NaN/越域必须显式降级；
 * 方程只允许受限 AST；MECHANISM_SCHEMA 必须成为 G3 全局工件并钉住 UNIT_SET。
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const ok = (label) => { passed += 1; console.log('  ✓ ' + label); };
const throwsCode = (fn, code, label) => {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, label + ': 应抛出错误');
  assert(String(error.code || error.message).includes(code),
    label + ': 期望 ' + code + '，实际 ' + (error.code || error.message));
  ok(label);
};

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-h1-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'h1.db'));
    const db = database.getDatabase();
    const contract = require(path.join(ROOT, 'dist/shared/contracts/mechanism-fragment'));
    const service = require(path.join(ROOT, 'dist/services/mechanism-fragment-service')).mechanismFragmentService;
    const artifacts = require(path.join(ROOT, 'dist/services/artifact-version-service')).artifactVersionService;
    const versionContract = require(path.join(ROOT, 'dist/shared/contracts/artifact-version'));

    const catalog = service.listCatalog();
    assert.strictEqual(catalog.length, 7, 'H1 必须覆盖七类局部机理设备');
    assert.deepStrictEqual(
      catalog.map(item => item.equipment_class).sort(),
      [...contract.MECHANISM_EQUIPMENT_CLASSES].sort(),
      'H1 七类设备覆盖必须一一对应',
    );
    ok('TC62-MECH-001 七类设备模板覆盖');

    const schema = service.buildSchemaContent();
    assert.strictEqual(schema.contract, contract.MECHANISM_SCHEMA_CONTRACT);
    assert.strictEqual(schema.policy.nan_is_not_zero, true);
    assert.strictEqual(schema.policy.residual_is_not_mechanism, true);
    assert.strictEqual(schema.fragments.length, 7);
    ok('TC62-MECH-002 全局机理 schema 与安全政策');

    for (const fragment of catalog) {
      const checked = service.validate(fragment);
      assert.strictEqual(checked.approval_status, 'SPEC_ONLY');
      assert(checked.inputs.length > 0 && checked.states.length > 0 && checked.outputs.length > 0);
      assert(checked.equations.length > 0 && checked.parameters.length > 0);
      assert(checked.applicability.conditions.length > 0);
      assert.strictEqual(checked.degradation.length, contract.MECHANISM_FAILURE_CODES.length);
      for (const field of [...checked.inputs, ...checked.states, ...checked.outputs]) {
        assert(field.unit && field.dimension, '字段必须声明单位与量纲');
      }
      for (const parameter of checked.parameters) {
        assert(parameter.source.reference && parameter.unit && parameter.dimension, '参数必须带来源/单位/量纲');
      }
    }
    ok('TC62-MECH-003 输入/状态/方程/参数/适用域/降级字段完整');

    const template = JSON.parse(JSON.stringify(catalog[0]));
    template.fragment_id = 'h1-test-approved';
    template.approval_status = 'APPROVED';
    template.approval = {
      submitted_by: 'h1-engineer',
      reviewed_by: 'h1-reviewer',
      approved_by: 'h1-approver',
      approved_at: '2026-08-01T00:00:00.000Z',
      decision_note: 'TC62-MECH fixture',
    };
    template.inputs = [{
      field_code: 'temperature', role: 'INPUT', unit: '°C', dimension: 'Θ',
      required: true, description: 'fixture temperature',
    }];
    template.states = [{
      field_code: 'state_marker', role: 'STATE', unit: '1', dimension: '1',
      required: false, description: 'fixture state',
    }];
    template.outputs = [{
      field_code: 'temperature_out', role: 'OUTPUT', unit: '°C', dimension: 'Θ',
      required: true, description: 'fixture output',
    }];
    template.parameters = [{
      parameter_code: 'gain', unit: '1', dimension: '1', required: true,
      default_value: null,
      source: { kind: 'CALIBRATED', reference: 'TC62-MECH fixture', citation: null },
      valid_from: null, valid_to: null, uncertainty_abs: null, uncertainty_rel: null,
    }];
    template.equations = [{
      equation_code: 'fixture_gain',
      equation_kind: 'CONSTITUTIVE',
      expression: 'temperature * gain',
      expression_ast: {
        t: 'bin', op: '*',
        l: { t: 'field', code: 'temperature' },
        r: { t: 'field', code: 'gain' },
      },
      output_field_code: 'temperature_out',
      input_field_codes: ['temperature'],
      parameter_codes: ['gain'],
      output_unit: '°C',
      output_dimension: 'Θ',
    }];
    template.applicability.conditions = [{
      field_code: 'temperature', unit: '°C', min: -10, max: 100,
      inclusive_min: true, inclusive_max: true,
    }];
    assert.strictEqual(service.validate(template).approval_status, 'APPROVED');
    ok('TC62-MECH-004 APPROVED 修订必须带批准链');

    const notApproved = service.evaluate(catalog[0], { observations: {} });
    assert.strictEqual(notApproved.status, 'BLOCKED');
    assert(notApproved.failure_codes.includes('UNAPPROVED_REVISION'));
    assert.strictEqual(notApproved.mechanism_contribution, null);
    ok('TC62-MECH-005 SPEC_ONLY 不得伪装生产机理输出');

    const ready = service.evaluate(template, {
      observations: { temperature: { value: 20, unit: '°C', dimension: 'Θ' } },
      parameters: { gain: { value: 2, unit: '1', dimension: '1' } },
      baseline_available: true,
    });
    assert.strictEqual(ready.status, 'READY');
    assert.strictEqual(ready.outputs.temperature_out.value, 40);
    assert.strictEqual(ready.baseline_only, false);
    assert.strictEqual(ready.residual_contribution, null);
    assert(ready.canonical_hash && ready.canonical_hash.length === 64);
    ok('TC62-MECH-006 受限 AST 评估产生可复核机理贡献');

    const missingParameter = service.evaluate(template, {
      observations: { temperature: { value: 20, unit: '°C', dimension: 'Θ' } },
    });
    assert.strictEqual(missingParameter.status, 'BLOCKED');
    assert(missingParameter.failure_codes.includes('MISSING_PARAMETER'));
    ok('TC62-MECH-007 缺参数 fail-closed');

    const outside = service.evaluate(template, {
      observations: { temperature: { value: 120, unit: '°C', dimension: 'Θ' } },
      parameters: { gain: { value: 2, unit: '1', dimension: '1' } },
      baseline_available: true,
    });
    assert.strictEqual(outside.status, 'DEGRADED');
    assert(outside.failure_codes.includes('OUT_OF_DOMAIN'));
    assert.strictEqual(outside.baseline_only, true);
    assert.strictEqual(outside.mechanism_contribution, null);
    assert.deepStrictEqual(outside.outputs, {});
    ok('TC62-MECH-008 越域只回退基线，不补零/不发布机理值');

    const nanInput = service.evaluate(template, {
      observations: { temperature: { value: NaN, unit: '°C', dimension: 'Θ' } },
      parameters: { gain: { value: 2, unit: '1', dimension: '1' } },
    });
    assert.strictEqual(nanInput.status, 'BLOCKED');
    assert(nanInput.failure_codes.includes('NAN_INPUT'));
    ok('TC62-MECH-009 NaN 输入不当作零');

    const badAst = JSON.parse(JSON.stringify(template));
    badAst.equations[0].expression_ast.l.code = 'not_declared';
    throwsCode(() => service.validate(badAst), 'MECH_EQUATION_REFERENCE_UNKNOWN', 'TC62-MECH-010 方程引用白名单');

    const anchors = artifacts.ensureCurrentAnchors('H1-TEST', 'h1-fixture', db);
    const mechanismRow = artifacts.get(anchors.mechanism, db);
    assert(mechanismRow);
    assert.strictEqual(mechanismRow.kind, 'MECHANISM_SCHEMA');
    assert.strictEqual(mechanismRow.status, 'ACTIVE');
    assert.strictEqual(versionContract.ARTIFACT_KIND_SPECS.MECHANISM_SCHEMA.implemented, true);
    const edge = db.prepare('SELECT 1 FROM artifact_dependency_edges WHERE downstream_uid=? AND upstream_uid=?')
      .get(anchors.mechanism, anchors.units);
    assert(edge, 'MECHANISM_SCHEMA 必须钉住 UNIT_SET');
    const storedSchema = JSON.parse(mechanismRow.content_json);
    assert.strictEqual(storedSchema.fragments.length, 7);
    ok('TC62-MECH-011 MECHANISM_SCHEMA 登记并接入 UNIT_SET');

    console.log('V6.2 H1 mechanism passed: ' + passed + '/11');
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
