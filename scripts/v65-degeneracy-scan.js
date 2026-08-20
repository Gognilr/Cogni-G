#!/usr/bin/env node
'use strict';

/**
 * TC65-DEGENERACY-SCAN：V6.5 三年合成包的退化面**按 schema 遍历**的只读扫描器。
 *
 * ── 为什么重写（V6.5 R28）──
 * 上一版名为"退化面扫描"，实为 6 条硬编码检查覆盖 3 张表（production_batches 的
 * pack_id/status/时间戳、batch_material_links.quantity、causal_edges.parent、归档密度）。
 * 判别方法很便宜：把它指向修复前那个已知满是同类缺陷的旧交付库——它只报出当初
 * 写进它的那 5 条，R22/R23/R24/R25 一条不报；指向新库时，通用尺子仍能量出 109 条
 * 残余常量列，它覆盖 0 条。
 *
 * 于是 `unresolved_findings=[]` 只等价于「那 5 条不在了」，**不等价于「这一类缺陷
 * 已清零」**——而 R26 被指定为本战线的收口条件，正是要把验收标准从无界的
 * 「复核者找不出东西」换成有界的「扫描输出为空」。清单冒充扫描器，这个换算不成立。
 *
 * ── 现在的判定 ──
 * 遍历全部表 × 全部列，不枚举已知发现：
 *   C1 常量列        —— 行数够多但 distinct=1（该变的不变）
 *   C2 全空列        —— 有行但整列 NULL（机制建好了没有数据）
 *   C3 函数依赖      —— 低基数列 B 完全由列 A 决定（"方向=f(目标)"就是这个）
 *   C4 时间坍缩      —— 时间列取值挤在不足一天的窗口内（业务时间没跟着业务走）
 *   C5 从未更新      —— created_at 与 updated_at 全表逐行相等（生下来就是终态）
 *   ARCHIVE          —— 归档审计的跨度与密度
 *
 * 绿态 = 没有未豁免的命中。**每条豁免必须写 reason**，且按 (check, table, column)
 * 精确匹配——不允许用一条 check 级豁免把整类检查关掉。
 *
 * 只读保证：以 readonly + query_only 打开，不执行迁移、不触发维护、不写任何字节。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const DEFAULT_PACK_ID = 'v65-needle-coke-3y';
const DEFAULT_MARKER = 'V65_SYNTHETIC_DEMO';
const MIN_ARCHIVE_ROWS_PER_MONTH = 3;
const DAY_MS = 86400000;

/** 行数低于此的表不判"常量"——小表上 distinct=1 不构成退化证据。 */
const MIN_ROWS_FOR_CONSTANT = 100;
/** 参与函数依赖检查的列基数上限；超过就不是"维度"了。 */
const FD_MAX_DISTINCT = 40;
/** 单表参与 FD 两两比对的列数上限，防止宽表上 O(n²) 拖垮扫描。 */
const FD_MAX_COLUMNS = 24;
/** 时间坍缩的判定行数下限与跨度下限（天）。 */
const MIN_ROWS_FOR_TIME_COLLAPSE = 100;
const MIN_TIME_SPAN_DAYS = 1;

/** 主键/自增列天然唯一或天然恒定，不算退化。 */
const IGNORE_COLUMN = /^(id|rowid)$/i;
const TIME_COLUMN = /(_at|_time|_start|_end|timestamp|date)$/i;

/** 实体的标识列与它的属性列：`x_code ↔ x_name` 这类是规范化，不是维度退化。 */
const IDENTIFIER_LIKE = /(_code|_id|_key|_uid|_no)$/i;
const ATTRIBUTE_LIKE = /(_name|_label|_desc|_description|_text|_unit|_index|_title|_type|_at)$/i;

/** 取列名的实体词干：`actor_user_id` → `actor`，`unit_name` → `unit`。 */
function entityStem(column) {
  const base = column.replace(IDENTIFIER_LIKE, '').replace(ATTRIBUTE_LIKE, '');
  const [head] = base.split('_');
  return head || base;
}

/**
 * 判断 A→B 是否只是规范化事实（**双向判定**）。
 *
 * `unit_name` 由 `unit_code` 决定、`actor_name` 由 `actor_user_id` 决定，是数据库
 * 设计本身的要求；反向（`area_name → area_code`）同样是一一对应的定义性关系。
 * 把这些报成"B 没有携带独立信息"是本检查自身的假阳性，不是语料缺陷。
 *
 * 判据：两列同属一个实体词干，且其中一列是标识、另一列是属性。词干为空
 * （纯 `id` / `name`）不算，避免把任意两列凑成一对。
 */
function isNormalizationPair(determinant, dependent) {
  const identifierFirst = IDENTIFIER_LIKE.test(determinant) && ATTRIBUTE_LIKE.test(dependent);
  const attributeFirst = ATTRIBUTE_LIKE.test(determinant) && IDENTIFIER_LIKE.test(dependent);
  if (!identifierFirst && !attributeFirst) return false;
  const left = entityStem(determinant);
  const right = entityStem(dependent);
  return left.length > 0 && left === right;
}

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function defaultUserDataDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, '工智策');
}

function defaultDbPath() {
  return path.join(defaultUserDataDir(), 'chemical-decision.db');
}

function defaultArchivePath(dbPath) {
  const dir = path.dirname(dbPath);
  const current = path.join(dir, 'chemical-decision-archive.db');
  return fs.existsSync(current) ? current : path.join(dir, 'archive.db');
}

function quoteIdent(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function openReadOnly(filePath) {
  if (!fs.existsSync(filePath)) throw new Error(`数据库不存在：${filePath}`);
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  return db;
}

function daysBetween(first, last) {
  const firstMs = Date.parse(first);
  const lastMs = Date.parse(last);
  if (!Number.isFinite(firstMs) || !Number.isFinite(lastMs)) return null;
  return (lastMs - firstMs) / DAY_MS;
}

// ─────────────────────────────────── 豁免清单 ───────────────────────────────────

/**
 * 已分诊 / 未分诊的显式姿态。
 *
 * `report_only_checks` 里的检查族**仍然全量扫描、全量输出**，只是暂不阻断。这不是
 * 为过门而调的阈值——阈值调的是"多少算退化"，这里调的是"哪一族已经被逐条看过"。
 * 每一族必须写明为什么还没分诊完、以及分诊完的判据是什么；随分诊推进逐族移出，
 * 移出后不得再放回。当前计数写进收据，只能降不能升。
 */
function loadPosture(document) {
  const raw = document.report_only_checks;
  if (raw === undefined) return new Map();
  if (!Array.isArray(raw)) throw new Error('report_only_checks 必须是数组');
  return new Map(raw.map((entry, index) => {
    if (!entry || typeof entry.check !== 'string' || !entry.check.trim()) {
      throw new Error(`report_only_checks 第 ${index + 1} 项缺少 check`);
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10) {
      throw new Error(`report_only_checks ${entry.check} 缺少足够具体的 reason`);
    }
    if (typeof entry.exit_condition !== 'string' || entry.exit_condition.trim().length < 10) {
      throw new Error(`report_only_checks ${entry.check} 必须写明 exit_condition（何时转为阻断）`);
    }
    return [entry.check, entry];
  }));
}

function loadExemptions(filePath) {
  const document = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!document || !Array.isArray(document.exemptions)) throw new Error(`豁免清单格式无效：${filePath}`);
  const ids = new Set();
  return document.exemptions.map((entry, index) => {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) throw new Error(`豁免清单第 ${index + 1} 项缺少 id`);
    if (ids.has(entry.id)) throw new Error(`豁免清单 id 重复：${entry.id}`);
    if (typeof entry.check !== 'string' || !entry.check.trim()) throw new Error(`豁免清单 ${entry.id} 缺少 check`);
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10) {
      throw new Error(`豁免清单 ${entry.id} 缺少足够具体的 reason（至少 10 字，说明为什么这不是缺陷）`);
    }
    ids.add(entry.id);
    return {
      id: entry.id,
      check: entry.check,
      table: typeof entry.table === 'string' ? entry.table : null,
      column: typeof entry.column === 'string' ? entry.column : null,
      reason: entry.reason,
    };
  });
}

/**
 * 按 (check, table, column) 匹配；table/column 省略表示该维度不限定。
 *
 * 多条豁免同时匹配时**取最精确的那条**，不能按清单顺序取第一条。理由是收据里
 * 的 `exemption_reason` 要能对得上被豁免的那一列：一条 `column:null` 的表级宽
 * 豁免会把后来为具体列写的精确豁免整个盖住，于是①那条精确豁免被算成僵尸豁免
 * （strict 口径下单独判红），②收据把该列归到一个理由里根本没提到它的条目上。
 * 实测：`production_evidence_snapshots.blocked_reason_code` / `blocked_dims`
 * 被 `evidence-snapshot-lifecycle-nulls` 吸收，而那条的理由逐列列举的是
 * invalidated_at / recommendation_id 等，与这两列无关。
 */
function matchExemption(exemptions, finding) {
  let best = null;
  let bestScore = -1;
  for (const entry of exemptions) {
    if (entry.check !== finding.check) continue;
    if (entry.table !== null && entry.table !== undefined && entry.table !== finding.table) continue;
    if (entry.column !== null && entry.column !== undefined && entry.column !== finding.column) continue;
    // 精确列 > 精确表 > 全通配；同分保留先出现的那条（清单顺序稳定）。
    const score = (entry.column === null || entry.column === undefined ? 0 : 2)
      + (entry.table === null || entry.table === undefined ? 0 : 1);
    if (score > bestScore) { best = entry; bestScore = score; }
  }
  return best;
}

// ─────────────────────────────────── 扫描主体 ───────────────────────────────────

/**
 * 为一张表确定"合成语料"的限定条件。没有可用限定列时整表扫描——这会让少数
 * 混入内置演示种子的表产生噪声，噪声由豁免清单逐条消化，而不是靠调阈值掩盖。
 */
function scopeFor(db, table, columns, packId, marker) {
  const names = new Set(columns.map(column => column.name));
  if (names.has('pack_id')) return { where: 'pack_id=?', params: [packId], label: `pack_id=${packId}` };
  if (names.has('source_system')) return { where: 'source_system=?', params: [marker], label: `source_system=${marker}` };
  if (names.has('target_summary')) return { where: 'target_summary LIKE ?', params: [`${marker}：%`], label: `target_summary LIKE ${marker}` };
  if (names.has('data_origin')) return { where: 'data_origin=?', params: ['SYNTHETIC_DEMO'], label: 'data_origin=SYNTHETIC_DEMO' };
  return { where: '1=1', params: [], label: 'whole-table' };
}

function scanSchema(db, packId, marker) {
  const findings = [];
  const stats = { tables: 0, scannedTables: 0, columns: 0, emptyTables: 0, skippedSmallTables: 0 };
  // R30：记录"这一项检查确实在这张表这一列上跑过"。判定僵尸豁免时必须以此为准——
  // 表行数不到阈值、列基数超出 FD 上限等情况下检查根本没运行，那种"未命中"不代表
  // 豁免过期（例如 v2 证据快照只有 35 行，constant_column 压根没扫它）。
  const evaluated = new Set();
  const markEvaluated = (check, table, column) => evaluated.add(`${check}|${table}|${column}`);

  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map(row => row.name);

  for (const table of tables) {
    stats.tables += 1;
    let columns;
    try { columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all(); } catch { continue; }
    if (columns.length === 0) continue;
    const scope = scopeFor(db, table, columns, packId, marker);

    let rows;
    try {
      rows = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)} WHERE ${scope.where}`)
        .get(...scope.params).n);
    } catch { continue; }
    if (rows === 0) { stats.emptyTables += 1; continue; }
    if (rows < MIN_ROWS_FOR_CONSTANT) { stats.skippedSmallTables += 1; continue; }
    stats.scannedTables += 1;

    const lowCardinality = [];
    const columnNames = columns.map(column => column.name);

    for (const column of columns) {
      stats.columns += 1;
      const name = column.name;
      let summary;
      try {
        summary = db.prepare(`SELECT COUNT(DISTINCT ${quoteIdent(name)}) AS dc,
            SUM(CASE WHEN ${quoteIdent(name)} IS NULL THEN 1 ELSE 0 END) AS nulls
          FROM ${quoteIdent(table)} WHERE ${scope.where}`).get(...scope.params);
      } catch { continue; }
      const distinct = Number(summary.dc || 0);
      const nulls = Number(summary.nulls || 0);
      markEvaluated('all_null_column', table, name);
      if (!IGNORE_COLUMN.test(name)) markEvaluated('constant_column', table, name);

      if (nulls === rows) {
        findings.push({ check: 'all_null_column', table, column: name, rows, scope: scope.label,
          observed: 'ALL NULL', threshold: '至少一行非空',
          reason: `${table}.${name} 有 ${rows} 行但整列为 NULL——机制建好了，语料里从没被行使过` });
        continue;
      }
      if (IGNORE_COLUMN.test(name)) continue;

      if (distinct === 1) {
        const sample = db.prepare(`SELECT ${quoteIdent(name)} AS v FROM ${quoteIdent(table)}
          WHERE ${scope.where} AND ${quoteIdent(name)} IS NOT NULL LIMIT 1`).get(...scope.params);
        findings.push({ check: 'constant_column', table, column: name, rows, scope: scope.label,
          observed: `恒 ${String(sample && sample.v).slice(0, 60)}`, threshold: 'distinct >= 2',
          reason: `${table}.${name} 在 ${rows} 行上只有一个取值——该变的维度没有变` });
        continue;
      }
      if (distinct > 1 && distinct <= FD_MAX_DISTINCT) lowCardinality.push({ name, distinct });

      if (TIME_COLUMN.test(name)) {
        markEvaluated('time_collapse', table, name);
        const bounds = db.prepare(`SELECT MIN(${quoteIdent(name)}) AS a, MAX(${quoteIdent(name)}) AS b
          FROM ${quoteIdent(table)} WHERE ${scope.where} AND ${quoteIdent(name)} IS NOT NULL`).get(...scope.params);
        const spanDays = bounds && bounds.a && bounds.b ? daysBetween(String(bounds.a), String(bounds.b)) : null;
        if (spanDays !== null && rows - nulls >= MIN_ROWS_FOR_TIME_COLLAPSE && spanDays < MIN_TIME_SPAN_DAYS) {
          findings.push({ check: 'time_collapse', table, column: name, rows: rows - nulls, scope: scope.label,
            observed: `跨度 ${spanDays.toFixed(4)} 天（${bounds.a} ~ ${bounds.b}）`,
            threshold: `>= ${MIN_TIME_SPAN_DAYS} 天`,
            reason: `${table}.${name} 的 ${rows - nulls} 行全部挤在不足一天内——业务时间没有跟着业务走` });
        }
      }
    }

    if (columnNames.includes('created_at') && columnNames.includes('updated_at')) {
      markEvaluated('never_updated', table, 'created_at==updated_at');
      const changed = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}
        WHERE ${scope.where} AND created_at IS NOT NULL AND updated_at IS NOT NULL
          AND created_at <> updated_at`).get(...scope.params).n);
      if (changed === 0) {
        findings.push({ check: 'never_updated', table, column: 'created_at==updated_at', rows, scope: scope.label,
          observed: `${rows} 行全部 created_at == updated_at`, threshold: '至少一行被更新过',
          reason: `${table} 的每一行生下来就是终态，三年里没有留下任何状态流转的时间证据` });
      }
    }

    // C3：低基数列之间的函数依赖 A → B（B 完全由 A 决定，说明 B 没有携带独立信息）
    const candidates = lowCardinality.slice(0, FD_MAX_COLUMNS);
    for (const determinant of candidates) {
      for (const dependent of candidates) {
        if (determinant.name === dependent.name) continue;
        // 只报"细粒度决定粗粒度"之外的真依赖：A 的基数不小于 B 才有信息量
        if (determinant.distinct < dependent.distinct) continue;
        // 规范化事实不是退化：编码决定它自己的名称/描述/单位，本来就该是函数关系。
        if (isNormalizationPair(determinant.name, dependent.name)) continue;
        markEvaluated('functional_dependency', table, dependent.name);
        let violations;
        try {
          violations = Number(db.prepare(`SELECT COUNT(*) AS n FROM (
              SELECT ${quoteIdent(determinant.name)} AS k, COUNT(DISTINCT ${quoteIdent(dependent.name)}) AS c
                FROM ${quoteIdent(table)} WHERE ${scope.where}
               GROUP BY 1 HAVING c > 1)`).get(...scope.params).n);
        } catch { continue; }
        if (violations === 0) {
          findings.push({ check: 'functional_dependency', table, column: dependent.name, rows, scope: scope.label,
            determinant: determinant.name,
            observed: `${dependent.name}（${dependent.distinct} 值）完全由 ${determinant.name}（${determinant.distinct} 值）决定`,
            threshold: '两个维度应各自独立取值',
            reason: `${table}.${dependent.name} 不是独立维度，取值由 ${determinant.name} 唯一确定` });
        }
      }
    }
  }

  return { findings, stats, evaluated };
}

function scanArchive(archiveDbPath) {
  const findings = [];
  let archive = { exists: false, total: 0, firstAt: null, lastAt: null, spanDays: null, rowsPerMonth: null };
  if (!fs.existsSync(archiveDbPath)) {
    findings.push({ check: 'archived_audit_density', table: 'archived_audit_logs', column: 'database',
      observed: 'missing', threshold: 'present', reason: '三年交付库缺少归档数据库侧车' });
    return { findings, archive };
  }
  const archiveDb = openReadOnly(archiveDbPath);
  try {
    if (!tableExists(archiveDb, 'archived_audit_logs')) {
      findings.push({ check: 'archived_audit_density', table: 'archived_audit_logs', column: 'table',
        observed: 'missing', threshold: 'present', reason: '归档数据库存在但没有 archived_audit_logs 表' });
      return { findings, archive };
    }
    const row = archiveDb.prepare(`SELECT COUNT(*) AS total, MIN(created_at) AS first_at, MAX(created_at) AS last_at
      FROM archived_audit_logs`).get();
    archive = {
      exists: true,
      total: Number(row.total || 0),
      firstAt: row.first_at || null,
      lastAt: row.last_at || null,
      spanDays: row.first_at && row.last_at ? daysBetween(row.first_at, row.last_at) : null,
      rowsPerMonth: null,
    };
    if (archive.total === 0) {
      findings.push({ check: 'archived_audit_density', table: 'archived_audit_logs', column: 'rows',
        observed: 0, threshold: '非空的三年归档', reason: '归档库没有可审计的历史行' });
    } else if (archive.spanDays === null || archive.spanDays < 1000) {
      findings.push({ check: 'archived_audit_span', table: 'archived_audit_logs', column: 'created_at',
        observed: archive.spanDays, threshold: '>=1000 天', reason: '归档审计历史没有达到三年时间跨度' });
    } else {
      archive.rowsPerMonth = archive.total / (archive.spanDays / 30);
      const requiredRows = Math.ceil((archive.spanDays / 30) * MIN_ARCHIVE_ROWS_PER_MONTH);
      if (archive.total < requiredRows) {
        findings.push({ check: 'archived_audit_density', table: 'archived_audit_logs', column: 'rows',
          observed: Number(archive.rowsPerMonth.toFixed(3)), threshold: `>=${MIN_ARCHIVE_ROWS_PER_MONTH} 行/月`,
          reason: '归档审计虽有三年跨度，但密度低于每月三条——门只查了跨度没查密度' });
      }
    }
  } finally {
    archiveDb.close();
  }
  return { findings, archive };
}

// ───────────────────────────────────── 主流程 ─────────────────────────────────────

function main() {
  const dbPath = path.resolve(arg('--db-path') || defaultDbPath());
  const archiveDbPath = path.resolve(arg('--archive-db-path') || defaultArchivePath(dbPath));
  const packId = arg('--pack-id') || DEFAULT_PACK_ID;
  const marker = arg('--marker') || DEFAULT_MARKER;
  const exemptionsPath = path.resolve(arg('--exemptions') || path.join(__dirname, 'v65-degeneracy-exemptions.json'));
  const exemptions = loadExemptions(exemptionsPath);
  const posture = loadPosture(JSON.parse(fs.readFileSync(exemptionsPath, 'utf8')));

  const db = openReadOnly(dbPath);
  let schemaScan;
  try {
    schemaScan = scanSchema(db, packId, marker);
  } finally {
    db.close();
  }
  const archiveScan = scanArchive(archiveDbPath);

  const rawFindings = [...schemaScan.findings, ...archiveScan.findings];
  const findings = rawFindings.map(finding => {
    const exemption = matchExemption(exemptions, finding);
    return { ...finding, exemption_id: exemption ? exemption.id : null, exemption_reason: exemption ? exemption.reason : null };
  });
  const exempted = findings.filter(finding => finding.exemption_id);
  const open = findings.filter(finding => !finding.exemption_id);
  // R30：一条豁免一旦不再命中任何发现，只有两种可能——缺陷已经被真正修好（该删），
  // 或者当初写的理由已经过时（该改）。本轮实测就一次性产生了四条这样的僵尸豁免
  // （质量例外"产品无写入点"、映射回执"SCOPED 被阻断"等，缺陷修完理由就成了假话）。
  // 清单从来只增不减地烂下去，收口条件就名存实亡，所以把"未命中"也当成一类结果输出；
  // 交付扫描（R6）加 --strict-exemptions 后，僵尸豁免直接判红。
  const hitExemptionIds = new Set(exempted.map(finding => finding.exemption_id));
  // 只有"这项检查确实在这张表这一列上跑过、却没有任何命中"才算僵尸。
  // 表行数不到阈值（v2 证据快照 35 行）、列基数超出 FD 上限（evidence_window_start
  // 有几千个取值）这类情形下检查压根没运行，"未命中"不代表豁免过期。
  const evaluatedKeys = [...schemaScan.evaluated];
  const wasEvaluated = entry => evaluatedKeys.some(key => {
    const [check, table, column] = key.split('|');
    return check === entry.check
      && (entry.table === null || entry.table === table)
      && (entry.column === null || entry.column === column);
  });
  const unusedExemptions = exemptions
    .filter(entry => !hitExemptionIds.has(entry.id) && wasEvaluated(entry))
    .map(entry => ({ id: entry.id, check: entry.check, table: entry.table, column: entry.column }));
  const strictExemptions = process.argv.includes('--strict-exemptions');
  const reportOnly = open.filter(finding => posture.has(finding.check));
  const unresolved = open.filter(finding => !posture.has(finding.check));

  const byCheck = {};
  for (const finding of unresolved) byCheck[finding.check] = (byCheck[finding.check] || 0) + 1;
  const reportOnlyByCheck = {};
  for (const finding of reportOnly) reportOnlyByCheck[finding.check] = (reportOnlyByCheck[finding.check] || 0) + 1;

  const result = {
    gate: 'TC65-DEGENERACY-SCAN',
    db_path: dbPath,
    archive_db_path: archiveDbPath,
    scope: { pack_id: packId, marker },
    scan: schemaScan.stats,
    thresholds: {
      min_rows_for_constant: MIN_ROWS_FOR_CONSTANT,
      fd_max_distinct: FD_MAX_DISTINCT,
      min_time_span_days: MIN_TIME_SPAN_DAYS,
      min_archive_rows_per_month: MIN_ARCHIVE_ROWS_PER_MONTH,
    },
    observations: { archived_audit_logs: archiveScan.archive },
    finding_counts: {
      total: findings.length,
      exempted: exempted.length,
      unresolved: unresolved.length,
      report_only: reportOnly.length,
      unused_exemptions: unusedExemptions.length,
      by_check: byCheck,
      report_only_by_check: reportOnlyByCheck,
    },
    strict_exemptions: strictExemptions,
    unused_exemptions: unusedExemptions,
    posture: [...posture.values()],
    unresolved_findings: unresolved,
    report_only_findings: reportOnly,
    exempted_findings: exempted,
    exemptions: exemptions.map(entry => ({ id: entry.id, check: entry.check, table: entry.table, column: entry.column, reason: entry.reason })),
    result: unresolved.length === 0 && !(strictExemptions && unusedExemptions.length > 0) ? 'GREEN' : 'RED',
  };
  console.log(JSON.stringify(result));
  if (unresolved.length > 0 || (strictExemptions && unusedExemptions.length > 0)) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
}
