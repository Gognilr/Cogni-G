/**
 * V6.5 R25：工作流日志必须保留决策业务时间，而不是只记录生成机时间。
 *
 * 运行方式：
 *   node test/v65-r25-workflow-business-time.js --artifact-dir <旧交付目录> --mode red
 *   node test/v65-r25-workflow-business-time.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 数据库只读检查；green 可以直接接收没有 manifest 的隔离种子库。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

// V6.7 H2：`target_summary` 是任务列表里人会读的一句话，前缀已由内部标记 `V65_SYNTHETIC_DEMO：`
// 改成人话 `演示数据：`（见 src/tools/seed-factory/service.ts 的 DEMO_NOTE）。这里同步字面量，
// **行集合与计数一字未变**。更稳的键是血缘列 `data_origin='SYNTHETIC_DEMO'`——它比前缀多覆盖
// R23 批次证据锚那几条任务，换过去要连带重标定本文件的计数基线，故另行处理，本轮只同步前缀。
const SYNTHETIC_TASK_LIKE = '演示数据：%';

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

function spanDays(bounds, minKey, maxKey) {
  const min = Number(bounds[`${minKey}_jd`]);
  const max = Number(bounds[`${maxKey}_jd`]);
  return Number.isFinite(min) && Number.isFinite(max) ? max - min : 0;
}

function collectFacts(db) {
  // R30：本门比对的是「已决策建议」与 expert_decision 工作流日志的一一对应。
  // 语料里现在还存在**待决策**建议（R30 给已发布 v2 快照的任务各留一条并配了可执行
  // 动作包——产品只允许在决策之前生成动作包），它们本来就不该有决策日志。
  // 原查询统计全部建议，于是待决策建议一进语料就把这条计数断言判红；限定条件是
  // 门的范围错误，不是数据缺陷。
  const recommendations = db.prepare(`
    SELECT COUNT(*) AS count,
           MIN(r.updated_at) AS min_updated_at,
           MAX(r.updated_at) AS max_updated_at,
           MIN(julianday(replace(r.updated_at, 'T', ' '))) AS min_updated_at_jd,
           MAX(julianday(replace(r.updated_at, 'T', ' '))) AS max_updated_at_jd
      FROM recommendations r
      JOIN analysis_tasks t ON t.id = r.task_id
     WHERE t.target_summary LIKE ?
       AND r.expert_decision_status <> 'pending'
  `).get(SYNTHETIC_TASK_LIKE);
  const workflow = db.prepare(`
    SELECT COUNT(*) AS count,
           MIN(w.created_at) AS min_created_at,
           MAX(w.created_at) AS max_created_at,
           MIN(julianday(replace(w.created_at, 'T', ' '))) AS min_created_at_jd,
           MAX(julianday(replace(w.created_at, 'T', ' '))) AS max_created_at_jd
      FROM workflow_action_logs w
      JOIN recommendations r ON r.id = w.entity_id
      JOIN analysis_tasks t ON t.id = r.task_id
     WHERE w.entity_type = 'recommendation'
       AND w.action = 'expert_decision'
       AND t.target_summary LIKE ?
  `).get(SYNTHETIC_TASK_LIKE);
  const paired = db.prepare(`
    SELECT COUNT(*) AS paired_count,
           SUM(CASE WHEN w.created_at = r.updated_at THEN 0 ELSE 1 END) AS exact_mismatch_count,
           SUM(CASE WHEN ABS(
             julianday(replace(w.created_at, 'T', ' '))
             - julianday(replace(r.updated_at, 'T', ' '))
           ) > 0.000001 THEN 1 ELSE 0 END) AS moment_mismatch_count,
           MIN(w.created_at) AS first_log_at,
           MAX(w.created_at) AS last_log_at,
           MIN(r.updated_at) AS first_decision_at,
           MAX(r.updated_at) AS last_decision_at
      FROM workflow_action_logs w
      JOIN recommendations r ON r.id = w.entity_id
      JOIN analysis_tasks t ON t.id = r.task_id
     WHERE w.entity_type = 'recommendation'
       AND w.action = 'expert_decision'
       AND t.target_summary LIKE ?
  `).get(SYNTHETIC_TASK_LIKE);

  return {
    recommendations: {
      count: Number(recommendations.count || 0),
      min_updated_at: recommendations.min_updated_at,
      max_updated_at: recommendations.max_updated_at,
      span_days: spanDays(recommendations, 'min_updated_at', 'max_updated_at'),
    },
    workflow: {
      count: Number(workflow.count || 0),
      min_created_at: workflow.min_created_at,
      max_created_at: workflow.max_created_at,
      span_days: spanDays(workflow, 'min_created_at', 'max_created_at'),
    },
    paired_count: Number(paired.paired_count || 0),
    exact_mismatch_count: Number(paired.exact_mismatch_count || 0),
    moment_mismatch_count: Number(paired.moment_mismatch_count || 0),
    paired_times: {
      first_log_at: paired.first_log_at,
      last_log_at: paired.last_log_at,
      first_decision_at: paired.first_decision_at,
      last_decision_at: paired.last_decision_at,
    },
  };
}

function writeReceipt(evidenceDir, receipt) {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(
    path.join(evidenceDir, 'v65-r25-workflow-business-time.json'),
    `${JSON.stringify(receipt, null, 2)}\n`,
    'utf8',
  );
}

function run(mode, artifactDir, evidenceDir) {
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  try {
    const facts = collectFacts(db);
    if (mode === 'red') {
      assert.ok(facts.recommendations.count > 0, 'R25 红态缺少合成建议数据');
      assert.ok(facts.paired_count > 0, 'R25 红态缺少建议决策工作流日志');
      assert.ok(facts.workflow.span_days < 1, `红态工作流日志不应已跨业务历史：${facts.workflow.span_days}`);
      assert.ok(facts.recommendations.span_days > 1000,
        `红态建议业务时间跨度应超过 1000 天：${facts.recommendations.span_days}`);
      assert.ok(facts.moment_mismatch_count > 0,
        '红态应能观察到工作流日志与所属建议业务时刻不一致');
      const receipt = {
        gate: 'TC65-WORKFLOW-BUSINESS-TIME', result: 'RED',
        generated_at: manifest.generated_at, facts, source: 'readonly-delivery-sql',
      };
      writeReceipt(evidenceDir, receipt);
      console.log(JSON.stringify(receipt));
      return;
    }

    assert.strictEqual(mode, 'green', `R25 mode 不支持：${mode}`);
    assert.strictEqual(facts.workflow.count, facts.recommendations.count,
      `决策建议与 expert_decision 日志数量不一致：${JSON.stringify(facts)}`);
    assert.strictEqual(facts.paired_count, facts.workflow.count,
      `无法逐行关联工作流日志与建议：${JSON.stringify(facts)}`);
    assert.ok(facts.recommendations.span_days > 1000,
      `绿态建议业务时间跨度不足：${facts.recommendations.span_days}`);
    assert.ok(facts.workflow.span_days > 1000,
      `绿态工作流日志仍未保留历史业务时间：${facts.workflow.span_days}`);
    assert.ok(Math.abs(facts.workflow.span_days - facts.recommendations.span_days) < 1,
      `工作流与建议业务时间跨度未对齐：${JSON.stringify(facts)}`);
    assert.strictEqual(facts.moment_mismatch_count, 0,
      `存在逐行业务时刻不一致的工作流日志：${JSON.stringify(facts)}`);
    assert.strictEqual(facts.exact_mismatch_count, 0,
      `工作流日志与建议未使用同一规范化决策时刻：${JSON.stringify(facts)}`);
    const receipt = {
      gate: 'TC65-WORKFLOW-BUSINESS-TIME', result: 'GREEN',
      generated_at: manifest.generated_at, facts, source: 'readonly-isolated-seed-sql',
    };
    writeReceipt(evidenceDir, receipt);
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

// R6 用 `process.execPath`（= electron.exe）spawn 本脚本。Electron 下顶层未捕获异常
// 不会让进程退出，断言失败会把整条 R6 挂死而不是落红（2026-08-17 在 R27 上实测）。
try {
  run(arg('--mode') || 'green', requiredPath('--artifact-dir'),
    arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : undefined);
  process.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
}

// R6 由 Electron spawn 本脚本；同步收据写完后显式退出，避免 Electron 无窗口常驻。
process.exit(0);
