'use strict';

/* V6.1 B7 · historian 服务端受控 preview 运行时接线专项。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const electronModule = require('electron');
// 变量名不再受静态守卫约束：scripts/test-exit-code-census.js 自 V6.5 R32 起改为
// 解析绑定到 electron `app` 的标识符再找 `.exit(`，`electronApp.exit()` 等改名写法
// 同样被认可。此处保留 `app` 只是沿用既有写法，不是为了迁就门。
const app = electronModule && typeof electronModule === 'object'
  ? electronModule.app
  : null;

const root = path.resolve(__dirname, '..');
const {
  HistorianImportService,
} = require(path.join(root, 'dist', 'services', 'historian-import-service'));
const {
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
  CREATE TABLE historian_mapping_templates (
    template_id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_name TEXT NOT NULL,
    header_sig TEXT NOT NULL,
    mapping_json TEXT NOT NULL,
    source_hint TEXT,
    process_code TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE historian_import_batches (
    batch_id INTEGER PRIMARY KEY,
    file_sha256 TEXT NOT NULL,
    process_code TEXT NOT NULL,
    imported_at TEXT NOT NULL
  );
  CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY,
    action_target_id INTEGER,
    action_target_type TEXT,
    action_code TEXT,
    detail_json TEXT
  );
`;

function createDatabase() {
  const db = new Database(':memory:');
  db.exec(DDL);
  db.prepare(`INSERT INTO field_type_dimensions
    (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id)
    VALUES ('temperature',0,0,0,1,0,'builtin')`).run();
  db.prepare(`INSERT INTO units
    (unit_code,display_label,group_label,dimension,convertible,pack_id)
    VALUES ('c','°C','temperature','temperature',1,'builtin')`).run();
  db.prepare(`INSERT INTO unit_conversions
    (from_unit,to_unit,factor,offset,dimension,pack_id)
    VALUES ('c','c',1,0,'temperature','builtin')`).run();
  for (const field of [
    ['temp_a', '反应温度', 'c', 'temperature', 'PROC-A', ['TIC-100']],
    ['pressure_a', '反应压力', null, null, 'PROC-A', []],
    ['batch_no', '业务批号', null, null, 'PROC-A', []],
  ]) {
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,standard_field_type,process_code,aliases_json)
      VALUES (?,?,?,?,?,?)`).run(...field.slice(0, 5), JSON.stringify(field[5]));
  }
  db.prepare(`INSERT INTO cp_graph_nodes
    (node_id,display_name,node_code,process_code) VALUES ('node-a','一线反应器','R-101','PROC-A')`).run();
  for (const fieldCode of ['temp_a', 'pressure_a', 'batch_no']) {
    db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES (?,?)')
      .run('node-a', fieldCode);
  }
  return db;
}

function addProfile(db, {
  id,
  fileName,
  headers,
  layout,
  mappings,
}) {
  const fingerprint = computeAutomaticMappingHeaderFingerprint(headers);
  const regex = `^${fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  db.prepare(`INSERT INTO source_profiles
    (profile_id,version,process_code,source_system_code,source_system_name,plant_code,unit_code,
     file_name_regex,sheet_name,adapter_kind,layout,header_row,header_fingerprint_sha256,
     current_mapping_revision,status)
    VALUES (?,1,'PROC-A','DCS-A','DCS A','PLANT-1','UNIT-1',?,NULL,'csv',?,1,?,
            ?,'approved')`).run(id, regex, layout, fingerprint, mappings.length > 0 ? 1 : 0);
  if (mappings.length === 0) return fingerprint;
  db.prepare(`INSERT INTO source_profile_mapping_revisions
    (profile_id,profile_version,mapping_revision,status) VALUES (?,1,1,'approved')`).run(id);
  mappings.forEach((mapping, index) => {
    db.prepare(`INSERT INTO source_profile_mappings
      (mapping_id,profile_id,profile_version,mapping_revision,process_code,raw_tag,
       raw_tag_normalized,field_code,scale_factor,offset_value,source_unit,target_unit)
      VALUES (?,?,1,1,'PROC-A',?,?,?,1,0,?,?)`).run(
      `${id}-mapping-${index}`,
      id,
      mapping.rawTag,
      mapping.rawTag.normalize('NFKC').trim().toUpperCase(),
      mapping.fieldCode,
      mapping.sourceUnit || null,
      mapping.targetUnit || null,
    );
  });
  return fingerprint;
}

function mappingContext(layout, extra = {}) {
  return {
    processCode: 'PROC-A',
    layout,
    sourceSystemCode: 'DCS-A',
    plantCode: 'PLANT-1',
    unitCode: 'UNIT-1',
    ...extra,
  };
}

async function main() {
  const tempDir = process.env.B7_GATE_RUN_DIR || fs.mkdtempSync('E:/CogniG-scratch/cogni-v61-b7-runtime-');
  const databases = [];
  try {
    // 旧 preview 调用不要求 process/source 上下文，也不改变既有返回字段。
    const wideFile = path.join(tempDir, 'DCS_20260729.csv');
    const wideText = [
      'timestamp,TIC-100',
      '2026-07-29 00:00:00,350',
      '2026-07-29 00:01:00,351',
    ].join('\n');
    fs.writeFileSync(wideFile, wideText, 'utf8');
    const wideDb = createDatabase();
    databases.push(wideDb);
    const wideHeaders = ['timestamp', 'TIC-100'];
    addProfile(wideDb, {
      id: '11111111-1111-4111-8111-000000000101',
      fileName: path.basename(wideFile),
      headers: wideHeaders,
      layout: 'wide',
      mappings: [{ rawTag: 'TIC-100', fieldCode: 'temp_a', sourceUnit: 'c', targetUnit: 'c' }],
    });
    const wideService = new HistorianImportService(() => wideDb);
    const legacyPreview = await wideService.previewFile(wideFile);
    assert.strictEqual(legacyPreview.inferredLayout, 'wide');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(legacyPreview, 'automaticMapping'), false);

    // renderer 即使夹带伪造 fingerprint/profile/headers/columns/sample values 也必须被忽略。
    const controlledPreview = await wideService.previewFile(wideFile, {
      automaticMapping: mappingContext('wide', {
        fingerprint: 'f'.repeat(64),
        profileId: 'renderer-forged-profile',
        headers: ['FORGED'],
        columns: [{ raw_tag: 'FORGED', sample_values: [999] }],
      }),
    });
    assert.strictEqual(controlledPreview.automaticMapping.status, 'READY');
    const widePlan = controlledPreview.automaticMapping.plan;
    assert.strictEqual(
      widePlan.header_fingerprint_sha256,
      computeAutomaticMappingHeaderFingerprint(wideHeaders),
    );
    assert.strictEqual(
      controlledPreview.fileSha256,
      crypto.createHash('sha256').update(Buffer.from(wideText, 'utf8')).digest('hex'),
    );
    assert.deepStrictEqual(widePlan.decisions.map(item => item.raw_tag), ['TIC-100']);
    assert.deepStrictEqual(widePlan.decisions[0].candidates[0].sample_values, ['350', '351']);
    assert.strictEqual(widePlan.decisions[0].disposition, 'AUTO_APPLY');
    assert.strictEqual(
      widePlan.source_profile.profile_id,
      '11111111-1111-4111-8111-000000000101',
    );

    // Duplicate lookup uses the same explicit database as mapping preview.
    // The application-global database is deliberately not initialized here.
    wideDb.prepare('INSERT INTO historian_import_batches VALUES (73,?,?,?)')
      .run(controlledPreview.fileSha256,'PROC-A','2026-07-29 01:02:03');
    wideDb.prepare('INSERT INTO audit_logs VALUES (1,73,?,?,?)')
      .run('historian_batch','HISTORIAN_IMPORT',JSON.stringify({inserted:17,unmapped_tags:2}));
    const duplicatePreview=await wideService.previewFile(wideFile,{automaticMapping:mappingContext('wide')});
    assert.deepStrictEqual(duplicatePreview.duplicate,{batchId:73,importedAt:'2026-07-29 01:02:03',insertedSamples:17,unmappedTagCount:2},'T12_PREVIEW_USES_INJECTED_DATABASE_RECEIPT');
    assert.strictEqual(duplicatePreview.automaticMapping,undefined,'T12_DUPLICATE_SKIPS_MAPPING');
    const isolatedDb=createDatabase();databases.push(isolatedDb);
    const isolatedPreview=await new HistorianImportService(()=>isolatedDb).previewFile(wideFile,{automaticMapping:mappingContext('wide')});
    assert.strictEqual(isolatedPreview.duplicate,undefined,'T12_PREVIEW_DOES_NOT_LEAK_OTHER_DATABASE_RECEIPT');
    console.log('PASS T12_PREVIEW_USES_INJECTED_DATABASE_RECEIPT; T12_PREVIEW_DOES_NOT_LEAK_OTHER_DATABASE_RECEIPT');

    // enabled 旧模板没有 approved/profile/version 治理证据，不能成为自动应用来源。
    const legacyTemplateFile = path.join(tempDir, 'DCS_LEGACY.csv');
    fs.writeFileSync(
      legacyTemplateFile,
      'timestamp,PI-200\n2026-07-29 00:00:00,101\n',
      'utf8',
    );
    const legacyTemplateDb = createDatabase();
    databases.push(legacyTemplateDb);
    const legacyHeaders = ['timestamp', 'PI-200'];
    addProfile(legacyTemplateDb, {
      id: '11111111-1111-4111-8111-000000000102',
      fileName: path.basename(legacyTemplateFile),
      headers: legacyHeaders,
      layout: 'wide',
      mappings: [],
    });
    legacyTemplateDb.prepare(`INSERT INTO historian_mapping_templates
      (template_name,header_sig,mapping_json,source_hint,process_code,enabled)
      VALUES ('旧启用模板',?,?,'legacy','PROC-A',1)`).run(
      computeAutomaticMappingHeaderFingerprint(legacyHeaders),
      JSON.stringify([{ source_header: 'PI-200', field_code: 'pressure_a' }]),
    );
    const legacyTemplateService = new HistorianImportService(() => legacyTemplateDb);
    const legacyTemplatePreview = await legacyTemplateService.previewFile(legacyTemplateFile, {
      automaticMapping: mappingContext('wide'),
    });
    assert.strictEqual(legacyTemplatePreview.automaticMapping.status, 'READY');
    assert.strictEqual(legacyTemplatePreview.automaticMapping.plan.controlled_template, null);
    assert.notStrictEqual(
      legacyTemplatePreview.automaticMapping.plan.decisions[0].disposition,
      'AUTO_APPLY',
    );

    // R37/F5: logical tag columns are derived from actual rows on the server; renderer headers remain forbidden.
    const longFile = path.join(tempDir, 'DCS_LONG.csv');
    fs.writeFileSync(
      longFile,
      [
        'timestamp,tag,value',
        '2026-07-29 00:00:00,TIC-100,350',
        '2026-07-29 00:01:00,TIC-100,351',
      ].join('\n'),
      'utf8',
    );
    const longPreview = await wideService.previewFile(longFile, {
      automaticMapping: mappingContext('long'),
    });
    assert.strictEqual(longPreview.automaticMapping.status, 'READY', 'F5_LONG_COLUMNS_FROM_SERVER_ROWS');
    assert.deepStrictEqual(longPreview.header,['timestamp','tag','value'],'physical file header remains available for review');
    assert.deepStrictEqual(longPreview.automaticMapping.plan.decisions.map(item=>item.raw_tag),['TIC-100']);
    assert.strictEqual(longPreview.automaticMapping.plan.header_fingerprint_sha256,
      computeAutomaticMappingHeaderFingerprint(['TIC-100']),'logical column identity must use the complete server-derived tag set');
    assert.ok(longPreview.automaticMapping.plan.decisions[0].candidates.some(candidate=>
      JSON.stringify(candidate.sample_values)===JSON.stringify([350,351])),'row values must come from this file');
    const lateTagFile=path.join(tempDir,'DCS_LONG_LATE.csv');
    fs.writeFileSync(lateTagFile,['timestamp,tag,value',
      ...Array.from({length:220},()=> '2026-07-29 00:00:00,TIC-100,350'),
      '2026-07-29 00:01:00,UNMAPPED-LATE,42'].join('\n'));
    const late=await wideService.previewFile(lateTagFile,{automaticMapping:mappingContext('long')});
    assert.strictEqual(late.automaticMapping.status,'READY','F5_FULL_FILE_TAG_SET');
    assert.deepStrictEqual(late.automaticMapping.plan.decisions.map(row=>row.raw_tag),['TIC-100','UNMAPPED-LATE'],
      'a new tag after the preview row window must still appear for mapping or explicit deferral');
    const malformedLong=path.join(tempDir,'DCS_LONG_UNCLEAR.csv');
    fs.writeFileSync(malformedLong,'timestamp,tag,value,other\n2026-07-29 00:00:00,TIC-100,350,unexplained\n');
    const unclear=await wideService.previewFile(malformedLong,{automaticMapping:mappingContext('long')});
    assert.strictEqual(unclear.automaticMapping.status,'BLOCKED','F5_AMBIGUOUS_LAYOUT_IS_NOT_GUESSED');
    assert.strictEqual(unclear.automaticMapping.errorCode,'IMPORT_LAYOUT_AMBIGUOUS');
    assert.match(unclear.automaticMapping.blockReason,/三列|布局/);

    // table 显式按所有真实表头列生成计划，列顺序、样例值与强指纹仍来自同一次 parse。
    const tableFile = path.join(tempDir, 'TABLE_20260729.csv');
    fs.writeFileSync(
      tableFile,
      '反应温度,业务批号\n350,BATCH-001\n351,BATCH-002\n',
      'utf8',
    );
    const tableDb = createDatabase();
    databases.push(tableDb);
    const tableHeaders = ['反应温度', '业务批号'];
    addProfile(tableDb, {
      id: '11111111-1111-4111-8111-000000000103',
      fileName: path.basename(tableFile),
      headers: tableHeaders,
      layout: 'table',
      mappings: [
        { rawTag: '反应温度', fieldCode: 'temp_a', sourceUnit: 'c', targetUnit: 'c' },
        { rawTag: '业务批号', fieldCode: 'batch_no' },
      ],
    });
    const tableService = new HistorianImportService(() => tableDb);
    const tablePreview = await tableService.previewFile(tableFile, {
      automaticMapping: mappingContext('table'),
    });
    assert.strictEqual(tablePreview.automaticMapping.status, 'READY');
    assert.strictEqual(tablePreview.automaticMapping.layout, 'table');
    assert.strictEqual(
      tablePreview.automaticMapping.plan.header_fingerprint_sha256,
      computeAutomaticMappingHeaderFingerprint(tableHeaders),
    );
    assert.deepStrictEqual(
      tablePreview.automaticMapping.plan.decisions[0].candidates[0].sample_values,
      ['350', '351'],
    );
    assert.deepStrictEqual(
      tablePreview.automaticMapping.plan.decisions[1].candidates[0].sample_values,
      ['BATCH-001', 'BATCH-002'],
    );
    assert(tablePreview.automaticMapping.plan.decisions.every(
      decision => decision.disposition === 'AUTO_APPLY',
    ));

    console.log('V6.1 B7 historian runtime preview tests passed');
  } finally {
    for (const db of databases) {
      try { db.close(); } catch { /* test cleanup */ }
    }
    if (!process.env.B7_GATE_RUN_DIR) fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function run() {
  if (app) await app.whenReady();
  await main();
}

let failed = false;
run()
  .catch(error => {
    failed = true;
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (app) app.exit(failed ? 1 : 0);
  });
