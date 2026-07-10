#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 I1 IPC boundary audit.
 *
 * Usage:
 *   node scripts/ipc-audit.js
 *   node scripts/ipc-audit.js --stdout
 *   node scripts/ipc-audit.js --date=YYYY-MM-DD
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const STDOUT_ONLY = argv.includes('--stdout');
const dateArg = argv.find(a => a.startsWith('--date='));
const SNAP_DATE = dateArg ? dateArg.slice('--date='.length) : new Date().toISOString().slice(0, 10);
const IPC_DIR = path.join(ROOT, 'src', 'main', 'ipc');
const REPORT_PATH = path.join(ROOT, 'docs', 'V5.2', 'IPC边界审计.md');
const JSON_PATH = path.join(ROOT, 'docs', 'V5.2', 'metrics', `ipc-audit-${SNAP_DATE}.json`);

const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
const read = f => fs.readFileSync(f, 'utf8');
const unique = xs => [...new Set(xs.filter(Boolean))].sort();

const WRITE_VERBS = [
  'activate', 'add', 'apply', 'approve', 'archive', 'bind', 'clear', 'clone',
  'commit', 'confirm', 'create', 'delete', 'disable', 'edit', 'enable',
  'finish', 'generate', 'import', 'insert', 'issue', 'leave', 'load', 'manage',
  'mark', 'migrate', 'pin', 'record', 'reject', 'remove', 'reset', 'restore',
  'revoke', 'run', 'save', 'seed', 'set', 'start', 'stop', 'submit', 'sync',
  'train', 'transition', 'unbind', 'unpin', 'update', 'upsert', 'wipe',
];
const READ_VERBS = [
  'check', 'count', 'diagnose', 'download', 'estimate', 'export', 'fetch',
  'get', 'health', 'inspect', 'list', 'preview', 'query', 'read', 'search',
  'status', 'summary', 'validate', 'verify',
];
function listIpcFiles() {
  return fs.readdirSync(IPC_DIR)
    .filter(name => name.endsWith('.ts'))
    .map(name => path.join(IPC_DIR, name))
    .sort((a, b) => rel(a).localeCompare(rel(b)));
}

function lineNumber(src, index) {
  let n = 1;
  for (let i = 0; i < index; i++) {
    if (src.charCodeAt(i) === 10) n++;
  }
  return n;
}

function stripComments(src) {
  return src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseImports(src) {
  const imports = [];
  const scrubbed = stripComments(src);
  const importRe = /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(scrubbed))) {
    const clause = m[1].trim();
    const spec = m[2];
    const names = [];
    const brace = clause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (const raw of brace[1].split(',')) {
        const part = raw.trim();
        if (!part) continue;
        names.push((part.split(/\s+as\s+/i).pop() || '').trim());
      }
    }
    const defaultOrNamespace = clause.replace(/\{[\s\S]*?\}/, '').split(',').map(s => s.trim()).filter(Boolean);
    for (const part of defaultOrNamespace) {
      const ns = part.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
      if (ns) names.push(ns[1]);
      else if (/^[A-Za-z_$][\w$]*$/.test(part)) names.push(part);
    }
    imports.push({ spec, names: unique(names) });
  }
  const requireRe = /\b(?:const|let|var)\s+(?:\{([^{}\n;]*?)\}|([A-Za-z_$][\w$]*))\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = requireRe.exec(scrubbed))) {
    const names = [];
    if (m[1]) {
      for (const raw of m[1].split(',')) {
        const part = raw.trim();
        if (!part) continue;
        names.push((part.split(/\s*:\s*/).pop() || '').trim());
      }
    } else {
      names.push(m[2]);
    }
    imports.push({ spec: m[3], names: unique(names) });
  }
  return imports;
}

function findMatchingBrace(src, openIndex) {
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function directCapabilityOps(body) {
  const ops = [];
  const re = /\b(?:consumeCapabilityOrErr|capabilityManager\.(?:consume|verify))\s*\([\s\S]{0,160}?,\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(body))) ops.push(m[1]);
  return unique(ops);
}

function directLicenseOps(body) {
  const ops = [];
  const re = /\brequireFeature(?:IfLicensed)?\s*\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(body))) ops.push(m[1]);
  return unique(ops);
}

function parseGuardHelpers(src) {
  const helpers = new Map();
  const clean = stripComments(src);
  const re = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g;
  let m;
  while ((m = re.exec(clean))) {
    const open = clean.indexOf('{', m.index);
    const close = findMatchingBrace(clean, open);
    if (close < 0) continue;
    const body = clean.slice(open, close + 1);
    const capOps = directCapabilityOps(body);
    const licenseOps = directLicenseOps(body);
    if (capOps.length || licenseOps.length) helpers.set(m[1], { capOps, licenseOps });
  }
  return helpers;
}

function classifyImports(imports) {
  const serviceImports = [];
  const repositoryImports = [];
  const otherBoundaryImports = [];
  for (const imp of imports) {
    const spec = imp.spec.replace(/\\/g, '/');
    const lowerSpec = spec.toLowerCase();
    const lowerNames = imp.names.map(n => n.toLowerCase());
    const isService = lowerSpec.includes('/services/') || lowerSpec.includes('../../services/') || lowerNames.some(n => n.endsWith('service') || n === 'licenseservice');
    const isRepository = lowerSpec.includes('/repositories/') || lowerSpec.includes('../repositories/') || lowerNames.some(n => n.endsWith('repository'));
    if (isService) serviceImports.push(imp);
    if (isRepository) repositoryImports.push(imp);
    if (!isService && !isRepository && (lowerSpec.includes('../services/') || lowerSpec.includes('../repositories/'))) otherBoundaryImports.push(imp);
  }
  return {
    serviceImports,
    repositoryImports,
    otherBoundaryImports,
    serviceNames: unique(serviceImports.flatMap(i => i.names)),
    repositoryNames: unique(repositoryImports.flatMap(i => i.names)),
  };
}

function parseHandlers(src) {
  const handlers = [];
  const re = /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    handlers.push({ channel: m[1], index: m.index, line: lineNumber(src, m.index) });
  }
  for (let i = 0; i < handlers.length; i++) {
    const start = handlers[i].index;
    const end = i + 1 < handlers.length ? handlers[i + 1].index : src.length;
    handlers[i].body = src.slice(start, end);
  }
  return handlers;
}

function channelVerb(channel) {
  const last = channel.split(':').pop() || channel;
  const parts = last
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .map(s => s.toLowerCase())
    .filter(Boolean);
  return parts[0] || '';
}

function isWriteLike(channel, body) {
  const verb = channelVerb(channel);
  if (WRITE_VERBS.includes(verb)) return true;
  if (READ_VERBS.includes(verb)) return false;
  if (/\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|DROP\s+TABLE|ALTER\s+TABLE|CREATE\s+(?:TABLE|INDEX))\b/i.test(body)) return true;
  if (/\.(?:run|exec)\s*\(/.test(body) && !/\bSELECT\b/i.test(body)) return true;
  return false;
}

function detectCalls(body, names) {
  const out = [];
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\s*(?:\\.|\\()`, 'g');
    if (re.test(body)) out.push(name);
  }
  return unique(out);
}

function helperCalls(body, helpers, kind) {
  const ops = [];
  for (const [name, meta] of helpers.entries()) {
    const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`);
    if (re.test(body)) ops.push(...(kind === 'capability' ? meta.capOps : meta.licenseOps));
  }
  return unique(ops);
}

function guardFlags(body, helpers) {
  const capOps = unique([...directCapabilityOps(body), ...helperCalls(body, helpers, 'capability')]);
  const licenseOps = unique([...directLicenseOps(body), ...helperCalls(body, helpers, 'license')]);
  return {
    requireAuth: /\bctx\.requireAuth\s*\(/.test(body),
    requireAdmin: /\bctx\.requireAdmin\s*\(/.test(body),
    capability: capOps.length > 0,
    license: licenseOps.length > 0 || /\blicenseService\.requirePack\s*\(/.test(body),
    roleGate: /\b(?:role\s*===\s*['"]|currentUser|cu\s*&&\s*cu\.role|getCurrentUser\s*\()/i.test(body),
    capOps,
    licenseOps,
  };
}

function scanFile(file) {
  const src = read(file);
  const imports = parseImports(src);
  const classified = classifyImports(imports);
  const guardHelpers = parseGuardHelpers(src);
  const handlers = parseHandlers(src).map(h => {
    const guards = guardFlags(h.body, guardHelpers);
    return {
      channel: h.channel,
      line: h.line,
      writeLike: isWriteLike(h.channel, h.body),
      verb: channelVerb(h.channel),
      tokenOps: guards.capOps,
      licenseOps: guards.licenseOps,
      guards,
      serviceCalls: detectCalls(h.body, classified.serviceNames),
      repositoryCalls: detectCalls(h.body, classified.repositoryNames),
      hasSqlLiteral: /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX)|ALTER\s+TABLE)\b/i.test(h.body),
    };
  });
  return {
    file: rel(file),
    lines: src.split(/\r?\n/).length,
    imports,
    serviceImports: classified.serviceImports.map(i => ({ spec: i.spec, names: i.names })),
    repositoryImports: classified.repositoryImports.map(i => ({ spec: i.spec, names: i.names })),
    serviceNames: classified.serviceNames,
    repositoryNames: classified.repositoryNames,
    handlers,
  };
}

function summarize(files) {
  const allHandlers = files.flatMap(f => f.handlers.map(h => ({ ...h, file: f.file })));
  const writeHandlers = allHandlers.filter(h => h.writeLike);
  const guardedHandlers = allHandlers.filter(h => h.guards.requireAuth || h.guards.requireAdmin || h.guards.capability || h.guards.license || h.guards.roleGate);
  const capabilityHandlers = allHandlers.filter(h => h.guards.capability);
  const authHandlers = allHandlers.filter(h => h.guards.requireAuth);
  const adminHandlers = allHandlers.filter(h => h.guards.requireAdmin);
  const licenseHandlers = allHandlers.filter(h => h.guards.license);
  const repoCallHandlers = allHandlers.filter(h => h.repositoryCalls.length > 0);
  const serviceCallHandlers = allHandlers.filter(h => h.serviceCalls.length > 0);
  const sqlHandlers = allHandlers.filter(h => h.hasSqlLiteral);
  const writeWithoutHardGate = writeHandlers.filter(h => !h.guards.requireAdmin && !h.guards.capability && !h.guards.license);
  const directRepoWriteHandlers = writeHandlers.filter(h => h.repositoryCalls.length > 0);
  const fileStats = files.map(f => {
    const writeCount = f.handlers.filter(h => h.writeLike).length;
    const capabilityCount = f.handlers.filter(h => h.guards.capability).length;
    const adminCount = f.handlers.filter(h => h.guards.requireAdmin).length;
    const authCount = f.handlers.filter(h => h.guards.requireAuth).length;
    const licenseCount = f.handlers.filter(h => h.guards.license).length;
    const repositoryHandlerCount = f.handlers.filter(h => h.repositoryCalls.length > 0).length;
    const serviceHandlerCount = f.handlers.filter(h => h.serviceCalls.length > 0).length;
    return {
      file: f.file,
      lines: f.lines,
      handlers: f.handlers.length,
      writeLike: writeCount,
      capability: capabilityCount,
      admin: adminCount,
      auth: authCount,
      license: licenseCount,
      serviceImports: f.serviceImports.length,
      repositoryImports: f.repositoryImports.length,
      serviceHandlers: serviceHandlerCount,
      repositoryHandlers: repositoryHandlerCount,
      sqlHandlers: f.handlers.filter(h => h.hasSqlLiteral).length,
    };
  }).sort((a, b) => b.handlers - a.handlers || a.file.localeCompare(b.file));
  const capabilityOps = {};
  for (const h of allHandlers) {
    for (const op of h.tokenOps) capabilityOps[op] = (capabilityOps[op] || 0) + 1;
  }
  return {
    totals: {
      ipcFiles: files.length,
      handlerCount: allHandlers.length,
      writeLikeHandlers: writeHandlers.length,
      guardedHandlers: guardedHandlers.length,
      authHandlers: authHandlers.length,
      adminHandlers: adminHandlers.length,
      capabilityHandlers: capabilityHandlers.length,
      licenseHandlers: licenseHandlers.length,
      serviceCallHandlers: serviceCallHandlers.length,
      repositoryCallHandlers: repoCallHandlers.length,
      sqlHandlers: sqlHandlers.length,
      writeWithoutAdminCapabilityOrLicense: writeWithoutHardGate.length,
      directRepositoryWriteHandlers: directRepoWriteHandlers.length,
    },
    fileStats,
    capabilityOps: Object.entries(capabilityOps).map(([op, count]) => ({ op, count })).sort((a, b) => b.count - a.count || a.op.localeCompare(b.op)),
    writeWithoutHardGate: writeWithoutHardGate.map(h => ({
      file: h.file,
      line: h.line,
      channel: h.channel,
      guards: h.guards,
      repositoryCalls: h.repositoryCalls,
      serviceCalls: h.serviceCalls,
    })).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    directRepositoryWriteHandlers: directRepoWriteHandlers.map(h => ({
      file: h.file,
      line: h.line,
      channel: h.channel,
      repositoryCalls: h.repositoryCalls,
      tokenOps: h.tokenOps,
      guards: h.guards,
    })).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
  };
}

function table(rows, cols) {
  const out = [];
  out.push(`| ${cols.map(c => c.title).join(' | ')} |`);
  out.push(`| ${cols.map(c => c.align === 'right' ? '---:' : '---').join(' | ')} |`);
  for (const row of rows) {
    out.push(`| ${cols.map(c => String(c.value(row) ?? '').replace(/\|/g, '\\|')).join(' | ')} |`);
  }
  return out;
}

function renderMarkdown(snapshot) {
  const L = [];
  const t = snapshot.summary.totals;
  L.push(`# IPC边界审计 · ${snapshot.date}`);
  L.push('');
  L.push('> 由 `node scripts/ipc-audit.js` 生成。写操作为通道名 + SQL/DB 调用的启发式识别，结论用于边界治理排序，不替代逐 handler 安全评审。');
  L.push('');
  L.push('## 总览');
  L.push('');
  L.push(`- IPC 文件：${t.ipcFiles} 个，` + `handler：${t.handlerCount} 个。`);
  L.push(`- 写操作候选：${t.writeLikeHandlers} 个；其中 capability token 覆盖 ${t.capabilityHandlers} 个，admin gate 覆盖 ${t.adminHandlers} 个，license gate 覆盖 ${t.licenseHandlers} 个，auth gate 覆盖 ${t.authHandlers} 个。`);
  L.push(`- 调用 Service 的 handler：${t.serviceCallHandlers} 个；直接调用 Repository 的 handler：${t.repositoryCallHandlers} 个；含 SQL 字面量的 handler：${t.sqlHandlers} 个。`);
  L.push(`- 写操作候选中未见 admin/capability/license 硬门的 handler：${t.writeWithoutAdminCapabilityOrLicense} 个；写操作候选且直接调用 Repository 的 handler：${t.directRepositoryWriteHandlers} 个。`);
  L.push('');
  L.push('## Handler 分布');
  L.push('');
  L.push(...table(snapshot.summary.fileStats.filter(r => r.handlers > 0), [
    { title: '文件', value: r => r.file },
    { title: '行数', align: 'right', value: r => r.lines },
    { title: 'handler', align: 'right', value: r => r.handlers },
    { title: '写候选', align: 'right', value: r => r.writeLike },
    { title: 'cap', align: 'right', value: r => r.capability },
    { title: 'admin', align: 'right', value: r => r.admin },
    { title: 'auth', align: 'right', value: r => r.auth },
    { title: 'license', align: 'right', value: r => r.license },
    { title: 'Service handler', align: 'right', value: r => r.serviceHandlers },
    { title: 'Repo handler', align: 'right', value: r => r.repositoryHandlers },
    { title: 'SQL handler', align: 'right', value: r => r.sqlHandlers },
  ]));
  L.push('');
  L.push('## Capability / Token op');
  L.push('');
  if (snapshot.summary.capabilityOps.length) {
    L.push(...table(snapshot.summary.capabilityOps, [
      { title: 'op', value: r => r.op },
      { title: '出现次数', align: 'right', value: r => r.count },
    ]));
  } else {
    L.push('未识别到 capability op。');
  }
  L.push('');
  L.push('## Service / Repository 直连');
  L.push('');
  L.push(...table(snapshot.files.filter(f => f.serviceImports.length || f.repositoryImports.length).map(f => ({
    file: f.file,
    handlers: f.handlers.length,
    services: f.serviceImports.map(i => `${i.spec} (${i.names.join(', ')})`).join('<br>'),
    repositories: f.repositoryImports.map(i => `${i.spec} (${i.names.join(', ')})`).join('<br>'),
  })), [
    { title: '文件', value: r => r.file },
    { title: 'handler', align: 'right', value: r => r.handlers },
    { title: 'Service import', value: r => r.services },
    { title: 'Repository import', value: r => r.repositories },
  ]));
  L.push('');
  L.push('## 写操作候选但未见硬门');
  L.push('');
  L.push('> 硬门仅统计 admin/capability/license；auth/角色过滤未计入本列。该表是 I3 的优先复核入口，并不等同于漏洞。');
  L.push('');
  L.push(...table(snapshot.summary.writeWithoutHardGate.slice(0, 80), [
    { title: '文件', value: r => `${r.file}:${r.line}` },
    { title: 'channel', value: r => r.channel },
    { title: 'auth', value: r => r.guards.requireAuth ? 'Y' : '' },
    { title: 'role', value: r => r.guards.roleGate ? 'Y' : '' },
    { title: 'Repo', value: r => r.repositoryCalls.join(', ') },
    { title: 'Service', value: r => r.serviceCalls.join(', ') },
  ]));
  if (snapshot.summary.writeWithoutHardGate.length > 80) {
    L.push('');
    L.push(`> 仅展示前 80 条，完整清单见 \`${rel(JSON_PATH)}\`。`);
  }
  L.push('');
  L.push('## 写操作候选且直接调用 Repository');
  L.push('');
  L.push('> 这些 handler 最容易形成“IPC 承载业务/持久化细节”的胖边界。优先判断是否只是薄读写转发；若包含组合逻辑、跨表事务、领域规则，应下沉到 service/read-model。');
  L.push('');
  L.push(...table(snapshot.summary.directRepositoryWriteHandlers.slice(0, 80), [
    { title: '文件', value: r => `${r.file}:${r.line}` },
    { title: 'channel', value: r => r.channel },
    { title: 'Repository', value: r => r.repositoryCalls.join(', ') },
    { title: 'token op', value: r => r.tokenOps.join(', ') },
    { title: '硬门', value: r => [r.guards.requireAdmin && 'admin', r.guards.capability && 'cap', r.guards.license && 'license'].filter(Boolean).join(', ') },
  ]));
  if (snapshot.summary.directRepositoryWriteHandlers.length > 80) {
    L.push('');
    L.push(`> 仅展示前 80 条，完整清单见 \`${rel(JSON_PATH)}\`。`);
  }
  L.push('');
  L.push('## IPC 分层纪律');
  L.push('');
  L.push('1. IPC handler 只保留四类职责：参数解析与类型规整、认证/管理员/license/capability 硬门、调用单一 service/read-model、把异常映射为 `ipcOk/ipcErr`。');
  L.push('2. 新增或改动写 IPC 时，先判断是否影响业务状态、模型训练、外发、导入、清库、许可证、图谱/字典/经济系数等高风险资源；命中则必须注册或复用 `ipc-capabilities.ts` 的 op，并在 handler 内消费/验证 token。');
  L.push('3. IPC 不承载跨表事务、字段派生、规则决策、报告/上下文组装、许可证业务解释；这些逻辑下沉到 `src/services/**` 或专门 read-model。');
  L.push('4. Repository 直连在 IPC 中只允许作为过渡性薄查询或极小 CRUD；一旦 handler 同时出现参数分支、SQL 字面量、多 repository 调用、循环处理、状态机推进，应列入 I2/B3 后续拆分。');
  L.push('5. UI 显隐、按钮禁用、前端 token 缓存不是安全边界；硬边界必须在 IPC/service 侧可复核。');
  L.push('6. 审计脚本输出是启发式排序。对 `writeWithoutHardGate` 里的批量导入、生成、删除、清空、训练、恢复类通道，I3 需要逐项确认是否已有等价 admin/auth/role/license 约束或补 capability。');
  L.push('');
  L.push('## 后续建议');
  L.push('');
  const prompt = snapshot.summary.fileStats.find(r => r.file.endsWith('/prompt.ts'));
  const audit = snapshot.summary.fileStats.find(r => r.file.endsWith('/audit.ts'));
  const topRepoWrite = snapshot.summary.directRepositoryWriteHandlers[0];
  if (prompt) L.push(`- I2 首刀建议从 \`${prompt.file}\` 入手：handler ${prompt.handlers} 个、Repo handler ${prompt.repositoryHandlers} 个、范围比 audit.ts 小，适合先沉淀 IPC→service 的改造模板。`);
  if (audit) L.push(`- \`${audit.file}\` handler ${audit.handlers} 个，是后续收益更高的第二刀；建议先拆删除/restore 这类写路径，再拆只读列表聚合。`);
  if (topRepoWrite) L.push(`- 当前第一条写 + Repo 直连候选是 \`${topRepoWrite.file}:${topRepoWrite.line}\` / \`${topRepoWrite.channel}\`，可作为人工校验脚本误判率的样本。`);
  L.push(`- 完整机器可读明细：\`${rel(JSON_PATH)}\`。`);
  L.push('');
  return L.join('\n');
}

function main() {
  const files = listIpcFiles().map(scanFile);
  const snapshot = {
    date: SNAP_DATE,
    generatedBy: 'scripts/ipc-audit.js',
    heuristic: {
      writeVerbs: WRITE_VERBS,
      readVerbs: READ_VERBS,
      note: 'Static scan. Use as remediation queue, not as proof of vulnerability.',
    },
    summary: summarize(files),
    files,
  };
  const markdown = renderMarkdown(snapshot);
  if (STDOUT_ONLY) {
    process.stdout.write(markdown);
    return;
  }
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.mkdirSync(path.dirname(JSON_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, markdown, 'utf8');
  fs.writeFileSync(JSON_PATH, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(`Wrote ${rel(REPORT_PATH)}`);
  console.log(`Wrote ${rel(JSON_PATH)}`);
  console.log(JSON.stringify(snapshot.summary.totals, null, 2));
}

main();
