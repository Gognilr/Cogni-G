'use strict';

/* V6.1 B7 · 可解释自动映射决策引擎专项（TC61-AUTOMAP-001～010）。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const serviceSource = fs.readFileSync(
  path.join(root, 'src', 'services', 'automatic-mapping-decision-service.ts'),
  'utf8',
);
assert(!/external-model-call-service|ml-bridge-service|\bfetch\s*\(/i.test(serviceSource),
  'B7 必须完全本地执行，不得调用外部模型或网络');
assert(!/INSERT\s+INTO\s+(field_dictionary|cp_graph_node_metrics)/i.test(serviceSource),
  'B7 导入决策路径不得创建字段或图谱绑定');

const {
  AutomaticMappingDecisionService,
  AutomaticMappingError,
  computeAutomaticMappingHeaderFingerprint,
} = require(path.join(root, 'dist', 'services', 'automatic-mapping-decision-service'));

const DDL = `
  CREATE TABLE source_profiles (
    profile_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    process_code TEXT NOT NULL,
    source_system_code TEXT NOT NULL,
    source_system_name TEXT NOT NULL,
    plant_code TEXT,
    unit_code TEXT,
    file_name_regex TEXT NOT NULL,
    sheet_name TEXT,
    adapter_kind TEXT NOT NULL,
    layout TEXT NOT NULL,
    header_row INTEGER NOT NULL,
    header_fingerprint_sha256 TEXT,
    current_mapping_revision INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    PRIMARY KEY(profile_id, version)
  );
  CREATE TABLE source_profile_mapping_revisions (
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    status TEXT NOT NULL,
    PRIMARY KEY(profile_id, profile_version, mapping_revision)
  );
  CREATE TABLE source_profile_mappings (
    mapping_id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    profile_version INTEGER NOT NULL,
    mapping_revision INTEGER NOT NULL,
    process_code TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT NOT NULL,
    scale_factor REAL NOT NULL,
    offset_value REAL NOT NULL,
    source_unit TEXT,
    target_unit TEXT
  );
  CREATE TABLE field_dictionary (
    field_code TEXT PRIMARY KEY,
    field_name TEXT NOT NULL,
    unit TEXT,
    standard_field_type TEXT,
    process_code TEXT,
    aliases_json TEXT
  );
  CREATE TABLE field_type_dimensions (
    standard_field_type TEXT NOT NULL,
    m_exp REAL NOT NULL DEFAULT 0,
    l_exp REAL NOT NULL DEFAULT 0,
    t_exp REAL NOT NULL DEFAULT 0,
    theta_exp REAL NOT NULL DEFAULT 0,
    dimensionless INTEGER NOT NULL DEFAULT 0,
    pack_id TEXT
  );
  CREATE TABLE unit_conversions (
    from_unit TEXT NOT NULL,
    to_unit TEXT NOT NULL,
    factor REAL NOT NULL,
    offset REAL NOT NULL DEFAULT 0,
    dimension TEXT NOT NULL,
    pack_id TEXT
  );
  CREATE TABLE units (
    unit_code TEXT NOT NULL,
    display_label TEXT NOT NULL,
    group_label TEXT NOT NULL,
    dimension TEXT,
    convertible INTEGER NOT NULL DEFAULT 0,
    pack_id TEXT
  );
  CREATE TABLE cp_graph_nodes (
    node_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    node_code TEXT,
    process_code TEXT,
    is_active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE cp_graph_node_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    field_code TEXT NOT NULL,
    UNIQUE(node_id, field_code)
  );
`;

function profileId(suffix = '1') {
  return `11111111-1111-4111-8111-${String(suffix).padStart(12, '0')}`;
}

function createHarness(headers, options = {}) {
  const db = new Database(':memory:');
  db.exec(DDL);
  db.prepare(`INSERT INTO field_type_dimensions
    (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id)
    VALUES ('temperature',0,0,0,1,0,'builtin'),
           ('pressure',1,-1,-2,0,0,'builtin'),
           ('flow',1,0,-1,0,0,'builtin')`).run();
  for (const [unit, dimension] of [['c', 'temperature'], ['k', 'temperature'], ['kpa', 'pressure'], ['kg/h', 'flow']]) {
    db.prepare(`INSERT INTO units(unit_code,display_label,group_label,dimension,convertible,pack_id)
      VALUES (?,?,?,?,1,'builtin')`).run(unit, unit, dimension, dimension);
    db.prepare(`INSERT INTO unit_conversions(from_unit,to_unit,factor,offset,dimension,pack_id)
      VALUES (?,?,?,?,?,'builtin')`).run(
      unit,
      dimension === 'temperature' ? 'c' : dimension === 'pressure' ? 'pa' : 'kg/s',
      1,
      0,
      dimension,
    );
  }
  const fields = [
    ['temp_a', '反应器温度', 'c', 'temperature', 'PROC-A', ['TIC-101', '反应温度']],
    ['pressure_a', '反应器压力', 'kpa', 'pressure', 'PROC-A', ['PI-201', '反应压力']],
    ['temp_b', '二线温度', 'c', 'temperature', 'PROC-B', ['跨工艺温度']],
    ['unbound_a', '未绑温度', 'c', 'temperature', 'PROC-A', ['未绑位号']],
    ['ambiguous_a', '候选甲', 'c', 'temperature', 'PROC-A', ['共享别名']],
    ['ambiguous_b', '候选乙', 'c', 'temperature', 'PROC-A', ['共享别名']],
  ];
  for (const field of fields) {
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,standard_field_type,process_code,aliases_json)
      VALUES (?,?,?,?,?,?)`).run(...field.slice(0, 5), JSON.stringify(field[5]));
  }
  for (const node of [
    ['node-a', '一线反应器', 'R-101', 'PROC-A'],
    ['node-a2', '一线分离器', 'V-101', 'PROC-A'],
    ['node-b', '二线反应器', 'R-201', 'PROC-B'],
  ]) {
    db.prepare(`INSERT INTO cp_graph_nodes(node_id,display_name,node_code,process_code)
      VALUES (?,?,?,?)`).run(...node);
  }
  for (const binding of [
    ['node-a', 'temp_a'],
    ['node-a', 'pressure_a'],
    ['node-a2', 'ambiguous_a'],
    ['node-a2', 'ambiguous_b'],
    ['node-b', 'temp_b'],
  ]) {
    db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES (?,?)').run(...binding);
  }
  const fingerprint = computeAutomaticMappingHeaderFingerprint(headers);
  const id = profileId(options.profileSuffix || '1');
  db.prepare(`INSERT INTO source_profiles
    (profile_id,version,process_code,source_system_code,source_system_name,plant_code,unit_code,
     file_name_regex,sheet_name,adapter_kind,layout,header_row,header_fingerprint_sha256,
     current_mapping_revision,status)
    VALUES (?,1,'PROC-A','DCS-A','DCS A','PLANT-1','UNIT-1','^DCS_[0-9]{8}\\.csv$',
            NULL,'csv','wide',1,?,1,'approved')`).run(id, fingerprint);
  db.prepare(`INSERT INTO source_profile_mapping_revisions
    (profile_id,profile_version,mapping_revision,status) VALUES (?,1,1,'approved')`).run(id);
  const mappings = options.mappings || [];
  mappings.forEach((mapping, index) => {
    db.prepare(`INSERT INTO source_profile_mappings
      (mapping_id,profile_id,profile_version,mapping_revision,process_code,raw_tag,
       raw_tag_normalized,field_code,scale_factor,offset_value,source_unit,target_unit)
      VALUES (?,?,1,1,'PROC-A',?,?,?,?,?,?,?)`).run(
      `mapping-${index}`,
      id,
      mapping.raw_tag,
      mapping.raw_tag.normalize('NFKC').trim().toUpperCase(),
      mapping.field_code,
      mapping.scale_factor ?? 1,
      mapping.offset_value ?? 0,
      mapping.source_unit ?? null,
      mapping.target_unit ?? null,
    );
  });
  const service = new AutomaticMappingDecisionService(db, options.templateResolver);
  return { db, service, profileId: id, fingerprint };
}

function preview(columns, overrides = {}) {
  return {
    file_name: 'DCS_20260729.csv',
    process_code: 'PROC-A',
    adapter_kind: 'csv',
    layout: 'wide',
    sheet_name: null,
    header_row: 1,
    source_system_code: 'DCS-A',
    plant_code: 'PLANT-1',
    unit_code: 'UNIT-1',
    headers: columns.map(column => column.raw_tag),
    columns,
    ...overrides,
  };
}

function decision(plan, rawTag) {
  return plan.decisions.find(item => item.raw_tag === rawTag);
}

// TC61-AUTOMAP-001：已审批 profile exact 是第一优先级且可自动应用。
{
  const harness = createHarness(['TIC-100'], {
    mappings: [{
      raw_tag: 'TIC-100',
      field_code: 'temp_a',
      source_unit: 'c',
      target_unit: 'c',
    }],
  });
  const plan = harness.service.buildPlan(preview([
    { raw_tag: 'TIC-100', source_unit: 'c', sample_values: [181.2, 182.0] },
  ]));
  const row = decision(plan, 'TIC-100');
  assert.strictEqual(row.disposition, 'AUTO_APPLY');
  assert.strictEqual(row.method, 'APPROVED_PROFILE_EXACT');
  assert.strictEqual(row.reason.code, 'APPROVED_PROFILE_EXACT');
  assert.strictEqual(row.applied_mapping.field_code, 'temp_a');
  assert(row.evidence.some(item => item.kind === 'MAPPING_REVISION'));
  assert.strictEqual(plan.local_only, true);
  harness.db.close();
}

// TC61-AUTOMAP-002：已审批受控模板由服务端 resolver 提供，精确命中可自动应用。
{
  let resolverInput = null;
  const headers = ['PI-200'];
  const fingerprint = computeAutomaticMappingHeaderFingerprint(headers);
  const id = profileId('2');
  const templateResolver = {
    resolve(input) {
      resolverInput = input;
      return {
        template_id: 'controlled-template-pressure',
        template_version: 3,
        status: 'approved',
        profile_id: id,
        profile_version: 1,
        process_code: 'PROC-A',
        header_fingerprint_sha256: fingerprint,
        mappings: [{
          source_header: 'PI-200',
          field_code: 'pressure_a',
          scale_factor: 1,
          offset_value: 0,
          source_unit: 'kpa',
          target_unit: 'kpa',
        }],
      };
    },
  };
  const harness = createHarness(headers, { profileSuffix: '2', templateResolver });
  const plan = harness.service.buildPlan(preview([
    { raw_tag: 'PI-200', source_unit: 'kpa', sample_values: [210] },
  ]));
  const row = decision(plan, 'PI-200');
  assert.strictEqual(row.disposition, 'AUTO_APPLY');
  assert.strictEqual(row.method, 'APPROVED_TEMPLATE_EXACT');
  assert.strictEqual(row.applied_mapping.template_id, 'controlled-template-pressure');
  assert.strictEqual(row.applied_mapping.template_version, 3);
  assert.strictEqual(plan.controlled_template.template_id, 'controlled-template-pressure');
  assert.deepStrictEqual(resolverInput.headers, headers);
  harness.db.close();
}

// TC61-AUTOMAP-003：字段名/aliases/规范化位号只形成候选，绝不自动落库。
for (const [rawTag, expectedMethod] of [
  ['反应温度', 'FIELD_ALIAS'],
  ['temp-a', 'NORMALIZED_TAG'],
  ['反应器温度', 'FIELD_NAME'],
]) {
  const harness = createHarness([rawTag]);
  const row = decision(harness.service.buildPlan(preview([
    { raw_tag: rawTag, source_unit: 'c', sample_values: [180] },
  ])), rawTag);
  assert.strictEqual(row.disposition, 'NEEDS_CONFIRMATION');
  assert.strictEqual(row.method, expectedMethod);
  assert.strictEqual(row.applied_mapping, null);
  assert.strictEqual(row.reason.code, 'NAME_OR_ALIAS_CANDIDATE');
  harness.db.close();
}

// TC61-AUTOMAP-004：单位量纲冲突直接阻断。
{
  const harness = createHarness(['反应温度']);
  const row = decision(harness.service.buildPlan(preview([
    { raw_tag: '反应温度', source_unit: 'kpa', sample_values: [180] },
  ])), '反应温度');
  assert.strictEqual(row.disposition, 'BLOCKED');
  assert.strictEqual(row.reason.code, 'DIMENSION_CONFLICT');
  assert(row.candidates[0].conflicts.some(item => item.code === 'DIMENSION_CONFLICT'));
  harness.db.close();
}

// TC61-AUTOMAP-005：跨工艺候选直接阻断。
{
  const harness = createHarness(['跨工艺温度']);
  const row = decision(harness.service.buildPlan(preview([
    { raw_tag: '跨工艺温度', source_unit: 'c' },
  ])), '跨工艺温度');
  assert.strictEqual(row.disposition, 'BLOCKED');
  assert.strictEqual(row.reason.code, 'PROCESS_CONFLICT');
  harness.db.close();
}

// TC61-AUTOMAP-006：未绑当前工艺图谱直接阻断。
{
  const harness = createHarness(['未绑位号']);
  const row = decision(harness.service.buildPlan(preview([
    { raw_tag: '未绑位号', source_unit: 'c' },
  ])), '未绑位号');
  assert.strictEqual(row.disposition, 'BLOCKED');
  assert.strictEqual(row.reason.code, 'UNBOUND_FIELD');
  harness.db.close();
}

// TC61-AUTOMAP-007：一对多候选必须阻断并完整返回候选证据。
{
  const harness = createHarness(['共享别名']);
  const row = decision(harness.service.buildPlan(preview([
    { raw_tag: '共享别名', source_unit: 'c', sample_values: [170] },
  ])), '共享别名');
  assert.strictEqual(row.disposition, 'BLOCKED');
  assert.strictEqual(row.reason.code, 'AMBIGUOUS_MATCH');
  assert.deepStrictEqual(row.candidates.map(item => item.field_code), ['ambiguous_a', 'ambiguous_b']);
  assert(row.candidates.every(item => item.graph_nodes.length === 1));
  harness.db.close();
}

// TC61-AUTOMAP-008：未知列只返回管理员处理；决策过程不得创建字段或图谱事实。
{
  const harness = createHarness(['UNKNOWN-TAG']);
  const beforeFields = harness.db.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n;
  const beforeBindings = harness.db.prepare('SELECT COUNT(*) AS n FROM cp_graph_node_metrics').get().n;
  const row = decision(harness.service.buildPlan(preview([
    { raw_tag: 'UNKNOWN-TAG', source_unit: 'c', sample_values: [1] },
  ])), 'UNKNOWN-TAG');
  assert.strictEqual(row.disposition, 'BLOCKED');
  assert.strictEqual(row.reason.code, 'UNMAPPED_TAG');
  assert.strictEqual(harness.db.prepare('SELECT COUNT(*) AS n FROM field_dictionary').get().n, beforeFields);
  assert.strictEqual(harness.db.prepare('SELECT COUNT(*) AS n FROM cp_graph_node_metrics').get().n, beforeBindings);
  harness.db.close();
}

// TC61-AUTOMAP-009：无来源、弱/漂移指纹和多来源命中均阻断，renderer 不能自选 profile 绕过。
{
  const harness = createHarness(['反应温度']);
  let row = decision(harness.service.buildPlan(preview([
    { raw_tag: '反应温度', source_unit: 'c' },
  ], { file_name: 'UNKNOWN.csv' })), '反应温度');
  assert.strictEqual(row.reason.code, 'SOURCE_PROFILE_NOT_MATCHED');

  harness.db.prepare('UPDATE source_profiles SET header_fingerprint_sha256=?')
    .run('f'.repeat(64));
  row = decision(harness.service.buildPlan(preview([
    { raw_tag: '反应温度', source_unit: 'c' },
  ])), '反应温度');
  assert.strictEqual(row.reason.code, 'SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED');

  const fingerprint = computeAutomaticMappingHeaderFingerprint(['反应温度']);
  harness.db.prepare('UPDATE source_profiles SET header_fingerprint_sha256=?').run(fingerprint);
  harness.db.prepare(`INSERT INTO source_profiles
    (profile_id,version,process_code,source_system_code,source_system_name,plant_code,unit_code,
     file_name_regex,sheet_name,adapter_kind,layout,header_row,header_fingerprint_sha256,
     current_mapping_revision,status)
    SELECT ?,1,process_code,source_system_code,'DCS A duplicate',plant_code,unit_code,
           file_name_regex,sheet_name,adapter_kind,layout,header_row,header_fingerprint_sha256,0,status
      FROM source_profiles WHERE profile_id=?`).run(profileId('9'), harness.profileId);
  row = decision(harness.service.buildPlan(preview([
    { raw_tag: '反应温度', source_unit: 'c' },
  ])), '反应温度');
  assert.strictEqual(row.reason.code, 'SOURCE_PROFILE_AMBIGUOUS');
  harness.db.close();
}

// TC61-AUTOMAP-010：确定性规则冲突、重复来源列和伪造“approved”模板均不得静默应用。
{
  const headers = ['TIC-100'];
  const fingerprint = computeAutomaticMappingHeaderFingerprint(headers);
  const id = profileId('10');
  const harness = createHarness(headers, {
    profileSuffix: '10',
    mappings: [{
      raw_tag: 'TIC-100',
      field_code: 'temp_a',
      source_unit: 'c',
      target_unit: 'c',
    }],
    templateResolver: {
      resolve() {
        return {
          template_id: 'conflicting-template',
          template_version: 1,
          status: 'approved',
          profile_id: id,
          profile_version: 1,
          process_code: 'PROC-A',
          header_fingerprint_sha256: fingerprint,
          mappings: [{
            source_header: 'TIC-100',
            field_code: 'pressure_a',
            scale_factor: 1,
            offset_value: 0,
            source_unit: 'c',
            target_unit: 'kpa',
          }],
        };
      },
    },
  });
  let row = decision(harness.service.buildPlan(preview([
    { raw_tag: 'TIC-100', source_unit: 'c' },
  ])), 'TIC-100');
  assert.strictEqual(row.reason.code, 'DETERMINISTIC_RULE_CONFLICT');
  assert.strictEqual(row.applied_mapping, null);
  harness.db.close();

  const duplicateHarness = createHarness(['TIC-100', ' tic-100 '], {
    mappings: [{
      raw_tag: 'TIC-100',
      field_code: 'temp_a',
      source_unit: 'c',
      target_unit: 'c',
    }],
  });
  const duplicatePlan = duplicateHarness.service.buildPlan(preview([
    { raw_tag: 'TIC-100', source_unit: 'c' },
    { raw_tag: ' tic-100 ', source_unit: 'c' },
  ]));
  assert(duplicatePlan.decisions.every(item => item.reason.code === 'DUPLICATE_RAW_TAG'));
  duplicateHarness.db.close();

  const fakeHarness = createHarness(['PI-200'], {
    profileSuffix: '11',
    templateResolver: {
      resolve(input) {
        return {
          template_id: 'draft-template',
          template_version: 1,
          status: 'draft',
          profile_id: input.profile_id,
          profile_version: input.profile_version,
          process_code: input.process_code,
          header_fingerprint_sha256: input.header_fingerprint_sha256,
          mappings: [],
        };
      },
    },
  });
  assert.throws(
    () => fakeHarness.service.buildPlan(preview([{ raw_tag: 'PI-200', source_unit: 'kpa' }])),
    error => error instanceof AutomaticMappingError && error.errorCode === 'AUTOMAP_TEMPLATE_NOT_CONTROLLED',
  );
  fakeHarness.db.close();
}

console.log('V6.1 B7 automatic mapping tests passed (TC61-AUTOMAP-001~010)');
