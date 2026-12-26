'use strict';

/**
 * 工智策 v1.1 · B2-3 工作包单测（OPT-08：工业特殊值与半定量原值状态建模）
 *
 * 覆盖：
 * 1. 五类常见工业现场值统一状态建模（未检出/检出限、传感器/采集坏点、超量程、带不确定度读数、百分比量纲）；
 * 2. 不可突破的安全与训练底线：ND 绝不等于 0、未知检出限绝不补造、所有特殊值 trainable_numeric=false；
 * 3. 千分位 "1,250.5" 与欧式逗号小数 "12,5" 守卫零回归，防止普通位号/单词误判；
 * 4. shared.ts（时序适配器）、lims-adapter.ts（宽表+长表）、lims-operator-import-service.ts 与 summary-table-profiler.ts 口径完全统一；
 * 5. 自由汇总表入库 + 显式转草稿 + 探索轨训练隔离端到端验证（特殊值绝不冒充精确训练数值）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BetterSqlite = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const {
  parseIndustrialValue,
  isIndustrialSpecialValue,
  parseNumericDetail,
  parseStrictFiniteNumber,
  csvFileAdapter,
  limsFileAdapter,
} = require(path.join(ROOT, 'dist/services/file-adapters'));
const {
  profileSummaryTable,
  importSummaryTable,
  createDraftTaskFromSummaryRow,
} = require(path.join(ROOT, 'dist/services/summary-table-profiler'));
const { getExploratoryOverview } = require(path.join(ROOT, 'dist/services/exploratory-ml-service'));

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v11-b23-'));
}

function makeSummaryAndTaskDb() {
  const db = new BetterSqlite(':memory:');
  db.exec(`
    CREATE TABLE process_defs (
      process_code TEXT PRIMARY KEY,
      process_name TEXT
    );
    INSERT INTO process_defs (process_code, process_name) VALUES ('b23_proc', 'B2-3 特殊值工艺');
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_code TEXT,
      task_name TEXT,
      task_type TEXT,
      task_source TEXT,
      creator_name TEXT,
      creator_user_id INTEGER,
      confidentiality_level TEXT,
      task_status TEXT,
      target_summary TEXT,
      process_code TEXT,
      expert_note TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE task_device_areas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      area_code TEXT,
      area_name TEXT,
      area_index INTEGER
    );
    CREATE TABLE task_process_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      task_device_area_id INTEGER,
      stage_code TEXT,
      stage_name TEXT,
      stage_index INTEGER
    );
    CREATE TABLE task_process_units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      task_process_stage_id INTEGER,
      unit_code TEXT,
      unit_name TEXT,
      unit_type TEXT,
      unit_index INTEGER
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      task_process_stage_id INTEGER,
      task_process_unit_id INTEGER,
      field_code TEXT,
      field_name TEXT,
      actual_value REAL,
      unit TEXT,
      is_external_send INTEGER,
      sampled_at TEXT,
      data_source TEXT
    );
    CREATE TABLE task_product_result_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      field_code TEXT,
      field_name TEXT,
      actual_value_number REAL,
      unit TEXT,
      sampled_at TEXT,
      data_source TEXT
    );
    CREATE TABLE summary_table_imports (
      id TEXT PRIMARY KEY,
      file_name TEXT,
      sheet_name TEXT,
      process_code TEXT,
      batch_name TEXT,
      header_row_index INTEGER,
      imported_rows INTEGER,
      input_columns_json TEXT,
      outcome_columns_json TEXT,
      ignored_columns_json TEXT,
      warnings_json TEXT,
      created_by TEXT,
      created_at TEXT
    );
    CREATE TABLE summary_table_import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT,
      row_index INTEGER,
      inputs_json TEXT,
      outcomes_json TEXT
    );
  `);
  return db;
}

test('OPT-08 统一原值状态建模：五类工业特殊值精准归类、保留原值与上下限且 trainable_numeric=false', () => {
  // a) 未检出 / 检出限：保留原值、比较符号、明确检出限数值；未知检出限绝不补造；ND 绝不等于 0
  const lt001 = parseIndustrialValue('<0.01');
  assert.equal(lt001.status, 'below_lod');
  assert.equal(lt001.category, 'below_lod');
  assert.equal(lt001.raw, '<0.01');
  assert.equal(lt001.operator, '<');
  assert.equal(lt001.detectionLimit, 0.01);
  assert.equal(lt001.upperBound, 0.01);
  assert.equal(lt001.lowerBound, null);
  assert.equal(lt001.value, null);
  assert.equal(lt001.trainable_numeric, false);
  assert.equal(parseStrictFiniteNumber('<0.01'), null);

  const le5 = parseIndustrialValue('≤5');
  assert.equal(le5.status, 'below_lod');
  assert.equal(le5.operator, '<=');
  assert.equal(le5.detectionLimit, 5);
  assert.equal(le5.upperBound, 5);
  assert.equal(le5.value, null);
  assert.equal(le5.trainable_numeric, false);

  const ltLod = parseIndustrialValue('<LOD');
  assert.equal(ltLod.status, 'below_lod');
  assert.equal(ltLod.operator, '<');
  assert.equal(ltLod.detectionLimit, null, '未知检出限绝不无依据补造');
  assert.equal(ltLod.upperBound, null);
  assert.equal(ltLod.value, null);
  assert.equal(ltLod.trainable_numeric, false);

  for (const ndText of ['ND', '未检出', 'Not Detected']) {
    const nd = parseIndustrialValue(ndText);
    assert.equal(nd.status, 'not_detected', `${ndText} 应归类为 not_detected`);
    assert.equal(nd.category, 'below_lod');
    assert.equal(nd.raw, ndText);
    assert.equal(nd.operator, null);
    assert.equal(nd.detectionLimit, null, `${ndText} 未知检出限绝不补造`);
    assert.equal(nd.value, null, `${ndText} 绝不等于 0`);
    assert.notEqual(nd.value, 0);
    assert.equal(nd.trainable_numeric, false);
    assert.equal(parseStrictFiniteNumber(ndText), null);
  }

  for (const bdlText of ['BDL', 'Below DL', '低于检出限']) {
    const bdl = parseIndustrialValue(bdlText);
    assert.equal(bdl.status, 'below_lod', `${bdlText} 应归类为 below_lod`);
    assert.equal(bdl.category, 'below_lod');
    assert.equal(bdl.detectionLimit, null, `${bdlText} 未知检出限绝不补造`);
    assert.equal(bdl.value, null);
    assert.equal(bdl.trainable_numeric, false);
  }

  // b) 传感器 / 采集坏点：明确标记 sensor_fault，绝不静默当 0 或与普通空值混淆
  for (const faultText of ['Bad', 'I/O Timeout', 'Comm Fail', '####', '---', '--', 'N/A', '#VALUE!', 'NaN']) {
    const fault = parseIndustrialValue(faultText);
    assert.equal(fault.status, 'sensor_fault', `${faultText} 应归类为 sensor_fault`);
    assert.equal(fault.category, 'sensor_fault');
    assert.equal(fault.raw, faultText);
    assert.equal(fault.value, null);
    assert.equal(fault.trainable_numeric, false);
    assert.equal(isIndustrialSpecialValue(fault), true);
    assert.equal(parseStrictFiniteNumber(faultText), null);
  }
  const emptyVal = parseIndustrialValue('');
  assert.equal(emptyVal.status, 'empty', '空字符串应归为 empty，不与传感器坏点混淆');
  assert.equal(emptyVal.category, 'empty');
  assert.equal(emptyVal.trainable_numeric, false);
  assert.equal(parseIndustrialValue(Number.NaN).status, 'sensor_fault');
  assert.equal(parseIndustrialValue(Number.POSITIVE_INFINITY).status, 'sensor_fault');

  // c) 超量程：保留原值、上下限方向与显式阈值
  for (const [text, expectedDir, expectedOp, expectedLower, expectedUnit] of [
    ['OverRange', 'over', null, null, null],
    ['OL', 'over', null, null, null],
    ['UnderRange', 'under', null, null, null],
    ['>100', 'over', '>', 100, null],
    ['≥99.9', 'over', '>=', 99.9, null],
    ['≥99.9%', 'over', '>=', 99.9, '%'],
  ]) {
    const oor = parseIndustrialValue(text);
    assert.equal(oor.status, 'out_of_range', `${text} 应归类为 out_of_range`);
    assert.equal(oor.category, 'out_of_range');
    assert.equal(oor.boundDirection, expectedDir);
    assert.equal(oor.operator, expectedOp);
    assert.equal(oor.lowerBound, expectedLower);
    assert.equal(oor.unitHint, expectedUnit);
    assert.equal(oor.value, null);
    assert.equal(oor.trainable_numeric, false);
  }

  // d) 带不确定度读数：保留主读数、不确定度幅度、上下界与原文
  for (const [text, expectedUnit] of [
    ['12.4±0.2', null],
    ['12.4 +/- 0.2', null],
    ['12.4 +- 0.2', null],
    ['12.4±0.2%', '%'],
    ['12.4 ± 0.2 mg/L', 'mg/L'],
  ]) {
    const unc = parseIndustrialValue(text);
    assert.equal(unc.status, 'uncertain_reading', `${text} 应归类为 uncertain_reading`);
    assert.equal(unc.category, 'uncertain_reading');
    assert.equal(unc.nominalValue, 12.4);
    assert.equal(unc.uncertainty, 0.2);
    assert.equal(unc.lowerBound, 12.2);
    assert.equal(unc.upperBound, 12.6);
    assert.equal(unc.unitHint, expectedUnit);
    assert.equal(unc.value, null, '带不确定度读数绝不冒充无不确定度精确标量');
    assert.equal(unc.trainable_numeric, false);
  }
  assert.equal(parseIndustrialValue('12.4±-0.2').status, 'non_numeric', '负不确定度必须拒绝');
  assert.equal(parseIndustrialValue('12,4±0.2').status, 'non_numeric', '逗号小数不确定度不得静默改成 124');

  // e) 百分比及其量纲语义：显式记录 '%' 绝不静默剥离
  const pct = parseIndustrialValue('99.8%');
  assert.equal(pct.status, 'percent');
  assert.equal(pct.category, 'percent');
  assert.equal(pct.raw, '99.8%');
  assert.equal(pct.unitHint, '%');
  assert.equal(pct.nominalValue, 99.8);
  assert.equal(pct.value, null);
  assert.equal(pct.trainable_numeric, false);
  const pctDetail = parseNumericDetail('99.8%');
  assert.equal(pctDetail.format, 'percent');
  assert.equal(pctDetail.unitHint, '%');
  assert.equal(pctDetail.percentNumericValue, 99.8);
  assert.equal(pctDetail.trainable_numeric, false);
  assert.equal(pctDetail.industrial.status, 'percent');
});

test('OPT-08 零回归守卫：千分位 "1,250.5" 与欧式小数 "12,5" 保持一致，普通标识符不误判为特殊值', () => {
  const thousands = parseIndustrialValue('1,250.5');
  assert.equal(thousands.status, 'exact');
  assert.equal(thousands.value, 1250.5);
  assert.equal(thousands.trainable_numeric, true);
  assert.equal(parseNumericDetail('1,250.5').format, 'thousands');
  assert.equal(parseNumericDetail('1,250.5').trainable_numeric, true);

  const realZero = parseIndustrialValue('0');
  assert.equal(realZero.status, 'exact');
  assert.equal(realZero.value, 0);
  assert.equal(realZero.trainable_numeric, true);

  const euroComma = parseIndustrialValue('12,5');
  assert.equal(euroComma.status, 'ambiguous_decimal_comma');
  assert.equal(euroComma.value, null);
  assert.equal(euroComma.trainable_numeric, false);
  assert.equal(parseNumericDetail('12,5').format, 'decimal_comma_ambiguous');

  const euroPct = parseIndustrialValue('12,5%');
  assert.equal(euroPct.status, 'ambiguous_decimal_comma');
  assert.equal(euroPct.unitHint, '%');
  assert.equal(euroPct.value, null);
  assert.equal(euroPct.trainable_numeric, false);

  // 普通位号或文本词绝不得误判为坏点 / 超量程 / 未检出
  for (const plainText of ['OLD', 'BADGE', 'ND_TAG', 'NA_CONC', 'ERROR_LOG', 'TI-1001']) {
    const st = parseIndustrialValue(plainText);
    assert.equal(st.status, 'non_numeric', `${plainText} 不应误判为工业特殊值`);
    assert.equal(isIndustrialSpecialValue(st), false);
    assert.equal(st.trainable_numeric, false);
  }
});

test('OPT-08 时序适配器与 LIMS 适配器（宽表+长表）统一解析口径，绝不把特殊值转 0 或放进精确读数', async () => {
  const dir = makeTmpDir();
  try {
    // 1. 时序宽表 CSV
    const tsCsv = path.join(dir, 'ts-special.csv');
    fs.writeFileSync(tsCsv, '\uFEFF' + [
      '时间戳,TI_101,AI_201,QI_301',
      '2026-06-01 08:00:00,"1,250.5",<0.01,99.8%',
      '2026-06-01 08:05:00,Bad,ND,12.4±0.2',
      '2026-06-01 08:10:00,I/O Timeout,OverRange,>100',
      '2026-06-01 08:15:00,####,---,"12,5"',
    ].join('\r\n') + '\r\n', 'utf8');

    const tsParsed = await csvFileAdapter.parseLocalFile(tsCsv);
    const tsMapped = csvFileAdapter.mapFields(
      tsParsed,
      new Map([
        ['TI_101', { field_code: 'f_ti', scale: 1, offset: 0 }],
        ['AI_201', { field_code: 'f_ai', scale: 1, offset: 0 }],
        ['QI_301', { field_code: 'f_qi', scale: 1, offset: 0 }],
      ]),
      { layout: 'wide' },
    );
    assert.equal(tsMapped.samples.length, 1, '时序表仅 1,250.5 一条精确读数可进入 samples');
    assert.equal(tsMapped.samples[0].value, 1250.5);
    assert.equal(tsMapped.specialValues.length, 10, '10 处工业特殊值全部保留在 specialValues');
    assert.ok(tsMapped.specialValues.every(obs => obs.state.trainable_numeric === false && obs.state.value === null));
    assert.equal(tsMapped.specialValueCounts.below_lod, 2);
    assert.equal(tsMapped.specialValueCounts.sensor_fault, 4);
    assert.equal(tsMapped.specialValueCounts.out_of_range, 2);
    assert.equal(tsMapped.specialValueCounts.uncertain_reading, 1);
    assert.equal(tsMapped.specialValueCounts.percent, 1);

    // 2. LIMS 宽表（全覆盖五类特殊值）
    const limsWideCsv = path.join(dir, 'lims-wide-special.csv');
    fs.writeFileSync(limsWideCsv, '\uFEFF' + [
      '样品号,采样时间,硫含量(ppm),纯度(%),氯离子(mg/L),含水量',
      'LW-1,2026-06-01 08:00:00,<0.01,99.8%,12.4±0.2,"1,250.5"',
      'LW-2,2026-06-01 09:00:00,≤5,ND,12.4 +/- 0.2,Bad',
      'LW-3,2026-06-01 10:00:00,未检出,OverRange,>100,I/O Timeout',
      'LW-4,2026-06-01 11:00:00,BDL,Below DL,####,---',
      'LW-5,2026-06-01 12:00:00,OL,UnderRange,≥99.9,Comm Fail',
    ].join('\r\n') + '\r\n', 'utf8');

    const lwParsed = await limsFileAdapter.parseLocalFile(limsWideCsv);
    const lwVal = limsFileAdapter.validateSchema(lwParsed);
    assert.equal(lwVal.ok, true);
    assert.equal(lwVal.format, 'lims-wide');
    assert.equal(lwVal.wideMetricColumns.length, 4);
    const lwMapped = limsFileAdapter.mapFields(lwParsed, new Map([
      ['含水量', { field_code: 'f_water', scale: 1, offset: 0 }],
      ['硫含量', { field_code: 'f_s', scale: 1, offset: 0 }],
      ['纯度', { field_code: 'f_p', scale: 1, offset: 0 }],
      ['氯离子', { field_code: 'f_cl', scale: 1, offset: 0 }],
    ]), { validation: lwVal });

    assert.equal(lwMapped.records.length, 1, '仅 "1,250.5" 精确读数进入 records');
    assert.equal(lwMapped.records[0].value, 1250.5);
    assert.equal(lwMapped.missingMarkers.length, 19, '其余 19 处特殊值全部保留在 missingMarkers');
    assert.ok(lwMapped.missingMarkers.every(m => m.trainable_numeric === false && m.state.value === null));
    assert.equal(lwMapped.specialValueCounts.below_lod, 6);
    assert.equal(lwMapped.specialValueCounts.sensor_fault, 5);
    assert.equal(lwMapped.specialValueCounts.out_of_range, 5);
    assert.equal(lwMapped.specialValueCounts.uncertain_reading, 2);
    assert.equal(lwMapped.specialValueCounts.percent, 1);

    const byRaw = (raw) => lwMapped.missingMarkers.find(m => m.rawText === raw);
    assert.equal(byRaw('<0.01').markerKind, 'BELOW_LOD');
    assert.equal(byRaw('<0.01').detectionLimit, 0.01);
    assert.equal(byRaw('≤5').operator, '<=');
    assert.equal(byRaw('≤5').detectionLimit, 5);
    assert.equal(byRaw('ND').markerKind, 'NOT_DETECTED');
    assert.equal(byRaw('ND').detectionLimit, null);
    assert.equal(byRaw('未检出').markerKind, 'NOT_DETECTED');
    assert.equal(byRaw('BDL').markerKind, 'BELOW_LOD');
    assert.equal(byRaw('BDL').detectionLimit, null);
    assert.equal(byRaw('Below DL').markerKind, 'BELOW_LOD');
    assert.equal(byRaw('Bad').markerKind, 'SENSOR_FAULT');
    assert.equal(byRaw('I/O Timeout').markerKind, 'SENSOR_FAULT');
    assert.equal(byRaw('Comm Fail').markerKind, 'SENSOR_FAULT');
    assert.equal(byRaw('####').markerKind, 'SENSOR_FAULT');
    assert.equal(byRaw('---').markerKind, 'SENSOR_FAULT');
    assert.equal(byRaw('OverRange').markerKind, 'ABOVE_RANGE');
    assert.equal(byRaw('UnderRange').markerKind, 'UNDER_RANGE');
    assert.equal(byRaw('>100').markerKind, 'ABOVE_RANGE');
    assert.equal(byRaw('>100').lowerBound, 100);
    assert.equal(byRaw('≥99.9').operator, '>=');
    assert.equal(byRaw('OL').boundDirection, 'over');
    assert.equal(byRaw('99.8%').markerKind, 'PERCENT_VALUE');
    assert.equal(byRaw('99.8%').unitHint, '%');
    assert.equal(byRaw('12.4±0.2').markerKind, 'UNCERTAIN_READING');
    assert.equal(byRaw('12.4±0.2').nominalValue, 12.4);
    assert.equal(byRaw('12.4±0.2').uncertainty, 0.2);

    // 3. LIMS 长表（lims-long）同步保留五类特殊值语义，不转 0，且传感器坏点仍计入 badRows
    const limsLongCsv = path.join(dir, 'lims-long-special.csv');
    fs.writeFileSync(limsLongCsv, '\uFEFF' + [
      '样品号,采样时间,检测时间,审核状态,检测方法,化验项目,检测值,单位',
      'LL-1,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,硫含量,0.25,ppm',
      'LL-2,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,硫含量,<0.01,ppm',
      'LL-3,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,硫含量,ND,ppm',
      'LL-4,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,硫含量,Bad,ppm',
      'LL-5,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,硫含量,OverRange,ppm',
      'LL-6,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,纯度,99.8%,%',
      'LL-7,2026-06-01 08:00:00,2026-06-01 09:00:00,已审核,GB/T 1,氯离子,12.4±0.2,mg/L',
    ].join('\r\n') + '\r\n', 'utf8');

    const llParsed = await limsFileAdapter.parseLocalFile(limsLongCsv);
    const llVal = limsFileAdapter.validateSchema(llParsed);
    assert.equal(llVal.ok, true);
    assert.equal(llVal.format, 'lims-long');
    const llMapped = limsFileAdapter.mapFields(llParsed, new Map([
      ['硫含量', { field_code: 'f_s', scale: 1, offset: 0 }],
      ['纯度', { field_code: 'f_p', scale: 1, offset: 0 }],
      ['氯离子', { field_code: 'f_cl', scale: 1, offset: 0 }],
    ]), { validation: llVal });

    assert.equal(llMapped.records.length, 1, '长表仅 0.25 精确读数进入 records');
    assert.equal(llMapped.missingMarkers.length, 6, '长表 6 处特殊值全部保留状态');
    assert.equal(llMapped.badRows, 1, '长表传感器坏点 Bad 保持计入 badRows');
    assert.ok(llMapped.missingMarkers.every(m => m.trainable_numeric === false));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OPT-08 自由汇总表剖析、入库、显式转草稿与探索轨训练隔离：五类特殊值绝不混入精确训练数值', async () => {
  const dir = makeTmpDir();
  const db = makeSummaryAndTaskDb();
  try {
    const csv = path.join(dir, 'summary-special.csv');
    fs.writeFileSync(csv, [
      '批号;温度;硫含量;纯度;氯离子;产量',
      'B1;180;10;99.8%;12.4±0.2;"1,250.5"',
      'B2;185;<0.01;95.0;12.0;1300',
      'B3;190;ND;96.0;13.0;1350',
      'B4;Bad;≤5;97.0;OverRange;1400',
      'B5;I/O Timeout;20;98.0;>100;1450',
      'B6;####;未检出;99.0;14.0;"12,5"',
      'B7;---;30;99.5;15.0;1500',
    ].join('\n'), 'utf8');

    const profile = await profileSummaryTable({ filePath: csv });
    const tempCol = profile.columns.find(c => c.header === '温度');
    const sulfurCol = profile.columns.find(c => c.header === '硫含量');
    const purityCol = profile.columns.find(c => c.header === '纯度');
    const clCol = profile.columns.find(c => c.header === '氯离子');
    const outCol = profile.columns.find(c => c.header === '产量');

    // 精确均值验证：绝不把 ND/Bad/<0.01/99.8%/12.4±0.2/12,5 当成 0 或剥离后数值算进均值
    assert.equal(tempCol.mean, 185, '温度均值只能由 180/185/190 计算，Bad/I/O Timeout/####/--- 绝不当 0');
    assert.equal(tempCol.missingRate, 0, '传感器坏点是非空故障，不得混淆为普通空值');
    assert.equal(tempCol.specialValueCounts.sensor_fault, 4);

    assert.equal(sulfurCol.mean, 20, '硫含量均值只能由 10/20/30 计算，<0.01/ND/≤5/未检出绝不当 0');
    assert.equal(sulfurCol.specialValueCounts.below_lod, 4);

    assert.equal(purityCol.unitGuess, '%');
    assert.equal(purityCol.specialValueCounts.percent, 1);
    assert.equal(purityCol.mean, Number(((95 + 96 + 97 + 98 + 99 + 99.5) / 6).toFixed(6)), '99.8% 不得静默剥离 % 混入无量纲均值');

    assert.equal(clCol.specialValueCounts.uncertain_reading, 1);
    assert.equal(clCol.specialValueCounts.out_of_range, 2);
    assert.equal(clCol.mean, 13.5, '氯离子均值只能由 12/13/14/15 计算，12.4±0.2/OverRange/>100 不混入');

    assert.equal(outCol.mean, Number(((1250.5 + 1300 + 1350 + 1400 + 1450 + 1500) / 6).toFixed(6)), '1,250.5 解析准确且 12,5 绝不变成 125');

    assert.equal(profile.specialValueCounts.below_lod, 4);
    assert.equal(profile.specialValueCounts.sensor_fault, 4);
    assert.equal(profile.specialValueCounts.out_of_range, 2);
    assert.equal(profile.specialValueCounts.uncertain_reading, 1);
    assert.equal(profile.specialValueCounts.percent, 1);
    assert.ok(profile.qualityWarnings.some(w => w.includes('未检出/检出限')));
    assert.ok(profile.qualityWarnings.some(w => w.includes('传感器/采集坏点')));
    assert.ok(profile.qualityWarnings.some(w => w.includes('超量程')));
    assert.ok(profile.qualityWarnings.some(w => w.includes('带不确定度')));
    assert.ok(profile.qualityWarnings.some(w => w.includes('百分号')));

    // 入库验证：精确值存 number，五类特殊值与 12,5 保留原文本
    const imp = await importSummaryTable({
      filePath: csv,
      processCode: 'b23_proc',
      headerRowIndex: profile.headerRowIndex,
      columns: [
        { index: 1, header: '温度', zone: 'input' },
        { index: 2, header: '硫含量', zone: 'input' },
        { index: 3, header: '纯度', zone: 'outcome' },
        { index: 4, header: '氯离子', zone: 'input' },
        { index: 5, header: '产量', zone: 'outcome' },
      ],
    }, { id: 1, username: 'tester' }, { db });

    const storedRows = db.prepare('SELECT row_index, inputs_json, outcomes_json FROM summary_table_import_rows WHERE batch_id = ? ORDER BY row_index').all(imp.batchId);
    const parsedRows = storedRows.map(r => ({
      rowIndex: r.row_index,
      inputs: JSON.parse(r.inputs_json),
      outcomes: JSON.parse(r.outcomes_json),
    }));
    assert.equal(parsedRows[0].outcomes['产量'], 1250.5);
    assert.equal(parsedRows[0].outcomes['纯度'], '99.8%');
    assert.equal(parsedRows[0].inputs['氯离子'], '12.4±0.2');
    assert.equal(parsedRows[1].inputs['硫含量'], '<0.01');
    assert.equal(parsedRows[2].inputs['硫含量'], 'ND');
    assert.equal(parsedRows[3].inputs['温度'], 'Bad');
    assert.equal(parsedRows[3].inputs['氯离子'], 'OverRange');
    assert.equal(parsedRows[4].inputs['温度'], 'I/O Timeout');
    assert.equal(parsedRows[4].inputs['氯离子'], '>100');
    assert.equal(parsedRows[5].inputs['温度'], '####');
    assert.equal(parsedRows[5].outcomes['产量'], '12,5');
    assert.equal(parsedRows[6].inputs['温度'], '---');

    // 探索轨训练隔离验证：所有含非精确状态值的行均被探索轨安全剔除，绝不冒充精确训练样本
    const overview = await getExploratoryOverview('b23_proc', { db, sidecarCall: null, targetName: '产量' });
    assert.equal(overview.sampleCount, 0, '每行均至少含一个特殊值/逗号小数时，可用精确训练样本数必须为 0');
    assert.equal(overview.droppedCount, 7, '含特殊值/歧义值的 7 行均不得静默转 0 混入训练');
    assert.equal(overview.productionEligible, false);

    // 显式选行转正式任务草稿：特殊值必须被拦截并写入 skippedNonNumeric，绝不落数值表
    const draft = await createDraftTaskFromSummaryRow({
      filePath: csv,
      headerRowIndex: profile.headerRowIndex,
      selectedRowNumber: 5, // B4 行：温度=Bad, 硫含量=≤5, 纯度=97.0, 氯离子=OverRange, 产量=1400
      processCode: 'b23_proc',
      sampleTime: '2026-06-01T10:00:00',
      sourceLabel: 'B2-3 汇总表测试',
      selectedColumns: [
        { index: 1, header: '温度', zone: 'input', unit: '℃' },
        { index: 2, header: '硫含量', zone: 'input', unit: 'ppm' },
        { index: 4, header: '氯离子', zone: 'input', unit: 'mg/L' },
        { index: 3, header: '纯度', zone: 'outcome', unit: '%' },
      ],
    }, { id: 1, username: 'tester' }, { db });

    assert.equal(draft.inputCount, 0, 'Bad / ≤5 / OverRange 绝不能写入 task_process_metric_values');
    assert.equal(draft.outcomeCount, 1, '精确读数 97.0 正常写入 task_product_result_values');
    assert.equal(draft.skippedNonNumeric.length, 3);
    assert.match(draft.skippedNonNumeric.find(s => s.header === '温度').reason, /传感器\/采集坏点/);
    assert.match(draft.skippedNonNumeric.find(s => s.header === '硫含量').reason, /检出限/);
    assert.match(draft.skippedNonNumeric.find(s => s.header === '氯离子').reason, /超量程/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
