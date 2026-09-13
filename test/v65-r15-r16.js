/**
 * V6.5 R15/R16：交付库语料多样性与生成日时间边界门。
 *
 * 运行方式：
 *   node test/v65-r15-r16.js --artifact-dir <旧交付目录> --mode red-r15
 *   node test/v65-r15-r16.js --artifact-dir <旧交付目录> --mode red-r16
 *   node test/v65-r15-r16.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 源交付库只读检查；反例只在临时副本执行，不修改交付库或活动用户库。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIELD_DICTIONARY_PROCESS = 'needle_coke';
const ANCHOR_TARGET = 'v65_rejection_sediment_anchor';
// V6.7 H2：`target_summary` 是任务列表里人会读的一句话，前缀已由内部标记 `V65_SYNTHETIC_DEMO：`
// 改成人话 `演示数据：`（见 src/tools/seed-factory/service.ts 的 DEMO_NOTE）。这里同步字面量，
// **行集合与计数一字未变**。更稳的键是血缘列 `data_origin='SYNTHETIC_DEMO'`——它比前缀多覆盖
// R23 批次证据锚那几条任务，换过去要连带重标定本文件的计数基线，故另行处理，本轮只同步前缀。
const SYNTHETIC_TASK_LIKE = '演示数据：%';
const SYNTHETIC_BATCH_SOURCE = 'V65_SYNTHETIC_DEMO';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function openDatabase(dbPath, readonly = true) {
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly, fileMustExist: true });
  if (readonly) db.pragma('query_only=ON');
  return db;
}

function count(db, sql, ...params) {
  return Number((db.prepare(sql).get(...params) || {}).n || 0);
}

function generationCutoff(manifest) {
  const generatedAt = String(manifest.generated_at || '');
  assert.match(generatedAt, /^\d{4}-\d{2}-\d{2}T/, `manifest 缺少可用 generated_at：${generatedAt}`);
  // “生成日”按 manifest 的 UTC 日期计算；同一天的合法尾部数据不能被误算成未来。
  return `${generatedAt.slice(0, 10)}T23:59:59.999`;
}

function readTargetGroups(db) {
  return db.prepare(`
    SELECT action_target_code AS target, action_direction AS direction,
           COUNT(*) AS total,
           SUM(CASE WHEN expert_decision_status='rejected' THEN 1 ELSE 0 END) AS rejected
      FROM recommendations
     GROUP BY action_target_code, action_direction
     ORDER BY total DESC, target, direction
  `).all();
}

function readFieldCodes(db) {
  return new Set(db.prepare('SELECT field_code FROM field_dictionary WHERE process_code=?')
    .all(FIELD_DICTIONARY_PROCESS).map(row => String(row.field_code)));
}

function readDraftSourceRows(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='constraint_rule_rejection_sources'").get();
  assert.ok(table, 'R15/R14 绿态缺少 constraint_rule_rejection_sources 关联表');
  return db.prepare(`
    SELECT r.id AS rule_id,
           r.target_scope_code AS rule_target,
           s.recommendation_id,
           s.task_id,
           rec.action_target_code AS source_target,
           rec.action_direction AS source_direction
      FROM constraint_rules r
      JOIN constraint_rule_rejection_sources s ON s.rule_id=r.id
      JOIN recommendations rec ON rec.id=s.recommendation_id
     WHERE r.source='auto_from_rejection' AND r.enabled=0
     ORDER BY r.id, s.recommendation_id
  `).all();
}

function readFutureFacts(db, cutoff) {
  const futureTasks = db.prepare(`
    SELECT COUNT(*) AS n, MAX(created_at) AS max_created_at
      FROM analysis_tasks
     WHERE target_summary LIKE ? AND created_at > ?
  `).get(SYNTHETIC_TASK_LIKE, cutoff);
  const futureBatches = db.prepare(`
    SELECT COUNT(*) AS n, MAX(end_time) AS max_end_time
      FROM production_batches
     WHERE source_system=? AND end_time > ?
  `).get(SYNTHETIC_BATCH_SOURCE, cutoff);
  const taskBounds = db.prepare(`
    SELECT MIN(created_at) AS min_created_at,
           MAX(created_at) AS max_created_at,
           COUNT(DISTINCT substr(created_at,1,7)) AS months
      FROM analysis_tasks
     WHERE target_summary LIKE ?
  `).get(SYNTHETIC_TASK_LIKE);
  const batchBounds = db.prepare(`
    SELECT MIN(start_time) AS min_start,
           MAX(end_time) AS max_end,
           COUNT(DISTINCT substr(start_time,1,7)) AS months,
           (julianday(MAX(end_time))-julianday(MIN(start_time))) AS span_days
      FROM production_batches
     WHERE source_system=?
  `).get(SYNTHETIC_BATCH_SOURCE);
  return { futureTasks, futureBatches, taskBounds, batchBounds };
}

function readCorpusFacts(db, fieldCodes, includeDraftSources = true) {
  const targetGroups = readTargetGroups(db);
  const draftSourceRows = includeDraftSources ? readDraftSourceRows(db) : [];
  const distinctTargetDirections = targetGroups.length;
  const anchorRecommendationCount = count(db,
    'SELECT COUNT(*) AS n FROM recommendations WHERE action_target_code=?', ANCHOR_TARGET);
  const unknownDraftSourceTargets = draftSourceRows
    .filter(row => !fieldCodes.has(String(row.source_target)))
    .map(row => ({ rule_id: row.rule_id, recommendation_id: row.recommendation_id, source_target: row.source_target }));
  const draftIds = [...new Set(draftSourceRows.map(row => row.rule_id))];
  const green = distinctTargetDirections >= 4
    && anchorRecommendationCount === 0
    && draftIds.length > 0
    && draftSourceRows.length > 0
    && unknownDraftSourceTargets.length === 0
    && draftSourceRows.every(row => fieldCodes.has(String(row.rule_target)));
  return {
    distinctTargetDirections,
    targetGroups,
    anchorRecommendationCount,
    draftIds,
    draftSourceRows,
    unknownDraftSourceTargets,
    green,
  };
}

function loadArtifact(artifactDir) {
  const manifestPath = path.join(artifactDir, 'v65-field-artifact-manifest.json');
  const dbPath = path.join(artifactDir, 'chemical-decision.db');
  assert.ok(fs.existsSync(manifestPath), `交付 manifest 不存在：${manifestPath}`);
  assert.ok(fs.existsSync(dbPath), `交付数据库不存在：${dbPath}`);
  return { manifest: JSON.parse(fs.readFileSync(manifestPath, 'utf8')), dbPath };
}

function runRedR15(artifactDir) {
  const { manifest, dbPath } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  try {
    const facts = readCorpusFacts(db, readFieldCodes(db), false);
    assert.strictEqual(facts.distinctTargetDirections, 2,
      `R15 修复前应只有 2 组 target/direction，实际 ${facts.distinctTargetDirections}`);
    assert.strictEqual(facts.anchorRecommendationCount, 3,
      `R15 修复前应有 3 条锚点建议，实际 ${facts.anchorRecommendationCount}`);
    assert.ok(!readFieldCodes(db).has(ANCHOR_TARGET), 'R15 红态锚点字段意外存在于 field_dictionary');
    const receipt = {
      gate: 'TC65-CORPUS-DIVERSITY', result: 'RED',
      generated_at: manifest.generated_at,
      distinct_target_direction_count: facts.distinctTargetDirections,
      target_groups: facts.targetGroups,
      anchor_target: ANCHOR_TARGET,
      anchor_in_field_dictionary: false,
      anchor_recommendation_count: facts.anchorRecommendationCount,
      source: 'readonly-delivery-sql',
    };
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

function runRedR16(artifactDir) {
  const { manifest, dbPath } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  try {
    const cutoff = generationCutoff(manifest);
    const facts = readFutureFacts(db, cutoff);
    assert.strictEqual(Number(facts.futureTasks.n), 36,
      `R16 修复前应有 36 条未来任务，实际 ${facts.futureTasks.n}`);
    assert.strictEqual(Number(facts.futureBatches.n), 30,
      `R16 修复前应有 30 条未来批次，实际 ${facts.futureBatches.n}`);
    const receipt = {
      gate: 'TC65-NO-FUTURE-DATA', result: 'RED',
      generated_at: manifest.generated_at,
      cutoff,
      future_task_count: Number(facts.futureTasks.n),
      future_task_max: facts.futureTasks.max_created_at,
      future_batch_count: Number(facts.futureBatches.n),
      future_batch_max: facts.futureBatches.max_end_time,
      source: 'readonly-delivery-sql',
    };
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

function runGreen(artifactDir, evidenceDir) {
  const { manifest, dbPath } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  let receipt;
  try {
    const fieldCodes = readFieldCodes(db);
    const corpus = readCorpusFacts(db, fieldCodes);
    assert.ok(corpus.green,
      `R15 绿态不成立：${JSON.stringify({ ...corpus, draftSourceRows: corpus.draftSourceRows.slice(0, 20) })}`);
    const cutoff = generationCutoff(manifest);
    const future = readFutureFacts(db, cutoff);
    assert.strictEqual(Number(future.futureTasks.n), 0,
      `R16 仍有未来任务：${JSON.stringify(future.futureTasks)}`);
    assert.strictEqual(Number(future.futureBatches.n), 0,
      `R16 仍有未来批次：${JSON.stringify(future.futureBatches)}`);
    assert.strictEqual(Number(future.taskBounds.months), 36,
      `R16 任务月份覆盖必须保持 36，实际 ${future.taskBounds.months}`);
    assert.strictEqual(Number(future.batchBounds.months), 36,
      `R16 批次月份覆盖必须保持 36，实际 ${future.batchBounds.months}`);
    assert.ok(Number(future.batchBounds.span_days) >= 1080,
      `R16 时间跨度不足 1080 天：${future.batchBounds.span_days}`);

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r15-r16-'));
    const tempDbPath = path.join(tempDir, 'chemical-decision.db');
    db.close();
    fs.copyFileSync(dbPath, tempDbPath);
    const collapsed = openDatabase(tempDbPath, false);
    try {
      collapsed.prepare('UPDATE recommendations SET action_target_code=? WHERE task_id IN (SELECT id FROM analysis_tasks WHERE target_summary LIKE ?)')
        .run('h101_outlet_temp', SYNTHETIC_TASK_LIKE);
      const collapsedFacts = readCorpusFacts(collapsed, readFieldCodes(collapsed));
      assert.ok(!collapsedFacts.green,
        `R15 语料塌回单一 target 后判据仍绿，疑似恒真门：${JSON.stringify(collapsedFacts)}`);
      receipt = {
        gate: 'TC65-R15-R16', result: 'GREEN',
        generated_at: manifest.generated_at,
        r15: {
          distinct_target_direction_count: corpus.distinctTargetDirections,
          target_groups: corpus.targetGroups,
          draft_ids: corpus.draftIds,
          unknown_draft_source_targets: corpus.unknownDraftSourceTargets,
          anchor_recommendation_count: corpus.anchorRecommendationCount,
          collapsed_counterexample: {
            distinct_target_direction_count: collapsedFacts.distinctTargetDirections,
            green: collapsedFacts.green,
          },
        },
        r16: {
          cutoff,
          future_tasks: future.futureTasks,
          future_batches: future.futureBatches,
          task_bounds: future.taskBounds,
          batch_bounds: future.batchBounds,
        },
      };
    } finally {
      collapsed.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  } finally {
    try { db.close(); } catch (_) { /* 已在反例前关闭 */ }
  }
  if (evidenceDir) {
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(path.join(evidenceDir, 'v65-r15-r16.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  }
  console.log(JSON.stringify(receipt));
}

const artifactDir = requiredPath('--artifact-dir');
const mode = arg('--mode');
try {
  if (mode === 'red-r15') runRedR15(artifactDir);
  else if (mode === 'red-r16') runRedR16(artifactDir);
  else if (mode === 'green') runGreen(artifactDir, arg('--evidence-dir') && path.resolve(arg('--evidence-dir')));
  else throw new Error(`未知模式：${mode}`);
  process.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
}
