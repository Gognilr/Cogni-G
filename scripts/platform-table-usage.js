#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.3 X4 平台表消费审计（报告模式，不接入阻断门）。
 *
 * 扫描 src/** 内平台级知识表和已建预留表的 SQL 引用，区分读取、写入、种子与建表；
 * 输出 docs/V5.3/metrics/platform-table-usage-YYYY-MM-DD.{md,json}。
 *
 * 用法：
 *   node scripts/platform-table-usage.js
 *   node scripts/platform-table-usage.js --stdout
 *   node scripts/platform-table-usage.js --date=YYYY-MM-DD
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const stdoutOnly = argv.includes('--stdout');
const dateArg = argv.find(arg => arg.startsWith('--date='));
const date = dateArg ? dateArg.slice('--date='.length) : new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date 必须为 YYYY-MM-DD');
const outDir = path.join(ROOT, 'docs', 'V5.3', 'metrics');

const TABLES = [
  {
    name: 'unit_conversions',
    suggestion: '建议接入 V5.3 T3「设备越限筛查局部化 + 单位归一」；该项已立项，勿重复领。',
  },
  {
    name: 'field_type_dimensions',
    suggestion: '建议保持放大 π 相似校核对该表的覆盖，并把种子完整性作为后续回归核查项。',
  },
  {
    name: 'substance_safety_props',
    suggestion: '建议继续作为 HAZOP、规则拦截与本地上下文的统一物性安全来源，新增安全场景不得自建平行常量表。',
  },
  {
    name: 'substance_molar_mass',
    suggestion: '建议在出现摩尔↔质量跨单位计算的服务入口接入；当前未识别到业务读取，需先明确口径再立项。',
  },
  {
    name: 'cp_cluster_labels',
    suggestion: '当前 K-Means 训练、预测与状态展示使用 ML 服务内存/模型元数据，未写入此 SQLite 审计表；在落实“样本—簇离线回溯”前保持 dormant，禁止据此表宣称已有持久化标签追溯。',
  },
];

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      walk(file, out);
    } else if (/\.(?:ts|js)$/.test(name)) {
      out.push(file);
    }
  }
  return out;
}

function lineNumber(source, index) {
  return source.slice(0, index).split(/\r?\n/).length;
}

function layer(file) {
  const name = rel(file);
  if (name.startsWith('src/main/')) return 'main';
  if (name.startsWith('src/services/')) return 'services';
  if (name.startsWith('src/repositories/')) return 'repositories';
  if (name.startsWith('src/renderer/')) return 'renderer';
  return 'other';
}

function classifySqlBefore(source, index) {
  const before = source.slice(Math.max(0, index - 160), index);
  if (/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?$/i.test(before)) return 'schema';
  if (/\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s*$/i.test(before)) return 'write';
  if (/\b(?:FROM|JOIN)\s*$/i.test(before)) return 'read';
  return null;
}

function scanFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  const points = [];
  for (const table of TABLES) {
    const re = new RegExp(`\\b${table.name}\\b`, 'gi');
    let match;
    while ((match = re.exec(source))) {
      const kind = classifySqlBefore(source, match.index);
      if (!kind) continue;
      points.push({
        table: table.name,
        kind,
        file: rel(file),
        line: lineNumber(source, match.index),
        layer: layer(file),
        seed: path.basename(file) === 'db-seeds-platform.ts',
      });
    }
  }
  return points;
}

function emptyLayers() {
  return { main: 0, services: 0, repositories: 0, renderer: 0, other: 0 };
}

function tableSnapshot(table, points) {
  const rows = points.filter(point => point.table === table.name);
  const reads = rows.filter(point => point.kind === 'read' && !point.seed);
  const writes = rows.filter(point => point.kind === 'write' && !point.seed);
  const seeds = rows.filter(point => point.seed && (point.kind === 'read' || point.kind === 'write'));
  const schema = rows.filter(point => point.kind === 'schema');
  const readsByLayer = emptyLayers();
  const writesByLayer = emptyLayers();
  for (const point of reads) readsByLayer[point.layer]++;
  for (const point of writes) writesByLayer[point.layer]++;
  const modules = reads.map(point => ({ file: point.file, line: point.line, layer: point.layer }));
  return {
    table: table.name,
    reads: { count: reads.length, byLayer: readsByLayer, points: reads },
    writes: { count: writes.length, byLayer: writesByLayer, points: writes },
    seeds: { count: seeds.length, points: seeds },
    schema: { count: schema.length, points: schema },
    consumerModules: modules,
    zeroConsumer: reads.length === 0,
    suggestion: table.suggestion,
  };
}

function table(rows, columns) {
  return [
    `| ${columns.map(column => column.title).join(' | ')} |`,
    `| ${columns.map(column => column.right ? '---:' : '---').join(' | ')} |`,
    ...rows.map(row => `| ${columns.map(column => String(column.value(row) ?? '').replace(/\|/g, '\\|')).join(' | ')} |`),
  ];
}

function pointList(points) {
  return points.length ? points.map(point => `- \`${point.file}:${point.line}\`（${point.layer}）`) : ['- 无'];
}

function renderMarkdown(snapshot) {
  const lines = [];
  lines.push(`# 平台表消费审计 · ${snapshot.date}`);
  lines.push('');
  lines.push('> 由 `node scripts/platform-table-usage.js` 生成。静态扫描仅识别 `FROM/JOIN` 读取和 `INSERT/UPDATE/DELETE` 写入 SQL 上下文；用于发现“表建了没人接”的漂移，不替代业务语义评审，也不阻断构建。');
  lines.push('');
  lines.push('## 总览');
  lines.push('');
  lines.push(...table(snapshot.tables, [
    { title: '平台表', value: row => row.table },
    { title: '读取', right: true, value: row => row.reads.count },
    { title: '写入（非种子）', right: true, value: row => row.writes.count },
    { title: '种子点', right: true, value: row => row.seeds.count },
    { title: '建表点', right: true, value: row => row.schema.count },
    { title: '消费状态', value: row => row.zeroConsumer ? '🔴 零消费' : '已消费' },
  ]));
  lines.push('');
  lines.push('## 分层读取计数');
  lines.push('');
  lines.push(...table(snapshot.tables, [
    { title: '平台表', value: row => row.table },
    { title: 'main', right: true, value: row => row.reads.byLayer.main },
    { title: 'services', right: true, value: row => row.reads.byLayer.services },
    { title: 'repositories', right: true, value: row => row.reads.byLayer.repositories },
    { title: 'renderer', right: true, value: row => row.reads.byLayer.renderer },
  ]));
  lines.push('');
  lines.push('## 表级明细');
  for (const item of snapshot.tables) {
    lines.push('');
    lines.push(`### ${item.table}`);
    lines.push('');
    if (item.zeroConsumer) {
      const retainedAs = item.seeds.count > 0 ? '除种子/建表外' : '除建表外';
      lines.push(`> 🔴 **零消费表**：${retainedAs}未识别到读取调用点，应在新增业务接入前明确责任人和验证路径。`);
    }
    else lines.push(`> 已识别 ${item.reads.count} 个读取调用点、${item.writes.count} 个非种子写入点；下列为读取消费者。`);
    lines.push('');
    lines.push('读取调用点（file:line）：');
    lines.push(...pointList(item.consumerModules));
    lines.push('');
    lines.push('非种子写入点（file:line）：');
    lines.push(...pointList(item.writes.points));
    lines.push('');
    lines.push('种子点（db-seeds-platform.ts）：');
    lines.push(...pointList(item.seeds.points));
  }
  lines.push('');
  lines.push('## 结论与建议接入点');
  lines.push('');
  for (const item of snapshot.tables) {
    const face = item.zeroConsumer
      ? '当前消费面：🔴 未识别到业务读取（仅种子/建表）。'
      : `当前消费面：${item.reads.count} 个读取点，主要位于 ${Object.entries(item.reads.byLayer).filter(([, count]) => count > 0).map(([name, count]) => `${name} ${count}`).join('、')}。`;
    lines.push(`- \`${item.table}\`：${face}${item.suggestion}`);
  }
  lines.push('');
  return lines.join('\n');
}

function main() {
  const sourceFiles = walk(path.join(ROOT, 'src'), []);
  const points = sourceFiles.flatMap(scanFile);
  const snapshot = {
    date,
    generatedBy: 'scripts/platform-table-usage.js',
    scope: 'src/**/*.ts, src/**/*.js',
    heuristic: 'Read = FROM/JOIN table; write = INSERT/UPDATE/DELETE table; seed = src/main/db-seeds-platform.ts; schema = CREATE TABLE table.',
    tables: TABLES.map(tableDef => tableSnapshot(tableDef, points)),
  };
  const markdown = renderMarkdown(snapshot);
  if (stdoutOnly) {
    process.stdout.write(markdown);
    return;
  }
  fs.mkdirSync(outDir, { recursive: true });
  const base = `platform-table-usage-${date}`;
  const markdownPath = path.join(outDir, `${base}.md`);
  const jsonPath = path.join(outDir, `${base}.json`);
  fs.writeFileSync(markdownPath, markdown, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(`[platform-table-usage] 已写入 ${rel(markdownPath)} 与 ${rel(jsonPath)}`);
  console.log(`[platform-table-usage] 零消费表：${snapshot.tables.filter(item => item.zeroConsumer).map(item => item.table).join(', ') || '无'}`);
}

main();
