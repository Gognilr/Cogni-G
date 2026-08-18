/**
 * TC65-RECOMMENDATION-UNIT-COHERENCE：R27 建议的「单位 + 建议范围 + 执行值」三元组
 * 必须跟着 `action_target_code` 走。
 *
 * 运行方式：
 *   node test/v65-r27-unit-coherence.js --artifact-dir <旧交付目录> --mode red
 *   node test/v65-r27-unit-coherence.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 起因：R19 把建议目标从单一温度字段铺开到四个字段，但插入语句里单位/范围/执行值
 * 仍写死为温度的 `498, 502, '℃'`。于是 200 条 `dc101_top_pressure`（字典单位 MPa、
 * historian 实测 0.141~0.275）的建议显示「升高到 498~502 ℃」，并把 500 记成已执行值。
 *
 * 本门刻意**不只查单位**：只改 `unit` 而把量程留在 498~502，单位一致性会通过，
 * 但建议值仍然荒谬。故绿态同时要求范围落在该字段的真实观测量程内、执行值落在
 * 建议范围内。数据库只读。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

/** 允许建议范围略微超出历史观测极值的比例（工艺上确实可以建议到没走过的点位）。 */
const RANGE_TOLERANCE = 0.25;

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function loadArtifact(artifactDir) {
  const dbPath = path.join(artifactDir, 'chemical-decision.db');
  assert.ok(fs.existsSync(dbPath), `交付数据库不存在：${dbPath}`);
  const manifestPath = path.join(artifactDir, 'v65-field-artifact-manifest.json');
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { generated_at: new Date().toISOString(), source: 'isolated-seed-database' };
  return { dbPath, manifest };
}

function openDatabase(dbPath) {
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma('query_only=ON');
  return db;
}

/**
 * 限定在 V6.5 合成包内。首启内置演示种子（LEGACY_EXISTING）也会建建议，那批数据
 * 不属于本战线的三年语料——把它们算进来会让 `MIN(suggested_range_min)` 被一条
 * 无关的内置建议拉到 1，判成本包缺陷。R22/R25 同样按包限定。
 */
const PACK_SCOPE = "r.pack_id = 'v65-needle-coke-3y'";

function collectFacts(db) {
  // 每个目标：建议侧的单位/范围 vs 字段字典的单位 vs historian 实测量程
  const perTarget = db.prepare(`
    WITH observed AS (
      SELECT field_code, MIN(value) AS observed_min, MAX(value) AS observed_max, COUNT(*) AS observed_count
        FROM historian_samples WHERE value IS NOT NULL GROUP BY field_code
    )
    SELECT r.action_target_code AS target,
           f.unit AS dict_unit,
           r.unit AS rec_unit,
           COUNT(*) AS recommendation_count,
           MIN(r.suggested_range_min) AS range_min,
           MAX(r.suggested_range_max) AS range_max,
           o.observed_min AS observed_min,
           o.observed_max AS observed_max,
           COALESCE(o.observed_count, 0) AS observed_count
      FROM recommendations r
      JOIN field_dictionary f ON f.field_code = r.action_target_code
      LEFT JOIN observed o ON o.field_code = r.action_target_code
     WHERE ${PACK_SCOPE}
     GROUP BY r.action_target_code, f.unit, r.unit, o.observed_min, o.observed_max, o.observed_count
     ORDER BY r.action_target_code, r.unit
  `).all();

  const unitMismatch = Number(db.prepare(`
    SELECT COUNT(*) AS n FROM recommendations r
      JOIN field_dictionary f ON f.field_code = r.action_target_code
     WHERE ${PACK_SCOPE} AND f.unit IS NOT NULL AND r.unit IS NOT NULL AND f.unit <> r.unit
  `).get().n);

  const executionOutOfRange = Number(db.prepare(`
    SELECT COUNT(*) AS n FROM recommendations r
     WHERE ${PACK_SCOPE} AND final_execution_value IS NOT NULL
       AND suggested_range_min IS NOT NULL AND suggested_range_max IS NOT NULL
       AND (final_execution_value < suggested_range_min OR final_execution_value > suggested_range_max)
  `).get().n);

  const unmappedTargets = Number(db.prepare(`
    SELECT COUNT(*) AS n FROM recommendations r
     WHERE ${PACK_SCOPE} AND r.action_target_code IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM field_dictionary f WHERE f.field_code = r.action_target_code)
  `).get().n);

  return { per_target: perTarget, unit_mismatch_count: unitMismatch,
    execution_out_of_range_count: executionOutOfRange, unmapped_target_count: unmappedTargets };
}

/** 建议范围是否落在该字段真实观测量程内（含容差）。观测不足时不作判定。 */
function rangeOutsideObserved(row) {
  const observedMin = row.observed_min;
  const observedMax = row.observed_max;
  if (Number(row.observed_count || 0) < 2 || observedMin == null || observedMax == null) return null;
  const span = Number(observedMax) - Number(observedMin);
  const pad = (span > 0 ? span : Math.abs(Number(observedMax)) || 1) * RANGE_TOLERANCE;
  const low = Number(observedMin) - pad;
  const high = Number(observedMax) + pad;
  return Number(row.range_min) < low || Number(row.range_max) > high;
}

function writeReceipt(evidenceDir, receipt) {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'v65-r27-unit-coherence.json'),
    `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
}

function run(mode, artifactDir, evidenceDir) {
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  try {
    const facts = collectFacts(db);
    const offenders = facts.per_target
      .map(row => ({ ...row, range_outside_observed: rangeOutsideObserved(row) }))
      .filter(row => row.dict_unit !== row.rec_unit || row.range_outside_observed === true);

    if (mode === 'red') {
      assert.ok(facts.per_target.length > 0, 'R27 红态缺少可判定的建议数据');
      assert.ok(facts.unit_mismatch_count > 0,
        `红态应存在单位与字段字典矛盾的建议：${JSON.stringify(facts.per_target)}`);
      assert.ok(offenders.some(row => row.range_outside_observed === true),
        `红态应存在建议范围完全落在真实量程之外的目标：${JSON.stringify(offenders)}`);
      const receipt = {
        gate: 'TC65-RECOMMENDATION-UNIT-COHERENCE', result: 'RED',
        generated_at: manifest.generated_at, facts, offenders, source: 'readonly-delivery-sql',
      };
      writeReceipt(evidenceDir, receipt);
      console.log(JSON.stringify(receipt));
      return;
    }

    assert.strictEqual(mode, 'green', `R27 mode 不支持：${mode}`);
    assert.ok(facts.per_target.length > 0, 'R27 绿态缺少可判定的建议数据');
    // 反例保护：语料必须真的覆盖到多个量纲，否则「单位一致」在单一温度语料上恒真。
    const distinctUnits = new Set(facts.per_target.map(row => row.dict_unit));
    assert.ok(distinctUnits.size >= 2,
      `R27 判据失效：语料只覆盖 ${distinctUnits.size} 种量纲（${[...distinctUnits].join(',')}），单位一致性在此规模上恒真`);
    assert.strictEqual(facts.unmapped_target_count, 0,
      `存在不在 field_dictionary 中的建议目标：${facts.unmapped_target_count}`);
    assert.strictEqual(facts.unit_mismatch_count, 0,
      `建议单位与字段字典矛盾：${JSON.stringify(facts.per_target)}`);
    assert.strictEqual(facts.execution_out_of_range_count, 0,
      `执行值落在建议范围之外：${facts.execution_out_of_range_count}`);
    const outside = facts.per_target
      .map(row => ({ ...row, range_outside_observed: rangeOutsideObserved(row) }))
      .filter(row => row.range_outside_observed === true);
    assert.deepStrictEqual(outside, [],
      `建议范围落在该字段真实观测量程之外：${JSON.stringify(outside)}`);

    const receipt = {
      gate: 'TC65-RECOMMENDATION-UNIT-COHERENCE', result: 'GREEN',
      generated_at: manifest.generated_at,
      distinct_dimensions: [...distinctUnits],
      facts,
      source: 'readonly-delivery-sql',
    };
    writeReceipt(evidenceDir, receipt);
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

// R6 用 `process.execPath`（= electron.exe）spawn 本脚本。Electron 下顶层未捕获异常
// **不会**让进程退出——事件循环还在，R6 会永远等下去（2026-08-17 实测：整条 R6 卡死
// 22 分钟无进展）。所以成败两条路径都必须显式落退出码，不能依赖 node 的默认行为。
try {
  run(arg('--mode') || 'green', requiredPath('--artifact-dir'),
    arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : undefined);
  process.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
}
