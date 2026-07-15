#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * V5.7 T5 文档真实性门（报告即阻断）。
 *
 * 只验证仓库可证明的事实：任务完成记录、源码对象、测试/脚本、IPC 和迁移。
 * 现场、工厂与签审不是源码事实；任何正向宣称必须在同一行明确写
 * “源码中未发现明确证据”，否则本门拒绝通过。
 *
 * 用法：node scripts/docs-truth-check.js [--self-test]
 * 文档可用机器可读断言：<!-- docs-truth:table=name -->，另支持 source/test/method/ipc/migration。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DOC_ROOT = path.join(ROOT, 'docs', 'V5.7');
const LIST_PATH = path.join(DOC_ROOT, 'list.md');
const PLAN_PATH = path.join(DOC_ROOT, 'PLAN-整改实施方案.md');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'release', '.venv', '__pycache__']);

function read(file) { return fs.readFileSync(file, 'utf8'); }
function exists(relativePath) { return fs.existsSync(path.join(ROOT, relativePath)); }
function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function walk(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function sourceCorpus() {
  const files = [
    ...walk(path.join(ROOT, 'src'), file => /\.(?:ts|js)$/.test(file)),
    ...walk(path.join(ROOT, 'ml'), file => /\.py$/.test(file)),
  ];
  return files.map(file => ({ file, text: read(file) }));
}

function v57Documents() {
  return walk(DOC_ROOT, file => file.endsWith('.md')).map(file => ({
    file: path.relative(ROOT, file).replace(/\\/g, '/'),
    text: read(file),
  }));
}

function taskStatuses(listText) {
  const statuses = new Map();
  for (const line of listText.split(/\r?\n/)) {
    const match = line.match(/^\|\s*([A-Z]\d+)\s*\|\s*([^|]+)\|/);
    // 同一任务会在“源码核实结论”中再次出现；状态源只认任务总表中首个条目。
    if (match && !statuses.has(match[1])) statuses.set(match[1], match[2].trim());
  }
  return statuses;
}

function completionRecord(text, id) {
  return text.split(/\r?\n/).find(line => new RegExp(`^\\- .*·[^·\\n]*\\b${escapeRegExp(id)}\\b[^·\\n]*·`).test(line));
}

function schemaTables(source) {
  const tables = new Set();
  const expression = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z][a-z0-9_]*)/gi;
  for (const item of source) {
    let match;
    while ((match = expression.exec(item.text))) tables.add(match[1]);
  }
  return tables;
}

function handlerChannels(source) {
  const channels = new Set();
  const expression = /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g;
  for (const item of source) {
    let match;
    while ((match = expression.exec(item.text))) channels.add(match[1]);
  }
  return channels;
}

function migrationVersions(source) {
  const versions = new Set();
  const migration = source.find(item => item.file.endsWith(`${path.sep}db-migrations.ts`));
  if (!migration) return versions;
  const expression = /\bversion\s*:\s*(\d+)\b/g;
  let match;
  while ((match = expression.exec(migration.text))) versions.add(match[1]);
  return versions;
}

function declarations(docs) {
  const result = [];
  const expression = /<!--\s*docs-truth:(table|source|test|method|ipc|migration)=([^>\s]+)\s*-->/g;
  for (const doc of docs) {
    let match;
    while ((match = expression.exec(doc.text))) result.push({ kind: match[1], value: match[2], file: doc.file });
  }
  return result;
}

function validateDeclarations(items, source) {
  const errors = [];
  const tables = schemaTables(source);
  const channels = handlerChannels(source);
  const migrations = migrationVersions(source);
  for (const item of items) {
    const prefix = `${item.file}: docs-truth:${item.kind}=${item.value}`;
    if ((item.kind === 'source' || item.kind === 'test') && !exists(item.value)) errors.push(`${prefix} 指向的文件不存在`);
    if (item.kind === 'table' && !tables.has(item.value)) errors.push(`${prefix} 未在源码 CREATE TABLE 中找到`);
    if (item.kind === 'ipc' && !channels.has(item.value)) errors.push(`${prefix} 未在 ipcMain.handle 注册中找到`);
    if (item.kind === 'migration' && !migrations.has(item.value)) errors.push(`${prefix} 未在 VERSIONED_MIGRATIONS 中找到`);
    if (item.kind === 'method' && !source.some(entry => new RegExp(`\\b${escapeRegExp(item.value)}\\s*\\(`).test(entry.text))) {
      errors.push(`${prefix} 未在源码方法调用/声明中找到`);
    }
  }
  return errors;
}

function validateCompletionClaims(listText, planText) {
  const errors = [];
  const statuses = taskStatuses(listText);
  for (const [id, status] of statuses) {
    if (!status.includes('✅')) continue;
    const listRecord = completionRecord(listText, id);
    const planRecord = completionRecord(planText, id);
    if (!listRecord) errors.push(`list.md 将 ${id} 标为 ✅，但“立项完成记录”没有对应记录`);
    if (!planRecord) errors.push(`list.md 将 ${id} 标为 ✅，但 PLAN 完成记录没有对应记录`);
    const evidence = `${listRecord || ''}\n${planRecord || ''}`;
    if (!/(测试|验证|回归|verify|test:|tsc)/i.test(evidence)) errors.push(`${id} 的完成记录没有可执行测试/验证证据`);
  }
  return { errors, statuses };
}

function validateStrongClaims(docs, statuses) {
  const errors = [];
  const lines = docs.flatMap(doc => doc.text.split(/\r?\n/).map((line, index) => ({ file: doc.file, line: index + 1, text: line })));
  const issue = (line, message) => errors.push(`${line.file}:${line.line} ${message}`);

  const list = docs.find(doc => doc.file.endsWith('/list.md'));
  if (!list || !list.text.includes('尚不满足生产级发布条件')) errors.push('list.md 必须明确当前尚不满足生产级发布条件');
  // Q2 的现场/发布事实不可能由源码自动证明。仅当任务行明确记录为
  // “用户已核实”，且两份完成记录同时保留“源码中未发现明确证据”边界时，
  // 才允许把 Q2 归档为用户确认；这不是脚本替用户作出发布决定。
  if (statuses.get('Q2') && statuses.get('Q2').includes('✅')) {
    const q2Line = list.text.split(/\r?\n/).find(line => /^\|\s*Q2\s*\|/.test(line)) || '';
    const q2Evidence = `${completionRecord(list.text, 'Q2') || ''}\n${completionRecord(read(PLAN_PATH), 'Q2') || ''}`;
    if (!q2Line.includes('用户已核实') || !q2Evidence.includes('源码中未发现明确证据')) {
      errors.push('Q2 标为 ✅ 时必须明确为用户已核实，并在 list/PLAN 完成记录保留“源码中未发现明确证据”边界');
    }
  }
  if (statuses.get('M3') && !statuses.get('M3').includes('✅') && list && !list.text.includes('M3 未完成前不得提供生产模型激活入口')) {
    errors.push('M3 未完成时，list.md 必须保留禁止生产模型激活的边界声明');
  }

  for (const line of lines) {
    // 任务表、验收规则和检查器说明是在定义“何时可以宣称”，并非当前正向事实。
    if (/^\|\s*[A-Z]\d+\s*\|/.test(line.text) || /(必须绑定|不得|只有|检查器会拒绝|未完成时|不作为|不能|应当|须)/.test(line.text)) continue;
    if (/(生产级|正式产品版本|正式发布)/.test(line.text) && /(已达到|已具备|已完成|已通过|发布完成)/.test(line.text) && !line.text.includes('源码中未发现明确证据')) {
      issue(line, '生产级/发布正向结论缺少“源码中未发现明确证据”或外部签审证据说明');
    }
    if ((/全链/.test(line.text) && /(已完成|已通过|通过)/.test(line.text)) || (/已完成/.test(line.text) && /闭环/.test(line.text))) {
      if (!statuses.get('Q1')?.includes('✅')) issue(line, '全链/闭环正向结论出现时 Q1 必须已完成并提供独立 E2E 证据');
    }
    if (/模型版本/.test(line.text) && /(已完成|已发布|已激活|已上线)/.test(line.text) && !line.text.includes('伪模型版本')) {
      if (!statuses.get('M3')?.includes('✅')) issue(line, '模型版本正向结论出现时 M3 必须已完成并绑定真实制品证据');
    }
    if (/(现场|工厂)/.test(line.text) && /(已完成|已通过|已验证|已回放|已签审)/.test(line.text) && !line.text.includes('源码中未发现明确证据')) {
      issue(line, '现场/工厂正向结论不能伪装成源码事实；必须写“源码中未发现明确证据”并指向外部证据');
    }
  }
  return errors;
}

function runSelfTest() {
  const source = [{ file: 'fixture.ts', text: "CREATE TABLE present_table (id INTEGER); ipcMain.handle('present:channel', () => {}); function presentMethod() {} const m = { version: 32 };" }];
  const failures = validateDeclarations([
    { kind: 'table', value: 'missing_table', file: 'fixture.md' },
    { kind: 'ipc', value: 'missing:channel', file: 'fixture.md' },
    { kind: 'method', value: 'missingMethod', file: 'fixture.md' },
    { kind: 'migration', value: '33', file: 'fixture.md' },
  ], source);
  if (failures.length !== 4) throw new Error(`自检失败：预期 4 个不存在对象错误，实际 ${failures.length}`);
  console.log('[docs-truth-check] 自检通过：不存在的表、IPC、方法与迁移均会失败。');
}

function main() {
  if (process.argv.includes('--self-test')) return runSelfTest();
  const listText = read(LIST_PATH);
  const planText = read(PLAN_PATH);
  const docs = v57Documents();
  const source = sourceCorpus();
  const completion = validateCompletionClaims(listText, planText);
  const errors = [
    ...completion.errors,
    ...validateDeclarations(declarations(docs), source),
    ...validateStrongClaims(docs, completion.statuses),
  ];
  if (errors.length) {
    console.error('[docs-truth-check] 文档真实性门失败：');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[docs-truth-check] 通过：${completion.statuses.size} 项任务状态、${declarations(docs).length} 条源码断言、${docs.length} 份 V5.7 Markdown 已核验。`);
}

main();
