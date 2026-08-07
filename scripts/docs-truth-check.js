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
 *
 * 2026-07-19 增补：架构书逐列核验（validateArchitectureColumns）。
 * 起因——docs/V4.0/系统架构书-源码核验版.md 被 CLAUDE.md 定为"schema/契约权威事实底座"，
 * 却从未被本门覆盖；抽查发现 11 条列断言失败，其中 `causal_edges.cpt_params_json`
 * 全仓零命中（凭空虚构）、`historian_samples` 三列全错（长表被写成 JSON 宽表）。
 * 这与该书 §10 自己记录的 BUG-1 完全同型：照错文档写 SQL → prepare 抛 no such column
 * → 被上游防御式 try/catch 吞掉 → 功能静默失效。故此门必须常驻。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DOC_ROOT = path.join(ROOT, 'docs', 'V5.7');
const LIST_PATH = path.join(DOC_ROOT, 'list.md');
const PLAN_PATH = path.join(DOC_ROOT, 'PLAN-整改实施方案.md');
const CURRENT_BASELINE_PATH = path.join(ROOT, 'docs', 'CURRENT_BASELINE.md');
const SHARED_CONTRACT_PATH = path.join(ROOT, 'docs', 'AI_ENGINEERING_CONTRACT.md');
const REPO_GUIDE_PATH = path.join(ROOT, 'docs', 'reference', 'AGENT_REPO_GUIDE.md');
const V63_LIST_PATH = path.join(ROOT, 'docs', 'V6.3', 'list.md');
const V62_LIST_PATH = path.join(ROOT, 'docs', 'V6.2', 'list.md');
const V62_PLAN_PATH = path.join(ROOT, 'docs', 'V6.2', 'PLAN-图谱中心工业决策图与可信优化.md');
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

/**
 * 从 DDL 源码解析 表 → 列集合。
 * 事实源刻意选**源码**而非本地 userData 库：门禁不能依赖某台开发机的库状态
 * （活动库 user_version 常落后于 VERSIONED_MIGRATIONS 最大版本）。
 * 覆盖 CREATE TABLE 体（括号配平扫描 + 顶层逗号切分）与 ALTER TABLE … ADD COLUMN。
 */
const DDL_FILES = ['db-schema.ts', 'db-migrations.ts', 'database.ts'];
// 迁移已按版本拆到 src/main/migrations/vNNN.ts。这里必须按**目录**收，不能再按单文件名收——
// 漏掉这个目录会让表/列事实源大幅缩水，而缩水的表现是"文档里写的表不存在"这类反向报错，
// 排查方向完全指错。
const DDL_DIRS = [`${path.sep}src${path.sep}main${path.sep}migrations${path.sep}`];
const isDdlSource = file => DDL_FILES.some(name => file.endsWith(`${path.sep}${name}`))
  || DDL_DIRS.some(dir => file.includes(dir));
const DDL_CONSTRAINT_KEYWORDS = new Set(['primary', 'foreign', 'unique', 'check', 'constraint', 'key']);

function schemaColumns(source) {
  const columns = new Map();
  const add = (table, column) => {
    if (!columns.has(table)) columns.set(table, new Set());
    columns.get(table).add(column);
  };
  const ddl = source.filter(item => isDdlSource(item.file));
  for (const { text } of ddl) {
    const create = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z][a-z0-9_]*)\s*\(/gi;
    let match;
    while ((match = create.exec(text))) {
      const table = match[1];
      let depth = 1;
      let cursor = create.lastIndex;
      while (cursor < text.length && depth > 0) {
        if (text[cursor] === '(') depth++;
        else if (text[cursor] === ')') depth--;
        cursor++;
      }
      const body = text.slice(create.lastIndex, cursor - 1);
      let nested = 0;
      let current = '';
      const parts = [];
      for (const ch of body) {
        if (ch === '(') nested++;
        else if (ch === ')') nested--;
        if (ch === ',' && nested === 0) { parts.push(current); current = ''; } else current += ch;
      }
      parts.push(current);
      for (const part of parts) {
        const cleaned = part.replace(/^\s*--.*$/gm, '').trim();
        const name = cleaned.match(/^`?([a-z][a-z0-9_]*)`?\s/i);
        if (name && !DDL_CONSTRAINT_KEYWORDS.has(name[1].toLowerCase())) add(table, name[1]);
      }
    }
    const alter = /ALTER\s+TABLE\s+([a-z][a-z0-9_]*)\s+ADD\s+COLUMN\s+`?([a-z][a-z0-9_]*)`?/gi;
    while ((match = alter.exec(text))) add(match[1], match[2]);
  }
  return columns;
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

/**
 * 登记的迁移版本号。
 *
 * 拆分后版本号分散在 `src/main/migrations/vNNN.ts` 各自的 `migration` 常量里，只读
 * `db-migrations.ts` 会得到空集——而空集会让所有 `docs-truth:migration=N` 断言**恒失败**，
 * 表现成"文档写的迁移不存在"，方向指反。故按迁移目录收，并要求至少收到一个版本。
 */
function migrationVersions(source) {
  const versions = new Set();
  const files = source.filter(item => item.file.includes(`${path.sep}src${path.sep}main${path.sep}migrations${path.sep}v`));
  const expression = /\bversion\s*:\s*(\d+)\b/g;
  for (const { text } of files) {
    let match;
    while ((match = expression.exec(text))) versions.add(match[1]);
  }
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

const ARCH_DOC = path.join(ROOT, 'docs', 'V4.0', '系统架构书-源码核验版.md');

/**
 * 架构书里出现的反引号标识符，属于**不是列**的合法词汇，不参与核验。
 *
 * ⚠ 本表刻意保持极小。初版曾预防性堆了 40 条（ML 契约键、.cgpack 段名、op 名…），
 * 实测**只有 1 条真正需要**——其余全是死条目，因为那些词出现在未绑定到表的小节里，
 * 本就不会被检查。更糟的是初版把 `sha256` 也列了进去，而 `decision_snapshots.sha256`
 * 恰恰是本轮查出的四条真错误之一：**过宽的白名单精确地屏蔽掉了它本该拦住的东西**。
 * 新增条目前先确认：它是否真的会触发误报？（把它删掉跑一次即可验证。）
 */
const ARCH_NON_COLUMN_TOKENS = new Set([
  // 迁移降级标记的 settings key，出现在 §4.5 勘误里，形似列名但不是列
  'migration_pending__unique_idx_node_metrics_field',
]);

/**
 * 逐列核验架构书：把文中反引号标识符按其所属表，比对 DDL 真实列集合。
 * 同时核验"负向勘误"（"无 X 列" / "X 列不存在"）——防止勘误本身写错、
 * 或列后来被补上而勘误变成新的谎言。
 */
function validateArchitectureColumns(source) {
  if (!fs.existsSync(ARCH_DOC)) return ['docs/V4.0/系统架构书-源码核验版.md 不存在（CLAUDE.md 将其列为 schema 权威事实底座）'];
  const errors = [];
  const columns = schemaColumns(source);
  const tables = new Set(columns.keys());
  const rel = 'docs/V4.0/系统架构书-源码核验版.md';
  const lines = read(ARCH_DOC).split(/\r?\n/);

  let bound = null;        // 当前小节绑定的表
  let inFence = false;

  lines.forEach((text, index) => {
    const at = `${rel}:${index + 1}`;
    if (/^\s*```/.test(text)) { inFence = !inFence; return; }
    if (inFence) return;

    // 小节标题绑定：### 3.1 `analysis_tasks`
    const heading = text.match(/^#{2,4}\s.*?`([a-z][a-z0-9_]*)`/);
    if (heading) { bound = tables.has(heading[1]) ? heading[1] : null; return; }
    if (/^#{2,4}\s/.test(text)) { bound = null; return; }

    // 表格行绑定：| `table_name` | … |（仅本行有效）
    const rowTable = text.match(/^\|\s*`([a-z][a-z0-9_]*)`/);
    const table = rowTable && tables.has(rowTable[1]) ? rowTable[1] : bound;

    // 负向勘误核验：无 `x` 列 / `x` 列不存在 / 不是 `x` / `x` 不在本表
    // 这类句子的列名本就是"不该存在"的举例，必须反向断言：若 DDL 里真有，说明勘误已过期。
    const negatives = [
      /(?:无|没有)\s*\**`([a-z][a-z0-9_]*)`\**\s*(?:列|枚举列)/g,
      /\**`([a-z][a-z0-9_]*)`\**\s*(?:列|枚举列)?\s*\**(?:均)?不存在/g,
      /不是\s*\**`([a-z][a-z0-9_]*)`\**/g,
      /\**`([a-z][a-z0-9_]*)`\**\s*\**不在本表\**/g,
    ];
    for (const negative of negatives) {
      let neg;
      while ((neg = negative.exec(text))) {
        const name = neg[1];
        if (table && columns.get(table).has(name)) {
          errors.push(`${at} 勘误称 ${table} 无 \`${name}\` 列，但 DDL 中该列确实存在（勘误已过期或写错）`);
        }
      }
    }
    // 负向行不再做正向核验
    if (/勘误|不存在|不在本表|不是\s*\**`|(?:无|没有)\s*\**`/.test(text)) return;
    if (!table) return;

    const known = columns.get(table);
    const token = /`([a-z][a-z0-9_]*)`/g;
    let m;
    while ((m = token.exec(text))) {
      const name = m[1];
      if (name === table || tables.has(name)) continue;          // 表名不是列名
      if (ARCH_NON_COLUMN_TOKENS.has(name)) continue;
      if (!name.includes('_') && name.length <= 2) continue;     // x/y/z 之类单字母另行判断
      if (known.has(name)) continue;
      errors.push(`${at} ${table} 无 \`${name}\` 列（架构书被 CLAUDE.md 定为 schema 权威，必须逐列属实）`);
    }
  });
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

function validateCurrentBaseline(source) {
  const errors = [];
  if (!fs.existsSync(CURRENT_BASELINE_PATH)) return ['docs/CURRENT_BASELINE.md 不存在'];
  const baseline = read(CURRENT_BASELINE_PATH);
  const marker = name => {
    const match = baseline.match(new RegExp(`<!--\\s*current-baseline:${escapeRegExp(name)}=([^>]+?)\\s*-->`));
    return match ? match[1].trim() : null;
  };
  const requireMarker = name => {
    const value = marker(name);
    if (!value) errors.push(`CURRENT_BASELINE 缺少 current-baseline:${name} 标记`);
    return value;
  };
  const activeStatus = requireMarker('active-status');
  const migrationHead = requireMarker('migration-head');
  const mlPort = requireMarker('ml-port');
  const rootElectron = requireMarker('root-electron');
  const gatewayElectron = requireMarker('gateway-electron');

  if (activeStatus && !exists(activeStatus)) errors.push(`CURRENT_BASELINE 活跃状态源不存在：${activeStatus}`);
  if (activeStatus && exists(activeStatus)) {
    const activeStatusText = read(path.join(ROOT, activeStatus));
    const activeHeader = activeStatusText.split(/\r?\n/).slice(0, 24).join('\n');
    if (!activeHeader.includes('唯一任务状态源')) {
      errors.push(`CURRENT_BASELINE 活跃状态源未在文档头部声明“唯一任务状态源”：${activeStatus}`);
    }
    if (/文档状态：\*\*(?:规划态|尚未激活)/.test(activeHeader)) {
      errors.push(`CURRENT_BASELINE 指向的活跃状态源仍自称规划态/尚未激活：${activeStatus}`);
    }
  }
  const versions = [...migrationVersions(source)].map(Number);
  const actualHead = versions.length ? String(Math.max(...versions)) : null;
  if (migrationHead && migrationHead !== actualHead) {
    errors.push(`CURRENT_BASELINE 迁移 head=${migrationHead}，源码实际=${actualHead}`);
  }
  const bootstrap = read(path.join(ROOT, 'src', 'main', 'bootstrap.ts'));
  const server = read(path.join(ROOT, 'ml', 'server.py'));
  if (mlPort && (!bootstrap.includes(`ML_PORT: '${mlPort}'`) || !server.includes(`ML_PORT = int(os.environ.get('ML_PORT', '${mlPort}'))`))) {
    errors.push(`CURRENT_BASELINE ML 端口=${mlPort}，bootstrap.ts/server.py 未同时匹配`);
  }
  const rootPackage = JSON.parse(read(path.join(ROOT, 'package.json')));
  const gatewayPackage = JSON.parse(read(path.join(ROOT, 'CdpGateway', 'package.json')));
  if (rootElectron && rootPackage.devDependencies?.electron !== rootElectron) {
    errors.push(`CURRENT_BASELINE 主 Electron=${rootElectron}，package.json 实际=${rootPackage.devDependencies?.electron}`);
  }
  if (gatewayElectron && gatewayPackage.devDependencies?.electron !== gatewayElectron) {
    errors.push(`CURRENT_BASELINE 网关 Electron=${gatewayElectron}，CdpGateway/package.json 实际=${gatewayPackage.devDependencies?.electron}`);
  }
  if (!fs.existsSync(SHARED_CONTRACT_PATH)) errors.push('docs/AI_ENGINEERING_CONTRACT.md 不存在');
  if (!fs.existsSync(REPO_GUIDE_PATH)) errors.push('docs/reference/AGENT_REPO_GUIDE.md 不存在');
  const contract = fs.existsSync(SHARED_CONTRACT_PATH) ? read(SHARED_CONTRACT_PATH) : '';
  const requiredContractAnchors = [
    'field_code 全局唯一',
    'i18n 当场完成',
    '经济能力边界',
    '三层披露',
    '计量学显示',
    '迁移唯一入口',
    '写 IPC 必鉴权',
    '分级验证规则',
    '用户自行处理 Git commit/push',
  ];
  for (const anchor of requiredContractAnchors) {
    if (!contract.includes(anchor)) errors.push(`AI 共同工程契约缺少关键规则：${anchor}`);
  }
  if (contract && !contract.includes('CURRENT_BASELINE.md')) {
    errors.push('AI 共同工程契约未引用 docs/CURRENT_BASELINE.md');
  }
  for (const handoff of ['AGENTS.md', 'CLAUDE.md']) {
    const handoffPath = path.join(ROOT, handoff);
    const text = read(handoffPath);
    if (!text.includes('docs/CURRENT_BASELINE.md')) errors.push(`${handoff} 未引用 docs/CURRENT_BASELINE.md`);
    if (!text.includes('docs/AI_ENGINEERING_CONTRACT.md')) errors.push(`${handoff} 未引用共同工程契约`);
    if (!text.includes('docs/reference/AGENT_REPO_GUIDE.md')) errors.push(`${handoff} 未引用按需仓库导览`);
    if (activeStatus && !text.includes(activeStatus)) errors.push(`${handoff} 的活跃状态源未与 CURRENT_BASELINE 对齐：${activeStatus}`);
    if (/\*\*当前基线\*\*：\s*(?:git|[0-9])/.test(text)) errors.push(`${handoff} 仍复制动态基线事实`);
    if (Buffer.byteLength(text, 'utf8') > 8192) errors.push(`${handoff} 超过 8 KiB；共同规则/仓库知识应移入共享文档`);
    if (/^## (?:三轨闭环|数据库表清单|window\.api 命名空间速查|🌐 i18n 状态)/m.test(text)) {
      errors.push(`${handoff} 重新复制了应按需读取的仓库知识`);
    }
    if (/(?:IPC|ipc).{0,20}\d+\s*(?:个\s*)?(?:handle|模块)|(?:database\.ts|server\.py).{0,20}\d+\s*行/i.test(text)) {
      errors.push(`${handoff} 写死了易漂移的源码计数`);
    }
  }
  return errors;
}

/**
 * V6.3 D1 文档真值门。
 *
 * 这里故意只检查“当前语义”而不是把历史完成记录抹平：V6.2 的方案已经
 * 激活并归档，历史记录可以保留当时的版本/门禁收据；当前动态值仍只能来自
 * CURRENT_BASELINE。退役表的迁移建表和 referential-integrity 孤儿检查是
 * 兼容边界，除此之外不得重新出现 graph_snapshots 的业务读写。
 */
function validateV63DocsTruth(input = {}) {
  const v63List = input.v63List ?? read(V63_LIST_PATH);
  const v62List = input.v62List ?? read(V62_LIST_PATH);
  const v62Plan = input.v62Plan ?? read(V62_PLAN_PATH);
  const baseline = input.baseline ?? read(CURRENT_BASELINE_PATH);
  const source = input.source ?? sourceCorpus();
  const errors = [];
  const add = message => errors.push(`V6.3 D1：${message}`);

  // V6.2 方案的顶部和交付边界必须表达同一个“已激活、已归档”语义，
  // 不能再把已通过 G0 的战线写成尚未激活的规划。
  const planHead = v62Plan.split(/\r?\n/).slice(0, 20).join('\n');
  const boundaryIndex = v62Plan.indexOf('## 14. 交付边界');
  const planBoundary = boundaryIndex >= 0 ? v62Plan.slice(boundaryIndex) : '';
  if (!/文档状态：\*\*已激活实施\*\*/.test(planHead)) add('V6.2 方案头部没有“已激活实施”状态');
  if (!planBoundary) add('V6.2 方案缺少“## 14. 交付边界”');
  if (/当前不代表[\s\S]{0,220}V6\.2 已激活/.test(planBoundary)) {
    add('V6.2 方案交付边界仍否认已激活状态');
  }
  if (planBoundary && !/已激活实施后的历史方案|已激活.*历史.*边界/.test(planBoundary)) {
    add('V6.2 方案交付边界没有声明其为已激活后的历史/完成边界记录');
  }
  if (planBoundary && !/不重新激活 V6\.2|不得再次.*待激活规划/.test(planBoundary)) {
    add('V6.2 方案交付边界没有把后续工作路由到当前 V6.3');
  }

  // 退役兼容表只允许出现在明确的 legacy/dead/死表/退役语境中；
  // 当前版本事实必须能追溯到 GRAPH_REVISION。
  const graphPlanLines = v62Plan.split(/\r?\n/).filter(line => line.includes('graph_snapshots'));
  if (!graphPlanLines.some(line => /(legacy|dead|死表|退役|兼容)/i.test(line))) {
    add('V6.2 方案未将 graph_snapshots 标为 legacy/dead compatibility');
  }
  for (const line of graphPlanLines) {
    if (/(复用|冻结图谱定义版本|图谱定义版本)/.test(line) && !/(legacy|dead|死表|退役|兼容)/i.test(line)) {
      add(`V6.2 方案把 graph_snapshots 当作当前版本表：${line.trim()}`);
    }
  }
  if (!/(?:GRAPH_REVISION[\s\S]{0,180}(?:事实源|版本事实|当前图谱版本|活图谱)|(?:事实源|版本事实|当前图谱版本|活图谱)[\s\S]{0,180}GRAPH_REVISION)/.test(v62Plan)) {
    add('V6.2 方案没有明确 GRAPH_REVISION 是当前图谱版本事实源');
  }
  const graphReadWrite = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|FROM|JOIN)\s+[`"']?graph_snapshots\b/i;
  for (const item of source) {
    const name = path.basename(item.file);
    // 迁移兼容与孤儿检查是本门允许触碰退役表的两处。迁移已按版本拆到 migrations/ 目录，
    // 豁免必须跟着搬，否则拆分本身会把这条门变成对所有历史迁移的误报。
    if (name === 'db-migrations.ts' || name === 'referential-integrity-service.ts') continue;
    if (isDdlSource(item.file) && item.file.includes(`${path.sep}migrations${path.sep}`)) continue;
    const activeSql = item.text.split(/\r?\n/).some(line => graphReadWrite.test(line.replace(/\/\/.*$/, '')));
    if (activeSql) add(`源码重新读写退役 graph_snapshots（仅允许迁移兼容和孤儿检查）：${path.relative(ROOT, item.file).replace(/\\/g, '/')}`);
  }
  if (!source.some(item => /GRAPH_REVISION/.test(item.text))) add('源码未找到 GRAPH_REVISION 当前版本事实实现');

  // 四轴状态必须在当前状态快照中显式存在，且仓库门通过不能替现场/发布门。
  const currentHead = v63List.split(/\r?\n/).slice(0, 125).join('\n');
  for (const axis of ['仓库实现/测试', '运行时可达', '现场验收', '发布批准']) {
    if (!currentHead.includes(axis)) add(`V6.3 当前状态缺少四轴轴名：${axis}`);
  }
  if (!currentHead.includes('## 2. 四轴状态规则')) add('V6.3 list.md 缺少四轴状态规则章节');
  if (!/`?✅`?\s*不自动改变其他三个状态轴/.test(currentHead)) add('V6.3 list.md 未声明测试 ✅ 不自动改变其他三个状态轴');
  if (!/\|\s*现场验收\s*\|[^\n]*NO_FIELD_CONCLUSION/.test(currentHead)) add('V6.3 当前现场轴没有保持 NO_FIELD_CONCLUSION');
  if (!/\|\s*发布批准\s*\|[^\n]*No-Go/.test(currentHead)) add('V6.3 当前发布轴没有保持 No-Go');
  if (/\|\s*现场验收\s*\|[^\n]*(?:✅|已通过|已完成)/.test(currentHead)) add('V6.3 当前状态把现场验收冒充为已完成');
  if (/\|\s*发布批准\s*\|[^\n]*(?:✅|已通过|已完成)/.test(currentHead)) add('V6.3 当前状态把发布批准冒充为已完成');
  if (!/V6\.2[^\n]*(?:归档|历史实现|不再领项)/.test(currentHead)) add('V6.3 入口没有把 V6.2 标为历史归档且不再领项');

  // 当前状态区不得写死动态版本/迁移/门禁数字；历史完成记录仍可作为证据摘录保留。
  const dynamicPatterns = [
    /(?:迁移|migration)\s*head\s*(?:为|是|[:=])\s*v?\d+/i,
    /\bhead\s+v\d+\b/i,
    /\d+\s*(?:passed|failed|失败|警告|秒|表|列|断言|assertions?)\b/i,
  ];
  for (const pattern of dynamicPatterns) {
    if (pattern.test(currentHead)) add(`V6.3 当前状态区写死动态基线事实：${pattern}`);
  }
  if (!/动态版本、迁移 head、门禁计数和耗时[^\n]*CURRENT_BASELINE/.test(v63List)) {
    add('V6.3 list.md 未声明动态版本/迁移/门禁计数只维护在 CURRENT_BASELINE');
  }
  if (!baseline.includes('current-baseline:migration-head=')) add('CURRENT_BASELINE 未提供迁移 head 机器标记');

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

  // 逐列核验自检：用 fixture DDL 验证列提取（CREATE TABLE 体 + ALTER ADD COLUMN），
  // 并确认约束子句（PRIMARY KEY / UNIQUE(...)）不会被误当成列。
  const ddlFixture = [{
    file: `x${path.sep}db-schema.ts`,
    text: `CREATE TABLE IF NOT EXISTS probe_tbl (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      real_col TEXT NOT NULL DEFAULT 'a',
      json_col TEXT,
      UNIQUE(id, real_col)
    );
    ALTER TABLE probe_tbl ADD COLUMN added_col REAL;`,
  }];
  const probe = schemaColumns(ddlFixture).get('probe_tbl');
  const expected = ['id', 'real_col', 'json_col', 'added_col'];
  for (const name of expected) {
    if (!probe.has(name)) throw new Error(`自检失败：列提取漏掉 ${name}`);
  }
  if (probe.has('unique')) throw new Error('自检失败：UNIQUE 约束子句被误当成列');
  if (probe.size !== expected.length) throw new Error(`自检失败：列提取多出 ${[...probe].filter(c => !expected.includes(c))}`);

  const d1Fixture = {
    v62Plan: [
      '# 方案\n',
      '> 文档状态：**已激活实施**\n',
      '## 14. 交付边界\n',
      '这是已激活实施后的历史方案与完成边界记录；本节不重新激活 V6.2。\n',
      '`graph_snapshots` 仅作 legacy/dead compatibility；当前事实来自活图谱 `GRAPH_REVISION`。\n',
    ].join(''),
    v62List: 'V6.2 G0 已通过；graph_snapshots 是死表，GRAPH_REVISION 是版本事实。',
    v63List: [
      '# V6.3 唯一任务状态源\n',
      '> V6.2 已归档，不再领项。\n',
      '> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 `CURRENT_BASELINE.md`。\n',
      '## 2. 四轴状态规则\n',
      '仓库实现/测试；运行时可达；现场验收；发布批准。✅ 不自动改变其他三个状态轴。\n',
      '全局审计快照：\n',
      '| 现场验收 | `NO_FIELD_CONCLUSION` |\n',
      '| 发布批准 | No-Go |\n',
    ].join(''),
    baseline: '<!-- current-baseline:migration-head=v82 -->',
    source: [{ file: path.join(ROOT, 'src', 'services', 'fixture.ts'), text: 'const kind = "GRAPH_REVISION";' }],
  };
  const d1Good = validateV63DocsTruth(d1Fixture);
  if (d1Good.length) throw new Error(`D1 自检有效夹具误报：${d1Good.join('; ')}`);
  const d1Bad = validateV63DocsTruth({
    ...d1Fixture,
    v62Plan: d1Fixture.v62Plan.replace('不重新激活 V6.2', '当前不代表：\n- V6.2 已激活'),
  });
  if (!d1Bad.some(item => item.includes('否认已激活状态'))) throw new Error('D1 自检未拦截 V6.2 激活语义矛盾');
  const d1GraphBad = validateV63DocsTruth({
    ...d1Fixture,
    v62Plan: `${d1Fixture.v62Plan}\n复用 graph_snapshots 作为当前版本表。`,
  });
  if (!d1GraphBad.some(item => item.includes('当作当前版本表'))) throw new Error('D1 自检未拦截退役表复用');
  const d1HeadBad = validateV63DocsTruth({
    ...d1Fixture,
    v63List: `${d1Fixture.v63List}\n迁移 head: v99`,
  });
  if (!d1HeadBad.some(item => item.includes('写死动态基线'))) throw new Error('D1 自检未拦截迁移 head 写死');
  const d1FieldBad = validateV63DocsTruth({
    ...d1Fixture,
    v63List: d1Fixture.v63List.replace('NO_FIELD_CONCLUSION', '✅ 已完成'),
  });
  if (!d1FieldBad.some(item => item.includes('现场轴'))) throw new Error('D1 自检未拦截 field closure 冒充');
  console.log('[docs-truth-check] 自检通过：不存在的表、IPC、方法与迁移均会失败；列提取覆盖 CREATE/ALTER 且排除约束子句。');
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
    ...validateArchitectureColumns(source),
    ...validateCurrentBaseline(source),
    ...validateV63DocsTruth({ source }),
  ];
  if (errors.length) {
    console.error('[docs-truth-check] 文档真实性门失败：');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
    return;
  }
  const columnTables = schemaColumns(source);
  const columnCount = [...columnTables.values()].reduce((sum, set) => sum + set.size, 0);
  console.log(`[docs-truth-check] 通过：${completion.statuses.size} 项任务状态、${declarations(docs).length} 条源码断言、${docs.length} 份 V5.7 Markdown、动态基线、架构书逐列核验（DDL 事实源 ${columnTables.size} 表 / ${columnCount} 列）已核验。`);
}

main();
