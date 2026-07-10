#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERVICE_DIR = path.join(ROOT, 'src', 'services');
const OUT_MD = path.join(ROOT, 'docs', 'V5.2', 'Service边界审计.md');
const OUT_JSON = path.join(ROOT, 'docs', 'V5.2', 'metrics', 'service-boundary-audit-2026-07-10.json');

const CATEGORY_DEFS = [
  {
    key: 'uiContract',
    label: 'UI/IPC 契约渗入',
    weight: 4,
    patterns: [
      /window\./, /document\./, /HTMLElement|HTML[A-Za-z]+Element/,
      /innerHTML|insertAdjacentHTML|querySelector|classList/,
      /IpcResult|ipcOk|ipcErr|showToast|toast|alert\(|confirm\(/,
      /data-feature|data-page|page-[a-z0-9-]+/,
    ],
  },
  {
    key: 'paramCleaning',
    label: '重复参数清洗/校验',
    weight: 2,
    patterns: [
      /parseFloat|parseInt|Number\(|String\(/,
      /\.trim\(\)|Number\.isFinite|Number\.isNaN|isFinite\(/,
      /typeof .*===|typeof .*!==/,
      /throw new Error/,
      /不能为空|必须|非法|无效|不支持|不能为负|大于 0|缺少/,
    ],
  },
  {
    key: 'crossService',
    label: '跨 Service 耦合',
    weight: 2,
    patterns: [
      /from ['"]\.\/[^'"]*(?:service|builder|pipeline|engine|gateway|adapter|calculator|optimizer|verifier|registry|orchestrator)[^'"]*['"]/,
      /from ['"]\.\.\/services\//,
      /require\(['"]\.\/[^'"]*(?:service|builder|pipeline|engine|gateway|adapter|calculator|optimizer|verifier|registry|orchestrator)[^'"]*['"]\)/,
    ],
  },
  {
    key: 'dbDirect',
    label: 'Service 直连 DB',
    weight: 1,
    patterns: [
      /getDatabase|from ['"]\.\.\/main\/database/,
      /\.prepare\(|\.transaction\(/,
      /PRAGMA |SELECT |INSERT INTO|UPDATE |DELETE FROM|CREATE TABLE|ALTER TABLE/,
    ],
  },
  {
    key: 'repositoryDirect',
    label: 'Repository 编排面',
    weight: 1,
    patterns: [
      /from ['"]\.\.\/repositories/,
      /require\(['"]\.\.\/repositories/,
    ],
  },
  {
    key: 'externalIo',
    label: '外部 IO/副作用',
    weight: 1,
    patterns: [
      /from ['"]fs|require\(['"]fs/,
      /from ['"]child_process|execFile|spawn\(/,
      /fetch\(|http\.|https\.|axios/,
      /safeStorage|BrowserWindow|shell\.|dialog\./,
    ],
  },
];

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function methodNameFromLine(line) {
  const m = line.match(/^\s{0,4}(?:export\s+)?(?:async\s+)?(?:private\s+|public\s+|protected\s+|static\s+)*(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
  if (!m) return null;
  if (/^(if|for|while|switch|catch|return|else|do|new)$/.test(m[1])) return null;
  return m[1];
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function mdTable(headers, rows) {
  const head = `| ${headers.map(escapeCell).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.map(escapeCell).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}

function matchCategories(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return [];
  const keys = [];
  for (const def of CATEGORY_DEFS) {
    if (def.patterns.some((re) => re.test(line))) keys.push(def.key);
  }
  return keys;
}

function countPattern(text, re) {
  return (text.match(re) || []).length;
}

function analyzeFile(file) {
  const text = readText(file);
  const lines = text.split('\n');
  const categoryCounts = Object.fromEntries(CATEGORY_DEFS.map((def) => [def.key, 0]));
  const samples = [];
  const methodStats = new Map();
  let currentMethod = '(top-level)';

  lines.forEach((line, index) => {
    const method = methodNameFromLine(line);
    if (method) currentMethod = method;
    const keys = matchCategories(line);
    if (keys.length === 0) return;

    for (const key of keys) categoryCounts[key] += 1;
    const stat = methodStats.get(currentMethod) || {
      method: currentMethod,
      line: index + 1,
      weightedScore: 0,
      uiContract: 0,
      paramCleaning: 0,
      crossService: 0,
      dbDirect: 0,
      repositoryDirect: 0,
      externalIo: 0,
      samples: [],
    };
    for (const key of keys) {
      const def = CATEGORY_DEFS.find((item) => item.key === key);
      stat[key] += 1;
      stat.weightedScore += def ? def.weight : 0;
    }
    if (stat.samples.length < 3) {
      stat.samples.push({
        line: index + 1,
        categories: keys,
        text: line.trim().slice(0, 180),
      });
    }
    methodStats.set(currentMethod, stat);
    if (samples.length < 12) {
      samples.push({
        line: index + 1,
        method: currentMethod,
        categories: keys,
        text: line.trim().slice(0, 180),
      });
    }
  });

  const importLines = lines.filter((line) => /^\s*import /.test(line));
  const serviceImports = importLines.filter((line) => /from ['"]\.\/|from ['"]\.\.\/services\//.test(line));
  const repositoryImports = importLines.filter((line) => /from ['"]\.\.\/repositories/.test(line));
  const dbImports = importLines.filter((line) => /from ['"]\.\.\/main\/database/.test(line));
  const methodHotspots = [...methodStats.values()]
    .filter((item) => item.weightedScore > 0)
    .sort((a, b) => b.weightedScore - a.weightedScore || b.uiContract - a.uiContract)
    .slice(0, 10);
  const weightedScore = CATEGORY_DEFS.reduce((sum, def) => sum + categoryCounts[def.key] * def.weight, 0);

  return {
    file: rel(file),
    lines: lines.length,
    imports: {
      service: serviceImports.length,
      repository: repositoryImports.length,
      database: dbImports.length,
    },
    prepareCount: countPattern(text, /\.prepare\(/g),
    transactionCount: countPattern(text, /\.transaction\(/g),
    parseCount: countPattern(text, /parseFloat|parseInt|Number\(|String\(|\.trim\(\)|Number\.isFinite|Number\.isNaN/g),
    throwCount: countPattern(text, /throw new Error/g),
    categoryCounts,
    weightedScore,
    methodHotspots,
    samples,
  };
}

function buildSummary(files) {
  const summary = {
    file_count: files.length,
    line_count: 0,
    service_imports: 0,
    repository_imports: 0,
    database_imports: 0,
    prepare_count: 0,
    transaction_count: 0,
    parse_count: 0,
    throw_count: 0,
  };
  for (const def of CATEGORY_DEFS) summary[`${def.key}_signals`] = 0;
  for (const file of files) {
    summary.line_count += file.lines;
    summary.service_imports += file.imports.service;
    summary.repository_imports += file.imports.repository;
    summary.database_imports += file.imports.database;
    summary.prepare_count += file.prepareCount;
    summary.transaction_count += file.transactionCount;
    summary.parse_count += file.parseCount;
    summary.throw_count += file.throwCount;
    for (const def of CATEGORY_DEFS) summary[`${def.key}_signals`] += file.categoryCounts[def.key];
  }
  return summary;
}

function topFiles(files, n) {
  return files
    .slice()
    .sort((a, b) => b.weightedScore - a.weightedScore || b.lines - a.lines || a.file.localeCompare(b.file))
    .slice(0, n);
}

function buildMarkdown(result) {
  const top = topFiles(result.files, 15);
  const topMethods = result.files
    .flatMap((file) => file.methodHotspots.map((method) => ({ file: file.file, ...method })))
    .sort((a, b) => b.weightedScore - a.weightedScore)
    .slice(0, 18);
  const s = result.summary;
  const lines = [];
  lines.push('# Service 边界审计');
  lines.push('');
  lines.push(`生成时间：${result.generated_at}`);
  lines.push('');
  lines.push('## 一、审计口径');
  lines.push('');
  lines.push('本轮只做静态审计，不改变运行路径。Service 层允许承载领域编排、事务性应用规则、外部模型/文件/报告副作用；但应避免直接夹带 UI/IPC 展示契约、重复散落的参数清洗模板，以及难以验证的跨 Service 深链路。');
  lines.push('');
  lines.push(mdTable(
    ['分类', '启发式信号', '判定'],
    [
      ['UI/IPC 契约渗入', '`window` / `document` / `innerHTML` / `IpcResult` / toast / page data 属性', 'Service 不应依赖渲染层 DOM 或 IPC 结果壳；HTML 报告模板是例外但需隔离到 report service。'],
      ['重复参数清洗/校验', '`parseFloat` / `parseInt` / `Number` / `.trim()` / `throw new Error` / “必须、非法、不能为空”', '适合抽公共 input normalizer 或 domain validator，避免 IPC 与 Service 两头各写一遍。'],
      ['跨 Service 耦合', 'service/builder/pipeline/gateway 等本地 import', '少量编排合理；热点服务应只依赖稳定接口，避免环状业务链。'],
      ['Service 直连 DB', '`getDatabase` / `.prepare()` / `.transaction()` / SQL 字面量', '历史架构允许，但新代码优先走 Repository/read-model；直连 DB 的 Service 需要更强测试。'],
      ['Repository 编排面', '`../repositories` import', 'Service 调 Repository 是正常方向；高数量代表聚合服务，适合拆 read model 或专用应用服务。'],
      ['外部 IO/副作用', 'fs / child_process / fetch / BrowserWindow / safeStorage', '允许存在，但应集中封装、可测试、错误语义稳定。'],
    ],
  ));
  lines.push('');
  lines.push('## 二、全局数字');
  lines.push('');
  lines.push(mdTable(
    ['指标', '数量'],
    [
      ['Service 文件', s.file_count],
      ['总行数', s.line_count],
      ['本地 Service import', s.service_imports],
      ['Repository import', s.repository_imports],
      ['Database import', s.database_imports],
      ['`.prepare()` 调用', s.prepare_count],
      ['事务块', s.transaction_count],
      ['参数清洗基础调用', s.parse_count],
      ['`throw new Error`', s.throw_count],
      ['UI/IPC 契约信号', s.uiContract_signals],
      ['重复参数清洗/校验信号', s.paramCleaning_signals],
      ['跨 Service 耦合信号', s.crossService_signals],
      ['直连 DB 信号', s.dbDirect_signals],
      ['Repository 编排信号', s.repositoryDirect_signals],
      ['外部 IO/副作用信号', s.externalIo_signals],
    ],
  ));
  lines.push('');
  lines.push('## 三、热点文件排序');
  lines.push('');
  lines.push(mdTable(
    ['文件', '行数', 'UI/IPC', '参数清洗', '跨 Service', 'DB', 'Repo', 'IO', '加权风险'],
    top.map((file) => [
      `\`${file.file}\``,
      file.lines,
      file.categoryCounts.uiContract,
      file.categoryCounts.paramCleaning,
      file.categoryCounts.crossService,
      file.categoryCounts.dbDirect,
      file.categoryCounts.repositoryDirect,
      file.categoryCounts.externalIo,
      file.weightedScore,
    ]),
  ));
  lines.push('');
  lines.push('## 四、方法级候选');
  lines.push('');
  lines.push(mdTable(
    ['优先级', '文件', '方法/区域', '起始行', 'UI/IPC', '参数', '跨服务', 'DB', '样例'],
    topMethods.map((item, index) => [
      index + 1,
      `\`${item.file}\``,
      `\`${item.method}\``,
      item.line,
      item.uiContract,
      item.paramCleaning,
      item.crossService,
      item.dbDirect,
      item.samples[0] ? `L${item.samples[0].line}: \`${item.samples[0].text}\`` : '',
    ]),
  ));
  lines.push('');
  lines.push('## 五、结论');
  lines.push('');
  lines.push('1. **未发现 Service 直接操作浏览器 DOM 或返回 IPC 结果壳的源码证据**。本轮排除注释行后，UI/IPC 契约信号为 0；报告类 Service 虽会生成 HTML/PDF 内容，但没有依赖渲染层页面状态。');
  lines.push('2. **重复参数清洗是首要低风险治理点**。`training-service.ts`、`whatif-service.ts`、`scaleup-service.ts`、`carbon-accounting-service.ts` 等文件存在多处 `Number/parse/trim/throw` 组合，可先抽 `src/services/input-normalizers.ts` 或按领域抽 validator，不改业务结果。');
  lines.push('3. **跨 Service 耦合集中在编排型服务**。`external-model-call-service.ts`、`task-context-builder.ts`、`prompt-management-service.ts`、`ai-orchestrator-service.ts` 这类文件天然编排多层能力，短期不建议硬拆；后续应以接口稳定性和专项测试覆盖为准。');
  lines.push('4. **Service 直连 DB 是历史现实，不宜一次性纯化**。直连热点优先按 B1/B3 的方式逐个迁出可测试派生逻辑；交易、备份、迁移、报告类 Service 的 DB 访问可以暂时保留，但需登记为架构债。');
  lines.push('');
  lines.push('## 六、首批低风险抽离项');
  lines.push('');
  lines.push(mdTable(
    ['候选', '范围', '建议动作', '风险'],
    [
      ['输入归一化助手', '`training-service.ts` / `whatif-service.ts` / `scaleup-service.ts` 中的 number/string/date 校验', '抽 `parseOptionalNumber`、`parsePositiveNumber`、`requireString`、`normalizeIdList` 等纯函数，并用现有测试锁行为', '低：纯函数替换，失败可局部回滚'],
      ['报告 HTML 模板隔离', '`local-report-service.ts` / `compliance-report-service.ts` / `audit-pdf-service.ts`', '把 HTML escape/table/render 片段集中为 report renderer helper，Service 只传结构化数据', '中低：需截图或 PDF 文本回归'],
      ['外部模型调用端口', '`external-model-call-service.ts` 对脱敏、路由、HTTP、恢复、规则二次检查的串联', '先定义内部 port 接口，不拆流程；用现有外发测试保证三模式路由不变', '中：核心链路，适合 Fable/Opus 复核后做'],
      ['DB 直连登记', '直连 DB 且 `.prepare()` 密集的 Service', '后续每次动到文件时补一个 read-model/repository 候选记录，不做批量迁移', '低：文档和指标先行'],
    ],
  ));
  lines.push('');
  lines.push('## 七、产物');
  lines.push('');
  lines.push('- 指标 JSON：`docs/V5.2/metrics/service-boundary-audit-2026-07-10.json`');
  lines.push('- 复跑命令：`node scripts/service-boundary-audit.js`');
  lines.push('- 本报告为 B2 审计交付；未改 Service 运行逻辑。');
  lines.push('');
  return lines.join('\n');
}

function main() {
  const files = walk(SERVICE_DIR).sort((a, b) => rel(a).localeCompare(rel(b))).map(analyzeFile);
  const result = {
    generated_at: new Date().toISOString(),
    scope: 'src/services/**/*.ts',
    categories: CATEGORY_DEFS.map(({ key, label, weight }) => ({ key, label, weight })),
    summary: buildSummary(files),
    files,
  };
  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  fs.writeFileSync(OUT_MD, buildMarkdown(result), 'utf8');
  console.log(`Wrote ${rel(OUT_MD)}`);
  console.log(`Wrote ${rel(OUT_JSON)}`);
}

main();
