/**
 * V6.5 R22：组织、角色与生产批次关联多样性门。
 *
 * 运行方式：
 *   node test/v65-r22-org-diversity.js --artifact-dir <旧交付目录> --mode red
 *   node test/v65-r22-org-diversity.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 数据库只读检查；不修改交付库或活动用户库。green 可以直接接收没有 manifest 的
 * 隔离种子库，便于在三年 S3/S5 门之后做聚焦复核。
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
const SYNTHETIC_BATCH_SOURCE = 'V65_SYNTHETIC_DEMO';
const OPERATOR_PREFIX = 'v65_%';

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

function distinctFacts(db) {
  const taskWhere = `target_summary LIKE ?`;
  const valueCount = (column) => Number(db.prepare(
    `SELECT COUNT(DISTINCT ${column}) AS n FROM analysis_tasks
      WHERE ${taskWhere} AND ${column} IS NOT NULL AND TRIM(CAST(${column} AS TEXT)) <> ''`,
  ).get(SYNTHETIC_TASK_LIKE).n);
  const taskBounds = db.prepare(`
    SELECT MIN(created_at) AS min_created_at, MAX(created_at) AS max_created_at,
           COUNT(DISTINCT substr(created_at, 1, 7)) AS months
      FROM analysis_tasks WHERE ${taskWhere}
  `).get(SYNTHETIC_TASK_LIKE);
  const firstTask = db.prepare(`
    SELECT shift_code, operator_name, creator_user_id
      FROM analysis_tasks WHERE ${taskWhere} ORDER BY created_at ASC, id ASC LIMIT 1
  `).get(SYNTHETIC_TASK_LIKE);
  const lastTask = db.prepare(`
    SELECT shift_code, operator_name, creator_user_id
      FROM analysis_tasks WHERE ${taskWhere} ORDER BY created_at DESC, id DESC LIMIT 1
  `).get(SYNTHETIC_TASK_LIKE);
  // 「首尾两行不相等」是看运气的判据：四个取值时首尾撞车有 1/4 概率，判据会随
  // 生成顺序时红时绿，且撞不车也不能证明中间铺开了。改判每一维在**首年与末年
  // 各自**都有多个取值——这既更强，也不依赖端点落在哪一行。
  const edgeYearSpread = (column) => db.prepare(`
    SELECT substr(created_at, 1, 4) AS yr, COUNT(DISTINCT ${column}) AS n
      FROM analysis_tasks
     WHERE ${taskWhere} AND ${column} IS NOT NULL
       AND substr(created_at, 1, 4) IN (
         (SELECT substr(MIN(created_at), 1, 4) FROM analysis_tasks WHERE ${taskWhere}),
         (SELECT substr(MAX(created_at), 1, 4) FROM analysis_tasks WHERE ${taskWhere})
       )
     GROUP BY yr ORDER BY yr
  `).all(SYNTHETIC_TASK_LIKE, SYNTHETIC_TASK_LIKE, SYNTHETIC_TASK_LIKE)
    .map(row => ({ year: row.yr, distinct: Number(row.n) }));
  const decisionFacts = db.prepare(`
    SELECT COUNT(DISTINCT w.actor_user_id) AS actor_distinct,
           COUNT(DISTINCT CASE WHEN u.role='operator' THEN w.actor_user_id END) AS operator_actor_distinct,
           COUNT(*) AS decision_count,
           MIN(w.created_at) AS first_decision_at,
           MAX(w.created_at) AS last_decision_at
      FROM workflow_action_logs w
      JOIN recommendations r ON r.id=w.entity_id
      JOIN analysis_tasks t ON t.id=r.task_id AND t.target_summary LIKE ?
      LEFT JOIN users u ON u.id=w.actor_user_id
     WHERE w.entity_type='recommendation' AND w.action='expert_decision'
  `).get(SYNTHETIC_TASK_LIKE);
  const supplierFacts = db.prepare(`
    SELECT COUNT(DISTINCT supplier_id) AS supplier_distinct,
           COUNT(DISTINCT substr(received_at, 1, 7)) AS supplier_months,
           MIN(received_at) AS first_received_at,
           MAX(received_at) AS last_received_at
      FROM material_lots WHERE source_system=?
  `).get(SYNTHETIC_BATCH_SOURCE);
  const users = db.prepare(`
    SELECT u.id,u.username,u.display_name,u.role,
           (SELECT COUNT(*) FROM analysis_tasks t
             WHERE t.target_summary LIKE ? AND t.creator_user_id=u.id) AS task_count,
           (SELECT COUNT(DISTINCT w.id) FROM workflow_action_logs w
             JOIN recommendations r ON r.id=w.entity_id
             JOIN analysis_tasks t ON t.id=r.task_id AND t.target_summary LIKE ?
            WHERE w.entity_type='recommendation' AND w.action='expert_decision'
              AND w.actor_user_id=u.id) AS decision_count
      FROM users u WHERE u.username LIKE ? ORDER BY u.id
  `).all(SYNTHETIC_TASK_LIKE, SYNTHETIC_TASK_LIKE, OPERATOR_PREFIX);
  return {
    shift_distinct: valueCount('shift_code'),
    operator_distinct: valueCount('operator_name'),
    creator_distinct: valueCount('creator_user_id'),
    responsible_distinct: valueCount('responsible_user_id'),
    executor_distinct: valueCount('executor_user_id'),
    responsible_null: Number(db.prepare(`SELECT COUNT(*) AS n FROM analysis_tasks WHERE ${taskWhere} AND responsible_user_id IS NULL`).get(SYNTHETIC_TASK_LIKE).n),
    executor_null: Number(db.prepare(`SELECT COUNT(*) AS n FROM analysis_tasks WHERE ${taskWhere} AND executor_user_id IS NULL`).get(SYNTHETIC_TASK_LIKE).n),
    supplier_distinct: Number(supplierFacts.supplier_distinct || 0),
    task_bounds: taskBounds,
    first_task: firstTask,
    last_task: lastTask,
    edge_year_spread: {
      shift_code: edgeYearSpread('shift_code'),
      operator_name: edgeYearSpread('operator_name'),
      creator_user_id: edgeYearSpread('creator_user_id'),
    },
    decision: {
      actor_distinct: Number(decisionFacts.actor_distinct || 0),
      operator_actor_distinct: Number(decisionFacts.operator_actor_distinct || 0),
      decision_count: Number(decisionFacts.decision_count || 0),
      first_decision_at: decisionFacts.first_decision_at,
      last_decision_at: decisionFacts.last_decision_at,
    },
    supplier: supplierFacts,
    users,
  };
}

function userWithTaskAndDecision(facts) {
  return facts.users.filter(user => user.role === 'operator'
    && Number(user.task_count) > 0 && Number(user.decision_count) > 0);
}

function green(facts) {
  // 每一维在时间轴的首年与末年都必须出现多个取值：既排除"只在某一段铺开"，
  // 也不像端点比较那样受生成顺序影响。
  const spreadOk = (rows) => Array.isArray(rows) && rows.length >= 2
    && rows.every(row => row.distinct >= 2);
  const timeSpread = Number(facts.task_bounds.months || 0) >= 36
    && String(facts.task_bounds.min_created_at || '') < String(facts.task_bounds.max_created_at || '')
    && spreadOk(facts.edge_year_spread.shift_code)
    && spreadOk(facts.edge_year_spread.operator_name)
    && spreadOk(facts.edge_year_spread.creator_user_id);
  return facts.shift_distinct >= 2
    && facts.operator_distinct >= 2
    && facts.creator_distinct >= 2
    && facts.responsible_distinct >= 2
    && facts.executor_distinct >= 2
    && facts.responsible_null === 0
    && facts.executor_null === 0
    && facts.supplier_distinct >= 2
    && facts.decision.actor_distinct >= 2
    && facts.decision.operator_actor_distinct >= 2
    && facts.decision.decision_count > 0
    && userWithTaskAndDecision(facts).length >= 1
    && timeSpread
    && Number(facts.supplier.supplier_months || 0) >= 2;
}

function writeReceipt(evidenceDir, receipt) {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'v65-r22-org-diversity.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
}

function run(mode, artifactDir, evidenceDir) {
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  try {
    const facts = distinctFacts(db);
    if (mode === 'red') {
      assert.ok(facts.shift_distinct <= 1, `红态班次不应已多样化：${facts.shift_distinct}`);
      assert.ok(facts.operator_distinct <= 1, `红态操作者不应已多样化：${facts.operator_distinct}`);
      assert.ok(facts.creator_distinct <= 1, `红态创建者不应已多样化：${facts.creator_distinct}`);
      assert.strictEqual(facts.responsible_distinct, 0, `红态责任人不应已有数据：${facts.responsible_distinct}`);
      assert.strictEqual(facts.executor_distinct, 0, `红态执行人不应已有数据：${facts.executor_distinct}`);
      assert.ok(facts.decision.actor_distinct <= 1, `红态决策者不应已多样化：${facts.decision.actor_distinct}`);
      assert.ok(facts.supplier_distinct <= 1, `红态供应商不应已多样化：${facts.supplier_distinct}`);
      const receipt = {
        gate: 'TC65-ORG-DIVERSITY', result: 'RED', generated_at: manifest.generated_at,
        facts, source: 'readonly-delivery-sql',
      };
      writeReceipt(evidenceDir, receipt);
      console.log(JSON.stringify(receipt));
      return;
    }
    assert.strictEqual(mode, 'green', `R22 mode 不支持：${mode}`);
    assert.ok(green(facts), `R22 绿态不成立：${JSON.stringify(facts)}`);
    const receipt = {
      gate: 'TC65-ORG-DIVERSITY', result: 'GREEN', generated_at: manifest.generated_at,
      facts,
      operators_with_task_and_decision: userWithTaskAndDecision(facts),
      source: 'readonly-isolated-seed-sql',
    };
    writeReceipt(evidenceDir, receipt);
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

// R6 用 `process.execPath`（= electron.exe）spawn 本脚本。Electron 下顶层未捕获异常
// 不会让进程退出，断言失败会把整条 R6 挂死而不是落红（2026-08-17 在 R27 上实测）。
// 成败两条路径都必须显式落退出码。
try {
  run(arg('--mode') || 'green', requiredPath('--artifact-dir'), arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : undefined);
  process.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
}
