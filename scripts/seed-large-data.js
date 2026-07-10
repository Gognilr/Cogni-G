#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 S3 大数据量压力样本生成器。
 *
 * 在**独立 scratch 库**（默认 userData 下临时目录，绝不碰生产/主库）里，向关键大表批量
 * 灌入可分级的合成数据，供 S3 压测与 P2 慢查询采样使用。不提交任何二进制库。
 *
 * 关键表（覆盖三条"页面打开"数据路径）：
 *   - analysis_tasks                 → 任务中心列表（分页/过滤/COUNT）
 *   - cp_graph_nodes / cp_graph_edges → 工艺图谱全量加载 + 子图 BFS（WITH RECURSIVE CTE）
 *   - field_dictionary               → 字段元数据 join
 *   - task_process_metric_values     → 任务数据编辑器加载（按 task_id）+ 经济核算聚合（GROUP BY field_code）
 *
 * 用法：
 *   npm run build
 *   electron scripts/seed-large-data.js --scale=100000            # 10 万级（默认）
 *   electron scripts/seed-large-data.js --scale=1000000 --keep    # 100 万级，保留库文件
 *   electron scripts/seed-large-data.js --scale=100000 --out=D:/tmp/big.db
 *
 * --scale     = task_process_metric_values 目标行数（最大表基准），其余表按比例派生
 * --out       = 指定 scratch 库路径（默认 userData 临时目录）
 * --keep      = 结束后不删除库文件（供 slow-query-sample.js 复用）
 *
 * 亦作为模块被 slow-query-sample.js require：module.exports.seedLargeData(db, opts)。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const a = { scale: 100000, out: null, keep: false };
  for (const s of argv) {
    if (s.startsWith('--scale=')) a.scale = Math.max(1, parseInt(s.slice(8), 10) || 100000);
    else if (s.startsWith('--out=')) a.out = s.slice(6);
    else if (s === '--keep') a.keep = true;
  }
  return a;
}

// ── 通用批量插入：introspect 列 → 自动补必填无默认列 → 事务分批 ─────────────────
function makeBulkInserter(db, table) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  // 跳过 INTEGER 主键（rowid 别名，由 sqlite 自增）；TEXT 主键必须由 rowFn 提供
  const isIntPk = (c) => c.pk && /INT/i.test(c.type || '');
  const required = cols.filter(c => c.notnull && c.dflt_value == null && !isIntPk(c));
  const autofill = (c) => (/INT|REAL|NUM|DOUB|FLOA/i.test(c.type || '') ? 0 : '');
  return function bulkInsert(count, rowFn, batch = 5000) {
    // 用第一行确定实际写入列集合 = provided ∪ required（去掉 INTEGER 主键）
    const sample = rowFn(0);
    const colSet = new Map();
    for (const c of cols) {
      if (isIntPk(c)) continue;
      if (Object.prototype.hasOwnProperty.call(sample, c.name) || c.notnull && c.dflt_value == null) {
        colSet.set(c.name, c);
      }
    }
    const names = Array.from(colSet.keys());
    const stmt = db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`);
    const insertMany = db.transaction((from, to) => {
      for (let i = from; i < to; i++) {
        const r = rowFn(i);
        const vals = names.map(n => {
          const v = r[n];
          if (v !== undefined) return v;
          return autofill(colSet.get(n));
        });
        stmt.run(vals);
      }
    });
    for (let i = 0; i < count; i += batch) insertMany(i, Math.min(i + batch, count));
  };
}

/**
 * 向已打开的 db 灌入分级合成数据。返回各表行数与耗时。
 * @param {*} db  better-sqlite3 实例（来自 dbMod.getDatabase()）
 * @param {{scale:number, log?:(m:string)=>void}} opts
 */
function seedLargeData(db, opts = {}) {
  const scale = Math.max(1, opts.scale || 100000);
  const log = opts.log || (() => {});
  // 规模派生：最大表=scale；任务数=scale/10（每任务约 10 个测点）封顶 20 万；
  // 字段字典=200；节点=max(2000, scale/50) 封顶 2 万；边≈节点×3。
  const numMetrics = scale;
  const numTasks = Math.min(200000, Math.max(50, Math.floor(scale / 10)));
  const numFields = 200;
  const numNodes = Math.min(20000, Math.max(2000, Math.floor(scale / 50)));
  const numEdges = numNodes * 3;
  const PROCESSES = ['needle_coke', 'ethylene', 'pta', 'ammonia', 'methanol'];
  const STATUSES = ['draft', 'data_collecting', 'analyzing', 'review_pending', 'review_completed', 'archived'];
  const timings = {};
  const time = (name, fn) => { const t = Date.now(); fn(); timings[name] = Date.now() - t; };

  // 合成期间关闭 FK 强制（scratch 库合成数据，跨表引用不必真实）
  const fkPrev = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.pragma('synchronous = OFF'); // 合成加速（scratch 库，掉电无所谓）

  const bulk = (t) => makeBulkInserter(db, t);

  time('field_dictionary', () => {
    bulk('field_dictionary')(numFields, (i) => ({
      field_code: `perf_f_${i}`,
      field_name: `压测字段${i}`,
      field_category: 'process',
      standard_field_type: 'temperature',
      process_code: PROCESSES[i % PROCESSES.length],
      unit: '℃',
    }));
  });

  time('analysis_tasks', () => {
    bulk('analysis_tasks')(numTasks, (i) => ({
      task_code: `PERF-T-${i}`,
      task_name: `压测任务${i}`,
      task_type: 'current_optimization',
      task_source: 'manual_create',
      creator_name: `op${i % 20}`,
      creator_user_id: (i % 20) + 1,
      target_summary: '压测样本',
      confidentiality_level: 'normal',
      task_status: STATUSES[i % STATUSES.length],
      process_code: PROCESSES[i % PROCESSES.length],
      is_archived: (i % STATUSES.length === 5) ? 1 : 0,
      // created_at 递增，制造 ORDER BY created_at DESC 的真实分布
      created_at: new Date(Date.UTC(2020, 0, 1) + i * 60000).toISOString(),
      updated_at: new Date(Date.UTC(2020, 0, 1) + i * 60000).toISOString(),
    }));
  });

  // 图节点：链式 + 分叉，保证 BFS 有真实上下游可遍历
  time('cp_graph_nodes', () => {
    bulk('cp_graph_nodes')(numNodes, (i) => ({
      node_id: `perf_n_${i}`,
      node_type: 'unit',
      display_name: `压测节点${i}`,
      node_code: `PN${i}`,
      process_code: PROCESSES[i % PROCESSES.length],
      is_active: 1,
    }));
  });
  time('cp_graph_edges', () => {
    // 每条边连相邻/近邻节点，形成可 BFS 的连通链（同 process 内）
    bulk('cp_graph_edges')(numEdges, (i) => {
      const from = i % numNodes;
      const to = (i + 1 + (i % 3)) % numNodes; // 小跨度分叉
      return {
        edge_id: `perf_e_${i}`,
        from_node: `perf_n_${from}`,
        to_node: `perf_n_${to}`,
        edge_type: 'material',
        is_active: 1,
      };
    });
  });

  time('task_process_metric_values', () => {
    bulk('task_process_metric_values')(numMetrics, (i) => ({
      task_id: (i % numTasks) + 1,
      task_process_stage_id: (i % 5000) + 1,
      task_process_unit_id: (i % 20000) + 1,
      field_code: `perf_f_${i % numFields}`,
      field_name: `压测字段${i % numFields}`,
      actual_value: (i % 1000) * 0.37,
      setpoint_value: (i % 1000) * 0.37 + 1,
      unit: '℃',
    }), 10000);
  });

  db.pragma('synchronous = NORMAL');
  db.pragma(`foreign_keys = ${fkPrev ? 'ON' : 'OFF'}`);

  const counts = {
    field_dictionary: db.prepare('SELECT COUNT(*) c FROM field_dictionary').get().c,
    analysis_tasks: db.prepare('SELECT COUNT(*) c FROM analysis_tasks').get().c,
    cp_graph_nodes: db.prepare('SELECT COUNT(*) c FROM cp_graph_nodes').get().c,
    cp_graph_edges: db.prepare('SELECT COUNT(*) c FROM cp_graph_edges').get().c,
    task_process_metric_values: db.prepare('SELECT COUNT(*) c FROM task_process_metric_values').get().c,
  };
  return { scale, counts, timings, sampleNodeId: 'perf_n_0', sampleTaskId: 1 };
}

module.exports = { seedLargeData };

// ── 独立运行（electron）────────────────────────────────────────────────────────
// electron bootstrap 持有 require.main，故同 migration-drill 用 argv 兜底判定入口。
function isCliInvocation() {
  return require.main === module
    || process.argv.some(arg => /seed-large-data\.js$/i.test(String(arg).replace(/\\/g, '/')));
}
if (isCliInvocation()) {
  const { app } = require('electron');
  const args = parseArgs(process.argv.slice(2));
  const userData = path.join(os.tmpdir(), 'cogni-perf-' + Date.now());
  app.setPath('userData', userData);
  app.commandLine.appendSwitch('disable-gpu');
  const progressFile = path.join(os.tmpdir(), 'cogni-seed-progress.log');
  const mark = (m) => { try { fs.appendFileSync(progressFile, `[${new Date().toISOString()}] ${m}\n`); } catch (_) {} process.stdout.write(m + '\n'); };
  try { fs.writeFileSync(progressFile, ''); } catch (_) {}
  app.whenReady().then(() => {
    mark('BOOT seed-large-data scale=' + args.scale);
    const dbMod = require(path.join(ROOT, 'dist/main/database'));
    const dbPath = args.out || path.join(userData, 'seed-large.db');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    mark('initDatabase ' + dbPath);
    dbMod.initDatabase(dbPath);
    const db = dbMod.getDatabase();
    mark('seeding...');
    const t0 = Date.now();
    const res = seedLargeData(db, { scale: args.scale, log: mark });
    const totalMs = Date.now() - t0;
    let sizeMb = 0;
    try { sizeMb = fs.statSync(dbPath).size / 1048576; } catch (_) {}
    const lines = [`── S3 大数据压力样本生成（scale=${args.scale}）──`];
    for (const [t, n] of Object.entries(res.counts)) {
      lines.push(`  ✓ ${t.padEnd(28)} ${String(n).padStart(9)} 行  (${res.timings[t] || 0} ms)`);
    }
    lines.push(`  库文件：${dbPath}  (${sizeMb.toFixed(1)} MB)`);
    lines.push(`  总耗时：${totalMs} ms`);
    mark(lines.join('\n'));
    if (!args.out && !args.keep) {
      try { fs.rmSync(userData, { recursive: true, force: true }); mark('(临时库已清理；--keep 可保留)'); } catch (_) {}
    } else {
      mark(`库已保留，供 slow-query-sample.js 复用：--db=${dbPath}`);
    }
    mark('DONE');
    app.exit(0);
  }).catch((e) => { mark('ERROR ' + (e && e.stack || e)); app.exit(1); });
}
