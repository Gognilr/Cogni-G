#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REPO_DIR = path.join(ROOT, 'src', 'repositories');
const OUT_MD = path.join(ROOT, 'docs', 'V5.2', 'Repository业务逻辑审计.md');
const OUT_JSON = path.join(ROOT, 'docs', 'V5.2', 'metrics', 'repository-boundary-audit-2026-07-10.json');

const CATEGORY_DEFS = [
  {
    key: 'service',
    label: '应上移 Service',
    weight: 3,
    patterns: [
      /Math\./, /reduce\(/, /similarity/i, /distance/i, /score/i, /risk/i, /feature_vector/i,
      /archiveTask|cloneTask|generate|auto/i, /new Date\(\)/, /uuid|randomUUID|uuidv4/,
      /JSON\.stringify\(\{/, /JSON\.parse/, /cascade|状态|归档|复活/,
    ],
  },
  {
    key: 'constraint',
    label: '应下沉 DB 约束或显式服务规则',
    weight: 2,
    patterns: [
      /throw new Error/, /非法|必须|不允许|不能为空|重复|冲突/, /isValid|VALID_|ALLOWED_|whitelist/i,
      /SELECT 1|EXISTS/, /ON CONFLICT/, /UNIQUE/i, /enabled\s*=\s*0/,
    ],
  },
  {
    key: 'sql',
    label: '可保留 SQL 组装',
    weight: 0,
    patterns: [
      /conditions\.push|whereClause|placeholders|sets\.push|fields\.push|ORDER BY|LIMIT \?|OFFSET \?/,
      /db\.transaction|prepare\(/,
    ],
  },
  {
    key: 'security',
    label: '疑似权限/安全语义',
    weight: 3,
    patterns: [
      /role|permission|is_active|admin|external_send_allowed|confidential|restore_whitelist/i,
      /hash|prev_hash|entry_hash|signature|fingerprint/i,
    ],
  },
];

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function listRepoFiles() {
  return fs.readdirSync(REPO_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join(REPO_DIR, name))
    .sort((a, b) => a.localeCompare(b));
}

function matchCategories(line) {
  const keys = [];
  for (const def of CATEGORY_DEFS) {
    if (def.patterns.some((re) => re.test(line))) keys.push(def.key);
  }
  return keys;
}

function methodNameFromLine(line) {
  const m = line.match(/^\s{2}(?:async\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
  return m ? m[1] : null;
}

function analyzeFile(file) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const text = readText(file);
  const lines = text.split('\n');
  const imports = lines.filter((line) => line.startsWith('import '));
  const crossLayerImports = imports.filter((line) => /from ['"]\.\.\/services|from ['"]\.\.\/main|from ['"]electron/.test(line));
  const samples = [];
  const categoryCounts = Object.fromEntries(CATEGORY_DEFS.map((def) => [def.key, 0]));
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
      totalSignals: 0,
      service: 0,
      constraint: 0,
      sql: 0,
      security: 0,
      samples: [],
    };
    stat.totalSignals += keys.reduce((sum, key) => {
      const def = CATEGORY_DEFS.find((item) => item.key === key);
      return sum + (def ? def.weight : 0);
    }, 0);
    for (const key of keys) stat[key] += 1;
    if (stat.samples.length < 3 && keys.some((key) => key !== 'sql')) {
      stat.samples.push({
        line: index + 1,
        categories: keys,
        text: line.trim().slice(0, 180),
      });
    }
    methodStats.set(currentMethod, stat);
    if (samples.length < 12 && keys.some((key) => key !== 'sql')) {
      samples.push({
        line: index + 1,
        method: currentMethod,
        categories: keys,
        text: line.trim().slice(0, 180),
      });
    }
  });

  const hotMethods = [...methodStats.values()]
    .filter((item) => item.method !== '(top-level)' && item.totalSignals > 0)
    .sort((a, b) => b.totalSignals - a.totalSignals || b.service - a.service)
    .slice(0, 8);

  const weightedScore = categoryCounts.service * 3 + categoryCounts.security * 3 + categoryCounts.constraint * 2;
  return {
    file: rel,
    lines: lines.length,
    prepareCount: (text.match(/\.prepare\(/g) || []).length,
    transactionCount: (text.match(/\.transaction\(/g) || []).length,
    crossLayerImports,
    categoryCounts,
    weightedScore,
    hotMethods,
    samples,
  };
}

function topRows(items, n) {
  return items.slice().sort((a, b) => b.weightedScore - a.weightedScore || b.lines - a.lines).slice(0, n);
}

function mdTable(headers, rows) {
  const head = `| ${headers.join(' |')} |`;
  const sep = `| ${headers.map(() => '---').join(' |')} |`;
  const body = rows.map((row) => `| ${row.join(' |')} |`);
  return [head, sep, ...body].join('\n');
}

function buildMarkdown(result) {
  const topFiles = topRows(result.files, 12);
  const serviceTop = result.files
    .flatMap((file) => file.hotMethods.map((method) => ({ file: file.file, ...method })))
    .sort((a, b) => b.totalSignals - a.totalSignals)
    .slice(0, 15);
  const total = result.summary;
  const lines = [];
  lines.push('# Repository 业务逻辑审计');
  lines.push('');
  lines.push(`生成时间：${result.generated_at}`);
  lines.push('');
  lines.push('## 一、审计口径');
  lines.push('');
  lines.push('本轮只审计 `src/repositories/*.ts`。Repository 允许保留 SQL 组装、事务边界、行到对象的轻量映射；不应长期承载业务计算、状态机、派生特征、权限语义和跨表规则决策。');
  lines.push('');
  lines.push(mdTable(
    ['分类', '判定', '处置'],
    [
      ['可保留 SQL 组装', '`conditions.push` / `placeholders` / `prepare()` / 分页排序 / 事务', '可留在 Repository，但动态列名必须继续白名单'],
      ['应上移 Service', '`Math.*`、相似度、派生特征、归档/克隆状态语义、UUID/业务单号生成、JSON 快照拼装', '迁到 Service 或 read-model，Repository 只收已经确定的数据'],
      ['应下沉 DB 约束或显式服务规则', '`throw new Error`、枚举合法性、重复/冲突探测、`ON CONFLICT` 业务语义', '稳定唯一性进 DB；复杂规则进 Service，Repository 返回约束错误'],
      ['疑似权限/安全语义', '`role`、`admin`、`external_send_allowed`、hash 链、防篡改等', '安全边界不能只靠 Repository；需 IPC/Service 双层明确'],
    ],
  ));
  lines.push('');
  lines.push('## 二、全局数字');
  lines.push('');
  lines.push(mdTable(
    ['指标', '数量'],
    [
      ['Repository 文件', String(total.file_count)],
      ['总行数', String(total.line_count)],
      ['`.prepare()` 调用', String(total.prepare_count)],
      ['事务块', String(total.transaction_count)],
      ['应上移 Service 信号', String(total.service_signals)],
      ['应下沉约束信号', String(total.constraint_signals)],
      ['安全语义信号', String(total.security_signals)],
      ['跨层 import 命中', String(total.cross_layer_imports)],
    ],
  ));
  lines.push('');
  lines.push('## 三、热点文件排序');
  lines.push('');
  lines.push(mdTable(
    ['文件', '行数', 'prepare', 'Service 信号', '约束信号', '安全信号', '加权风险'],
    topFiles.map((file) => [
      `\`${file.file}\``,
      String(file.lines),
      String(file.prepareCount),
      String(file.categoryCounts.service),
      String(file.categoryCounts.constraint),
      String(file.categoryCounts.security),
      String(file.weightedScore),
    ]),
  ));
  lines.push('');
  lines.push('## 四、方法级首批候选');
  lines.push('');
  lines.push(mdTable(
    ['优先级', '文件', '方法', '起始行', 'Service', '约束', '安全', '样例'],
    serviceTop.map((item, index) => [
      String(index + 1),
      `\`${item.file}\``,
      `\`${item.method}\``,
      String(item.line),
      String(item.service),
      String(item.constraint),
      String(item.security),
      item.samples[0] ? `L${item.samples[0].line}: \`${item.samples[0].text.replace(/\|/g, '\\|')}\`` : '',
    ]),
  ));
  lines.push('');
  lines.push('## 五、结论与 B3 建议');
  lines.push('');
  lines.push('1. `task-repository.ts` 是业务逻辑最重的 Repository：任务编号、状态时间戳、归档快照、级联删除、相似历史案例、训练特征组装都在同一文件内。收益最大，但一次性迁移风险偏高。');
  lines.push('2. `audit-repository.ts` 同时承担 hash 链、防篡改校验、字段分级经济机密阻断、策略模板激活规则。这里有安全语义，后续要与 I3/C 波次一起复核，不能作为低风险首刀。');
  lines.push('3. `rule-repository.ts` 的自动规则生成、fingerprint 去重、案例复盘默认值属于明显业务派生，适合后续迁到 `rule-service`。');
  lines.push('4. B3 首刀建议选 `golden-batch-repository.ts` 或 `prompt-template-repository.ts`。两者文件小、通道窄、可测性强；其中 `golden-batch` 的字段展示/差值派生更像 read-model，适合把派生部分迁到 service，Repository 保留三表取值。');
  lines.push('');
  lines.push('## 六、产物');
  lines.push('');
  lines.push(`- JSON 明细：\`${path.relative(path.dirname(OUT_MD), OUT_JSON).replace(/\\/g, '/')}\``);
  lines.push(`- 生成脚本：\`../../scripts/repository-boundary-audit.js\``);
  lines.push('');
  return lines.join('\n');
}

function main() {
  const files = listRepoFiles().map(analyzeFile);
  const summary = {
    file_count: files.length,
    line_count: files.reduce((sum, file) => sum + file.lines, 0),
    prepare_count: files.reduce((sum, file) => sum + file.prepareCount, 0),
    transaction_count: files.reduce((sum, file) => sum + file.transactionCount, 0),
    service_signals: files.reduce((sum, file) => sum + file.categoryCounts.service, 0),
    constraint_signals: files.reduce((sum, file) => sum + file.categoryCounts.constraint, 0),
    security_signals: files.reduce((sum, file) => sum + file.categoryCounts.security, 0),
    cross_layer_imports: files.reduce((sum, file) => sum + file.crossLayerImports.length, 0),
  };
  const result = {
    generated_at: new Date().toISOString(),
    scope: 'src/repositories/*.ts',
    summary,
    files,
  };
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(result, null, 2) + '\n', 'utf8');
  fs.writeFileSync(OUT_MD, buildMarkdown(result), 'utf8');
  console.log(`Wrote ${path.relative(ROOT, OUT_MD)}`);
  console.log(`Wrote ${path.relative(ROOT, OUT_JSON)}`);
  console.log(JSON.stringify(summary, null, 2));
}

main();
