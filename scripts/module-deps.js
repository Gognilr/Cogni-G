#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 A2 模块依赖图审计脚本。
 *
 * 目标：
 *   1. 扫描 Renderer 页面、Main/IPC、Services、Repositories 的本地依赖方向；
 *   2. 统计 IPC 注册、handler 通道、preload 暴露与 renderer 的 window.api 使用；
 *   3. 标出循环依赖、跨层直连、重复工具函数候选；
 *   4. 生成 Markdown + JSON，作为后续拆分/纯化任务的事实底座。
 *
 * 用法：
 *   node scripts/module-deps.js
 *   node scripts/module-deps.js --stdout
 *   node scripts/module-deps.js --date=YYYY-MM-DD
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const STDOUT_ONLY = argv.includes('--stdout');
const dateArg = argv.find(a => a.startsWith('--date='));
const SNAP_DATE = dateArg ? dateArg.slice('--date='.length) : new Date().toISOString().slice(0, 10);
const REPORT_PATH = path.join(ROOT, 'docs', 'V5.2', '模块依赖图审计.md');
const JSON_PATH = path.join(ROOT, 'docs', 'V5.2', 'metrics', `module-deps-${SNAP_DATE}.json`);

const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
const exists = f => fs.existsSync(f);
const read = f => fs.readFileSync(f, 'utf8');

function walk(dir, exts, out = []) {
  if (!exists(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.venv' || name === '__pycache__') continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.some(ext => name.endsWith(ext))) out.push(full);
  }
  return out;
}

function unique(items) {
  return [...new Set(items)];
}

function classify(file) {
  const r = rel(file);
  if (r === 'src/renderer/app.js') return 'renderer-core';
  if (r.startsWith('src/renderer/pages/')) return 'renderer-page';
  if (r.startsWith('src/main/ipc/')) return 'ipc';
  if (r.startsWith('src/main/')) return 'main-core';
  if (r.startsWith('src/services/')) return 'service';
  if (r.startsWith('src/repositories/')) return 'repository';
  return 'other';
}

function layerLabel(layer) {
  return {
    'renderer-core': 'Renderer core',
    'renderer-page': 'Renderer pages',
    ipc: 'IPC',
    'main-core': 'Main core',
    service: 'Services',
    repository: 'Repositories',
    other: 'Other',
  }[layer] || layer;
}

function collectFiles() {
  return [
    path.join(ROOT, 'src', 'renderer', 'app.js'),
    ...walk(path.join(ROOT, 'src', 'renderer', 'pages'), ['.js']),
    ...walk(path.join(ROOT, 'src', 'main'), ['.ts']),
    ...walk(path.join(ROOT, 'src', 'services'), ['.ts']),
    ...walk(path.join(ROOT, 'src', 'repositories'), ['.ts']),
  ].filter(exists);
}

function resolveLocal(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.js`,
    `${base}.json`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.js'),
  ];
  return candidates.find(exists) || null;
}

function parseImports(src) {
  const specs = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(src))) specs.push(m[1]);
  }
  return unique(specs);
}

function parseFunctions(src) {
  const names = [];
  const patterns = [
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g,
  ];
  const blacklist = new Set(['render', 'init', 'load', 'save', 'list', 'update', 'remove', 'create', 'main']);
  for (const re of patterns) {
    let m;
    while ((m = re.exec(src))) {
      const name = m[1];
      if (!blacklist.has(name)) names.push(name);
    }
  }
  return unique(names);
}

function parseIpcChannels(src) {
  const channels = [];
  const re = /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) channels.push(m[1]);
  return channels;
}

function parsePreloadExposures(src) {
  const channels = [];
  const namespaces = new Set();
  const channelToApi = new Map();
  const re = /ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    channels.push(m[1]);
    const ns = m[1].split(':')[0];
    if (ns) namespaces.add(ns);
    channelToApi.set(m[1], m[1]);
  }
  return { namespaces: [...namespaces].sort(), methods: unique(channels).sort(), channelToApi };
}

function parseRendererApiUse(src) {
  const namespaces = new Set();
  const methods = new Set();
  let m;
  const methodRe = /window\.api\.([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)/g;
  while ((m = methodRe.exec(src))) {
    namespaces.add(m[1]);
    methods.add(`${m[1]}.${m[2]}`);
  }
  const nsRe = /window\.api\.([A-Za-z_$][\w$]*)\b/g;
  while ((m = nsRe.exec(src))) namespaces.add(m[1]);
  return { namespaces: [...namespaces].sort(), methods: [...methods].sort() };
}

function buildGraph(files) {
  const fileSet = new Set(files.map(rel));
  const nodes = [];
  const edges = [];
  const unresolvedLocal = [];
  const externalImports = new Map();
  const fnByName = new Map();
  for (const file of files) {
    const src = read(file);
    const from = rel(file);
    const layer = classify(file);
    const imports = parseImports(src);
    nodes.push({ file: from, layer, lines: src.split(/\r?\n/).length });
    for (const name of parseFunctions(src)) {
      if (!fnByName.has(name)) fnByName.set(name, []);
      fnByName.get(name).push(from);
    }
    for (const spec of imports) {
      const resolved = resolveLocal(file, spec);
      if (resolved) {
        const to = rel(resolved);
        edges.push({
          from,
          to,
          fromLayer: layer,
          toLayer: classify(resolved),
          spec,
        });
      } else if (spec.startsWith('.')) {
        unresolvedLocal.push({ from, spec });
      } else {
        externalImports.set(spec, (externalImports.get(spec) || 0) + 1);
      }
    }
  }
  const duplicateFunctions = [...fnByName.entries()]
    .filter(([, filesForName]) => filesForName.length >= 3)
    .map(([name, filesForName]) => ({ name, files: filesForName.sort(), count: filesForName.length }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 30);
  return {
    nodes,
    edges: edges.filter(e => fileSet.has(e.to)),
    unresolvedLocal,
    externalImports: [...externalImports.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    duplicateFunctions,
  };
}

function detectCycles(nodes, edges) {
  const graph = new Map(nodes.map(n => [n.file, []]));
  for (const e of edges) {
    if (e.from !== e.to && graph.has(e.from) && graph.has(e.to)) graph.get(e.from).push(e.to);
  }
  const cycles = [];
  const seen = new Set();
  const stack = [];
  const inStack = new Set();

  function canonical(cycle) {
    const body = cycle.slice(0, -1);
    let best = null;
    for (let i = 0; i < body.length; i++) {
      const rotated = [...body.slice(i), ...body.slice(0, i)];
      const key = rotated.join('>');
      if (best === null || key < best) best = key;
    }
    return best;
  }

  function dfs(node) {
    seen.add(node);
    stack.push(node);
    inStack.add(node);
    for (const next of graph.get(node) || []) {
      if (!seen.has(next)) dfs(next);
      else if (inStack.has(next)) {
        const idx = stack.indexOf(next);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), next];
          const key = canonical(cycle);
          if (!cycles.some(c => c.key === key)) cycles.push({ key, files: cycle });
        }
      }
    }
    stack.pop();
    inStack.delete(node);
  }

  for (const n of nodes.map(n => n.file).sort()) {
    if (!seen.has(n)) dfs(n);
  }
  return cycles.sort((a, b) => a.files.length - b.files.length || a.key.localeCompare(b.key)).slice(0, 30);
}

function summarizeEdges(edges) {
  const summary = new Map();
  for (const e of edges) {
    const key = `${e.fromLayer}->${e.toLayer}`;
    summary.set(key, (summary.get(key) || 0) + 1);
  }
  return [...summary.entries()].map(([key, count]) => {
    const [fromLayer, toLayer] = key.split('->');
    return { fromLayer, toLayer, count };
  }).sort((a, b) => b.count - a.count);
}

function findCrossLayerEdges(edges) {
  const findings = [];
  for (const e of edges) {
    let severity = null;
    let reason = '';
    if (e.fromLayer === 'repository' && e.toLayer === 'service') {
      severity = 'P1';
      reason = 'Repository 反向依赖 Service，破坏数据访问层纯度';
    } else if (e.fromLayer === 'service' && (e.toLayer === 'ipc' || e.toLayer === 'renderer-page' || e.toLayer === 'renderer-core')) {
      severity = 'P1';
      reason = 'Service 依赖 IPC/Renderer，业务层耦合运行入口或 UI';
    } else if (e.fromLayer === 'ipc' && e.toLayer === 'repository') {
      severity = 'P2';
      reason = 'IPC 直接访问 Repository，需判断是否应下沉到 Service/read-model';
    } else if ((e.fromLayer === 'renderer-page' || e.fromLayer === 'renderer-core') && !e.toLayer.startsWith('renderer')) {
      severity = 'P1';
      reason = 'Renderer 本地导入后端层，破坏 contextIsolation 边界';
    } else if (e.fromLayer === 'repository' && e.toLayer === 'main-core' && !e.to.endsWith('/database.ts')) {
      severity = 'P2';
      reason = 'Repository 依赖 Main core 非 database 文件，需确认是否为基础设施泄漏';
    }
    if (severity) findings.push({ severity, reason, ...e });
  }
  return findings.sort((a, b) => a.severity.localeCompare(b.severity) || a.from.localeCompare(b.from));
}

function collectIpc(files) {
  const ipcFiles = files.filter(f => classify(f) === 'ipc');
  const byFile = [];
  const allChannels = new Set();
  for (const file of ipcFiles) {
    const src = read(file);
    const channels = parseIpcChannels(src);
    channels.forEach(c => allChannels.add(c));
    byFile.push({ file: rel(file), handlers: channels.length, channels: channels.sort() });
  }
  byFile.sort((a, b) => b.handlers - a.handlers || a.file.localeCompare(b.file));

  const indexPath = path.join(ROOT, 'src', 'main', 'ipc', 'index.ts');
  const indexSrc = exists(indexPath) ? read(indexPath) : '';
  const registrations = [];
  let m;
  const re = /register([A-Za-z0-9]+)Handlers\(ctx\)/g;
  while ((m = re.exec(indexSrc))) registrations.push(m[1]);

  const preloadPath = path.join(ROOT, 'src', 'main', 'preload.ts');
  const preload = exists(preloadPath) ? parsePreloadExposures(read(preloadPath)) : { namespaces: [], methods: [], channelToApi: new Map() };
  const preloadChannels = new Set(preload.channelToApi.keys());
  const channelsNotExposed = [...allChannels].filter(c => !preloadChannels.has(c)).sort();
  const exposedWithoutHandler = [...preloadChannels].filter(c => !allChannels.has(c)).sort();
  return {
    registrations,
    byFile,
    totalHandlers: byFile.reduce((sum, f) => sum + f.handlers, 0),
    preloadNamespaces: preload.namespaces,
    preloadMethods: preload.methods,
    channelsNotExposed,
    exposedWithoutHandler,
  };
}

function collectRendererApi(files) {
  return files
    .filter(f => classify(f) === 'renderer-page' || classify(f) === 'renderer-core')
    .map(file => {
      const usage = parseRendererApiUse(read(file));
      return { file: rel(file), namespaceCount: usage.namespaces.length, methodCount: usage.methods.length, namespaces: usage.namespaces, methods: usage.methods };
    })
    .filter(row => row.namespaceCount || row.methodCount)
    .sort((a, b) => b.namespaceCount - a.namespaceCount || b.methodCount - a.methodCount || a.file.localeCompare(b.file));
}

function topLayerFiles(nodes) {
  const groups = new Map();
  for (const n of nodes) {
    if (!groups.has(n.layer)) groups.set(n.layer, []);
    groups.get(n.layer).push(n);
  }
  return [...groups.entries()].map(([layer, files]) => ({
    layer,
    files: files.sort((a, b) => b.lines - a.lines).slice(0, 8),
  })).sort((a, b) => a.layer.localeCompare(b.layer));
}

function buildSnapshot() {
  const files = collectFiles();
  const graph = buildGraph(files);
  const cycles = detectCycles(graph.nodes, graph.edges);
  const crossLayer = findCrossLayerEdges(graph.edges);
  const ipc = collectIpc(files);
  const rendererApi = collectRendererApi(files);
  const rendererLocalDeps = graph.edges
    .filter(e => (e.fromLayer === 'renderer-page' || e.fromLayer === 'renderer-core') && (e.toLayer === 'renderer-page' || e.toLayer === 'renderer-core'))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return {
    date: SNAP_DATE,
    scope: {
      files: files.length,
      rendererPages: files.filter(f => classify(f) === 'renderer-page').length,
      mainIpc: files.filter(f => classify(f) === 'ipc').length,
      services: files.filter(f => classify(f) === 'service').length,
      repositories: files.filter(f => classify(f) === 'repository').length,
    },
    dependencyEdges: graph.edges.length,
    layerEdges: summarizeEdges(graph.edges),
    topLayerFiles: topLayerFiles(graph.nodes),
    cycles,
    crossLayer,
    rendererLocalDeps,
    unresolvedLocal: graph.unresolvedLocal,
    externalImports: graph.externalImports.slice(0, 20),
    duplicateFunctions: graph.duplicateFunctions,
    ipc,
    rendererApi,
    graph: {
      nodes: graph.nodes,
      edges: graph.edges,
    },
  };
}

function fmtFile(file) {
  return `\`${file}\``;
}

function md(snapshot) {
  const L = [];
  L.push(`# V5.2 A2 · 模块依赖图审计（${snapshot.date}）`);
  L.push('');
  L.push('> 由 `node scripts/module-deps.js` 生成。脚本使用静态扫描：解析本地 `import/export/require/dynamic import`、`ipcMain.handle`、`preload` 暴露与 `window.api` 调用。结论用于治理排序，精确调用关系仍以源码复核为准。');
  L.push('');
  L.push('## 一、扫描范围');
  L.push('');
  L.push('| 范围 | 数量 |');
  L.push('|------|-----:|');
  L.push(`| 总文件 | ${snapshot.scope.files} |`);
  L.push(`| Renderer pages | ${snapshot.scope.rendererPages} |`);
  L.push(`| Main IPC | ${snapshot.scope.mainIpc} |`);
  L.push(`| Services | ${snapshot.scope.services} |`);
  L.push(`| Repositories | ${snapshot.scope.repositories} |`);
  L.push(`| 本地依赖边 | ${snapshot.dependencyEdges} |`);
  L.push('');
  L.push('## 二、分层依赖方向');
  L.push('');
  L.push('| From | To | 边数 |');
  L.push('|------|----|-----:|');
  for (const e of snapshot.layerEdges) L.push(`| ${layerLabel(e.fromLayer)} | ${layerLabel(e.toLayer)} | ${e.count} |`);
  L.push('');
  L.push('```mermaid');
  L.push('flowchart LR');
  for (const e of snapshot.layerEdges.filter(e => e.count > 0)) {
    const from = e.fromLayer.replace(/-/g, '_');
    const to = e.toLayer.replace(/-/g, '_');
    L.push(`  ${from}["${layerLabel(e.fromLayer)}"] -->|${e.count}| ${to}["${layerLabel(e.toLayer)}"]`);
  }
  L.push('```');
  L.push('');
  L.push('## 三、核心结论');
  L.push('');
  if (snapshot.cycles.length) {
    L.push(`1. **存在 ${snapshot.cycles.length} 个本地循环依赖候选**：主要用于定位后续拆分时的先后顺序，首批不建议直接重构安全链路文件。`);
  } else {
    L.push('1. **未发现本次扫描范围内的本地循环依赖**：当前主要风险不是文件环，而是 IPC 巨型注册函数和跨层职责混杂。');
  }
  const p1 = snapshot.crossLayer.filter(f => f.severity === 'P1').length;
  const p2 = snapshot.crossLayer.filter(f => f.severity === 'P2').length;
  L.push(`2. **跨层直连候选 ${snapshot.crossLayer.length} 处**：P1 ${p1} 处，P2 ${p2} 处；其中 P2 多为 IPC 直接访问 Repository，应结合 I1/I2 判断是否迁往 Service/read-model。`);
  L.push(`3. **IPC 注册仍是中心枢纽**：${snapshot.ipc.registrations.length} 个注册函数，${snapshot.ipc.totalHandlers} 个 handler；preload 暴露命名空间 ${snapshot.ipc.preloadNamespaces.length} 个。`);
  L.push(`4. **Renderer 页面之间的本地 ES module 依赖为 ${snapshot.rendererLocalDeps.length} 条**：页面主要靠全局注册/路由加载与 ` + '`window.api`' + ` 访问后端，真正的拆分风险集中在单页内部状态、DOM 片段和 API 调用面。`);
  L.push(`5. **重复工具函数候选 ${snapshot.duplicateFunctions.length} 组**：只作为人工复核入口，不建议为去重而过早抽公共模块。`);
  L.push('');
  L.push('## 四、IPC 注册与 preload 暴露');
  L.push('');
  L.push('| 指标 | 数量 |');
  L.push('|------|-----:|');
  L.push(`| register*Handlers 调用 | ${snapshot.ipc.registrations.length} |`);
  L.push(`| ipcMain.handle 总数 | ${snapshot.ipc.totalHandlers} |`);
  L.push(`| preload 命名空间 | ${snapshot.ipc.preloadNamespaces.length} |`);
  L.push(`| preload invoke 通道 | ${snapshot.ipc.preloadMethods.length} |`);
  L.push(`| handler 未经 preload 暴露 | ${snapshot.ipc.channelsNotExposed.length} |`);
  L.push(`| preload 指向但未找到 handler | ${snapshot.ipc.exposedWithoutHandler.length} |`);
  L.push('');
  L.push('| IPC 文件 | handler 数 |');
  L.push('|----------|-----------:|');
  for (const row of snapshot.ipc.byFile.slice(0, 20)) L.push(`| ${fmtFile(row.file)} | ${row.handlers} |`);
  L.push('');
  if (snapshot.ipc.exposedWithoutHandler.length) {
    L.push('### preload 指向但未找到 handler');
    L.push('');
    for (const c of snapshot.ipc.exposedWithoutHandler.slice(0, 30)) L.push(`- \`${c}\``);
    L.push('');
  }
  if (snapshot.ipc.channelsNotExposed.length) {
    L.push('### handler 未经 preload 暴露（可能为内部/历史通道，需人工复核）');
    L.push('');
    for (const c of snapshot.ipc.channelsNotExposed.slice(0, 40)) L.push(`- \`${c}\``);
    L.push('');
  }
  L.push('## 五、Renderer 页面 API 依赖矩阵');
  L.push('');
  L.push(`Renderer 页面本地依赖边：${snapshot.rendererLocalDeps.length} 条。`);
  if (snapshot.rendererLocalDeps.length) {
    L.push('');
    L.push('| From | To |');
    L.push('|------|----|');
    for (const e of snapshot.rendererLocalDeps.slice(0, 30)) L.push(`| ${fmtFile(e.from)} | ${fmtFile(e.to)} |`);
  } else {
    L.push('当前扫描未发现页面间本地 `import/require` 依赖；R 波次应按页面内部边界和 `window.api` 调用面拆分，而不是先设计跨页面共享层。');
  }
  L.push('');
  L.push('| 文件 | API 命名空间数 | API 方法数 | 命名空间 |');
  L.push('|------|---------------:|-----------:|----------|');
  for (const row of snapshot.rendererApi.slice(0, 25)) {
    L.push(`| ${fmtFile(row.file)} | ${row.namespaceCount} | ${row.methodCount} | ${row.namespaces.map(n => `\`${n}\``).join(', ')} |`);
  }
  L.push('');
  L.push('## 六、跨层直连候选');
  L.push('');
  if (!snapshot.crossLayer.length) {
    L.push('未发现按当前规则定义的跨层直连。');
  } else {
    L.push('| 严重度 | From | To | 原因 |');
    L.push('|--------|------|----|------|');
    for (const f of snapshot.crossLayer.slice(0, 80)) {
      L.push(`| ${f.severity} | ${fmtFile(f.from)} | ${fmtFile(f.to)} | ${f.reason} |`);
    }
  }
  L.push('');
  L.push('## 七、循环依赖候选');
  L.push('');
  if (!snapshot.cycles.length) {
    L.push('本次扫描未发现文件级循环依赖。');
  } else {
    for (const c of snapshot.cycles.slice(0, 20)) L.push(`- ${c.files.map(fmtFile).join(' → ')}`);
  }
  L.push('');
  L.push('## 八、重复工具函数候选');
  L.push('');
  if (!snapshot.duplicateFunctions.length) {
    L.push('未发现 3 个及以上文件重复声明的函数名候选。');
  } else {
    L.push('| 函数名 | 文件数 | 文件 |');
    L.push('|--------|-------:|------|');
    for (const fn of snapshot.duplicateFunctions.slice(0, 20)) {
      L.push(`| \`${fn.name}\` | ${fn.count} | ${fn.files.slice(0, 8).map(fmtFile).join('<br>')} |`);
    }
  }
  L.push('');
  L.push('## 九、后续治理建议');
  L.push('');
  L.push('1. I1 直接复用本报告的 IPC 文件排序与 preload 差异清单，补写“只做参数校验/鉴权/调用服务”的边界规则。');
  L.push('2. I2 首刀仍建议选 `audit.ts` 或 `prompt.ts`：避免先碰 `ml.ts` / `graph.ts` 这类高耦合大文件。');
  L.push('3. B1/B3 对 P2 的 IPC→Repository 直连逐项复核：只读 read-model 可以保留，带业务计算/权限/派生的迁往 Service。');
  L.push('4. R1 拆 Renderer 时，以页面的 `window.api` 命名空间矩阵作为兼容清单，先抽无 API 或低 API 面的渲染片段。');
  L.push('5. 重复函数名只作为线索；除非能降低真实复杂度或已形成稳定局部模式，否则不单独为了去重建公共工具。');
  L.push('');
  L.push('## 十、原始快照');
  L.push('');
  L.push(`JSON：\`docs/V5.2/metrics/module-deps-${snapshot.date}.json\``);
  L.push('');
  return L.join('\n');
}

const snapshot = buildSnapshot();
const markdown = md(snapshot);

if (STDOUT_ONLY) {
  console.log(markdown);
} else {
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.mkdirSync(path.dirname(JSON_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, markdown, 'utf8');
  fs.writeFileSync(JSON_PATH, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(`[module-deps] 已写入 ${rel(REPORT_PATH)} 与 ${rel(JSON_PATH)}`);
  console.log(`[module-deps] 摘要：文件 ${snapshot.scope.files} · 依赖边 ${snapshot.dependencyEdges} · 循环 ${snapshot.cycles.length} · 跨层候选 ${snapshot.crossLayer.length} · IPC ${snapshot.ipc.totalHandlers}`);
}
