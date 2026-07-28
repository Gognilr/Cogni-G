#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 P2 SQLite 慢查询采样器（配合 S3 大数据样本）。
 *
 * 在**独立 scratch 库**上，对三条"页面打开"数据路径的真实热点 SQL 做 median-of-K 计时 +
 * EXPLAIN QUERY PLAN 扫描/索引判定，输出排序报告。**不改动任何业务逻辑**，纯读侧采样，
 * 报告模式（不进阻断门）。SQL 均镜像自真实仓储热路径：
 *   - 任务中心列表：analysis_tasks 分页/COUNT/深翻页/过滤（task-repository.listTasks）
 *   - 工艺图谱：cp_graph_nodes 全量加载 + 子图 BFS WITH RECURSIVE CTE（graph-repository.getSubgraph）
 *   - 任务数据/经济核算：task_process_metric_values 按 task_id 取数 + GROUP BY field_code 聚合 + 字典 join
 *
 * 用法：
 *   npm run build
 *   electron scripts/slow-query-sample.js --scale=100000            # 自建 10 万级 scratch 采样
 *   electron scripts/slow-query-sample.js --scale=1000000           # 100 万级
 *   electron scripts/slow-query-sample.js --db=D:/tmp/big.db        # 复用已 seed 的库
 *   报告写入 docs/V5.2/metrics/perf-slowquery-YYYY-MM-DD.{json,md}
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app } = require('electron');
const { seedLargeData } = require('./seed-large-data');
const { resolveDiagnosticOutput } = require('./diagnostic-output');

const ROOT = path.resolve(__dirname, '..');
const PROGRESS = path.join(os.tmpdir(), 'cogni-slowquery-progress.log');

function parseArgs(argv) {
  const a = { scale: 100000, db: null, k: 7 };
  for (const s of argv) {
    if (s.startsWith('--scale=')) a.scale = Math.max(1, parseInt(s.slice(8), 10) || 100000);
    else if (s.startsWith('--db=')) a.db = s.slice(5);
    else if (s.startsWith('--k=')) a.k = Math.max(3, parseInt(s.slice(4), 10) || 7);
  }
  return a;
}
function mark(m) { try { fs.appendFileSync(PROGRESS, `[${new Date().toISOString()}] ${m}\n`); } catch (_) {} try { process.stdout.write(m + '\n'); } catch (_) {} }
function median(arr) { const s = arr.slice().sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }

function planText(db, sql, params) {
  try {
    const rows = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...(params || []));
    return rows.map(r => r.detail).join(' | ');
  } catch (e) { return '(plan n/a: ' + e.message + ')'; }
}
function planFlag(plan) {
  // 大表全表扫描 = 随 N 线性增长的成本热点
  const scanBig = /SCAN (analysis_tasks|task_process_metric_values|cp_graph_nodes|cp_graph_edges)\b/i.test(plan) && !/USING (COVERING )?INDEX/i.test(plan.split('SCAN')[0] || '');
  if (/SCAN (analysis_tasks|task_process_metric_values|cp_graph_nodes|cp_graph_edges)/i.test(plan) && !/USING INDEX|USING COVERING INDEX/i.test(plan)) return 'SCAN';
  if (/USING (COVERING )?INDEX|SEARCH/i.test(plan)) return 'INDEX';
  return 'MIXED';
}

function bench(db, name, sql, params, k) {
  const stmt = db.prepare(sql);
  const isSelectAll = /^\s*select/i.test(sql);
  const run = () => (isSelectAll ? stmt.all(...(params || [])) : stmt.get(...(params || [])));
  run(); // warmup（预热页缓存）
  const samples = [];
  let rowCount = 0;
  for (let i = 0; i < k; i++) {
    const t0 = process.hrtime.bigint();
    const r = run();
    const t1 = process.hrtime.bigint();
    samples.push(Number(t1 - t0) / 1e6);
    rowCount = Array.isArray(r) ? r.length : (r ? 1 : 0);
  }
  const plan = planText(db, sql, params);
  return { name, medianMs: +median(samples).toFixed(3), minMs: +Math.min(...samples).toFixed(3), maxMs: +Math.max(...samples).toFixed(3), rows: rowCount, plan, flag: planFlag(plan) };
}

function buildQueries(db) {
  const total = db.prepare('SELECT COUNT(*) c FROM analysis_tasks').get().c;
  const deepOffset = Math.max(0, total - 50);
  // 选一个"上下游都富"的锚节点做 BFS（取中段节点）
  const anchor = db.prepare("SELECT node_id FROM cp_graph_nodes WHERE node_id LIKE 'perf_n_%' ORDER BY node_id LIMIT 1 OFFSET 1").get();
  const anchorId = anchor ? anchor.node_id : 'perf_n_1';
  const sampleTask = db.prepare('SELECT task_id FROM task_process_metric_values LIMIT 1').get();
  const taskId = sampleTask ? sampleTask.task_id : 1;

  const SUBGRAPH_CTE = (up, down) => `
    WITH RECURSIVE
      upstream(node_id, depth) AS (
        SELECT e.from_node, 1 FROM cp_graph_edges e WHERE e.to_node = ? AND e.is_active = 1
        UNION
        SELECT e.from_node, u.depth + 1 FROM cp_graph_edges e JOIN upstream u ON e.to_node = u.node_id WHERE e.is_active = 1 AND u.depth < ${up}
      ),
      downstream(node_id, depth) AS (
        SELECT e.to_node, 1 FROM cp_graph_edges e WHERE e.from_node = ? AND e.is_active = 1
        UNION
        SELECT e.to_node, d.depth + 1 FROM cp_graph_edges e JOIN downstream d ON e.from_node = d.node_id WHERE e.is_active = 1 AND d.depth < ${down}
      ),
      all_node_ids(node_id) AS (SELECT ? UNION SELECT node_id FROM upstream UNION SELECT node_id FROM downstream)
    SELECT node_id FROM all_node_ids`;

  return [
    { name: '任务列表·COUNT（过滤未归档）', sql: `SELECT COUNT(*) c FROM analysis_tasks WHERE (is_archived IS NULL OR is_archived=0)`, params: [] },
    { name: '任务列表·首页 50（ORDER created_at DESC LIMIT 50 OFFSET 0）', sql: `SELECT * FROM analysis_tasks WHERE (is_archived IS NULL OR is_archived=0) ORDER BY created_at DESC LIMIT 50 OFFSET 0`, params: [] },
    { name: `任务列表·深翻页（OFFSET ${deepOffset}）`, sql: `SELECT * FROM analysis_tasks WHERE (is_archived IS NULL OR is_archived=0) ORDER BY created_at DESC LIMIT 50 OFFSET ?`, params: [deepOffset] },
    { name: '任务列表·多条件过滤（creator+status）', sql: `SELECT * FROM analysis_tasks WHERE creator_user_id=? AND task_status=? AND (is_archived IS NULL OR is_archived=0) ORDER BY created_at DESC LIMIT 50 OFFSET 0`, params: [1, 'draft'] },
    { name: '工艺图谱·全量活跃节点加载', sql: `SELECT * FROM cp_graph_nodes WHERE is_active=1`, params: [] },
    { name: '工艺图谱·子图 BFS CTE（up2/down1）', sql: SUBGRAPH_CTE(2, 1), params: [anchorId, anchorId, anchorId] },
    { name: '工艺图谱·子图 BFS CTE（up4/down4 深遍历）', sql: SUBGRAPH_CTE(4, 4), params: [anchorId, anchorId, anchorId] },
    { name: '任务数据·按 task_id 取全部测点', sql: `SELECT * FROM task_process_metric_values WHERE task_id=?`, params: [taskId] },
    { name: '经济核算·GROUP BY field_code 聚合（全表 rollup）', sql: `SELECT field_code, COUNT(*) c, AVG(actual_value) a FROM task_process_metric_values GROUP BY field_code`, params: [] },
    { name: '字段元数据·测点×字典 LEFT JOIN（按 task_id）', sql: `SELECT v.field_code, d.field_name, d.process_code FROM task_process_metric_values v LEFT JOIN field_dictionary d ON v.field_code=d.field_code WHERE v.task_id=?`, params: [taskId] },
  ];
}

function runSampling(db, k) {
  const queries = buildQueries(db);
  const results = [];
  for (const q of queries) { mark('  sampling: ' + q.name); results.push(bench(db, q.name, q.sql, q.params, k)); }
  results.sort((a, b) => b.medianMs - a.medianMs);
  return results;
}

function writeReport(scale, counts, results, machineInfo, outputDir) {
  const date = new Date().toISOString().slice(0, 10);
  const metricsDir = outputDir;
  fs.mkdirSync(metricsDir, { recursive: true });
  const json = { date, scale, rowCounts: counts, machine: machineInfo, results };
  fs.writeFileSync(path.join(metricsDir, `perf-slowquery-${date}.json`), JSON.stringify(json, null, 2));

  const md = [];
  md.push(`# SQLite 慢查询采样（V5.2 P2）· ${date}`);
  md.push('');
  md.push(`> 由 \`electron scripts/slow-query-sample.js\` 生成。median-of-${results.length ? '' : ''}K 计时 + EXPLAIN QUERY PLAN 判定，报告模式不阻断。SQL 镜像真实仓储热路径。`);
  md.push(`> 样本规模：task_process_metric_values ≈ **${scale.toLocaleString()}** 行；机器：${machineInfo.cpu} / ${machineInfo.memGb}GB / node ${machineInfo.node}。`);
  md.push('');
  md.push('## 行数快照');
  md.push('');
  md.push('| 表 | 行数 |');
  md.push('| --- | ---: |');
  for (const [t, n] of Object.entries(counts)) md.push(`| ${t} | ${n.toLocaleString()} |`);
  md.push('');
  md.push('## 采样结果（按 median 耗时降序）');
  md.push('');
  md.push('| # | 查询 | median(ms) | min/max | 返回行 | 计划 | 判定 |');
  md.push('| ---: | --- | ---: | --- | ---: | --- | :--: |');
  results.forEach((r, i) => {
    md.push(`| ${i + 1} | ${r.name} | **${r.medianMs}** | ${r.minMs}/${r.maxMs} | ${r.rows} | \`${r.plan.replace(/\|/g, '¦').slice(0, 90)}\` | ${r.flag} |`);
  });
  md.push('');
  md.push('## 判定说明');
  md.push('');
  md.push('- **INDEX**：EXPLAIN 命中 SEARCH/USING INDEX，点查/过滤走索引，成本近似 O(log N)。');
  md.push('- **SCAN**：大表全表扫描，成本随行数线性增长，是随规模退化的热点。');
  md.push('- **MIXED**：既有索引段又有扫描/临时表（常见于 GROUP BY / ORDER BY 排序）。');
  md.push('');
  const scans = results.filter(r => r.flag === 'SCAN' || r.flag === 'MIXED');
  md.push('## 结论与建议（先报告不阻断）');
  md.push('');
  if (scans.length === 0) {
    md.push('- 本轮全部查询均索引命中，无大表全表扫描热点。');
  } else {
    md.push('- 扫描/排序热点（随规模退化，优先关注）：');
    scans.forEach(r => md.push(`  - **${r.name}**（${r.medianMs}ms，${r.flag}）`));
  }
  md.push('- 通用建议：①任务列表深翻页（大 OFFSET）用 keyset/游标分页替代 OFFSET；②经济核算全表 GROUP BY 若成热点，可加 `(field_code)` 覆盖索引或增量物化；③子图 BFS 深度已由 IPC 层限 [0,5]，from_node/to_node/is_active 索引齐全，主要成本在高扇出图；④listAllNodes 全量返回随节点数增长，前端可分页/按工艺过滤。');
  md.push('- 索引现状：`analysis_tasks`（created_at/task_status/creator_user_id/task_type 均有索引）、`task_process_metric_values`（task_id/stage_id/unit_id/field_code 均有索引）、`cp_graph_edges`（from_node/to_node/is_active）、`cp_graph_nodes`（is_active/process_code）——**点查路径索引覆盖良好，残余成本主要是扫描型聚合与深翻页，非缺索引**。');
  md.push('');
  md.push(`JSON 原始数据：\`docs/V5.2/metrics/perf-slowquery-${date}.json\``);
  fs.writeFileSync(path.join(metricsDir, `perf-slowquery-${date}.md`), md.join('\n'));
  return { date, mdPath: path.join(metricsDir, `perf-slowquery-${date}.md`) };
}

function isCliInvocation() {
  return require.main === module
    || process.argv.some(arg => /slow-query-sample\.js$/i.test(String(arg).replace(/\\/g, '/')));
}

if (isCliInvocation()) {
  const args = parseArgs(process.argv.slice(2));
  const output = resolveDiagnosticOutput(process.argv.slice(2), {
    name: 'slow-query-sample',
    baselineDir: path.join(ROOT, 'docs', 'V5.2', 'metrics'),
  });
  const userData = path.join(os.tmpdir(), 'cogni-slowq-' + Date.now());
  app.setPath('userData', userData);
  app.commandLine.appendSwitch('disable-gpu');
  try { fs.writeFileSync(PROGRESS, ''); } catch (_) {}
  app.whenReady().then(() => {
    mark('BOOT slow-query-sample');
    const dbMod = require(path.join(ROOT, 'dist/main/database'));
    const dbPath = args.db || path.join(userData, 'slowq-seed.db');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    mark('initDatabase ' + dbPath);
    dbMod.initDatabase(dbPath);
    const db = dbMod.getDatabase();
    let counts;
    if (args.db) {
      mark('复用已有库，跳过 seed');
      counts = {
        analysis_tasks: db.prepare('SELECT COUNT(*) c FROM analysis_tasks').get().c,
        cp_graph_nodes: db.prepare('SELECT COUNT(*) c FROM cp_graph_nodes').get().c,
        cp_graph_edges: db.prepare('SELECT COUNT(*) c FROM cp_graph_edges').get().c,
        task_process_metric_values: db.prepare('SELECT COUNT(*) c FROM task_process_metric_values').get().c,
        field_dictionary: db.prepare('SELECT COUNT(*) c FROM field_dictionary').get().c,
      };
    } else {
      mark('seeding scale=' + args.scale);
      const res = seedLargeData(db, { scale: args.scale, log: mark });
      counts = res.counts;
    }
    const scaleActual = counts.task_process_metric_values;
    mark('sampling (k=' + args.k + ')...');
    const results = runSampling(db, args.k);
    const cpus = os.cpus();
    const machineInfo = { cpu: (cpus[0] && cpus[0].model || 'unknown').trim(), cores: cpus.length, memGb: Math.round(os.totalmem() / 1073741824), node: process.version, platform: `${os.platform()} ${os.release()}` };
    const { date, mdPath } = writeReport(scaleActual, counts, results, machineInfo, output.outputDir);
    mark('报告已写入：' + mdPath);
    mark('TOP3 慢查询：');
    results.slice(0, 3).forEach(r => mark(`  ${r.medianMs}ms  ${r.flag}  ${r.name}`));
    if (!args.db) { try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {} }
    mark('DONE ' + date);
    app.exit(0);
  }).catch((e) => { mark('ERROR ' + (e && e.stack || e)); app.exit(1); });
}
