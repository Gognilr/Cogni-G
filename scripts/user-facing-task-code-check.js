/**
 * 用户文案阶段任务代号门禁。
 *
 * 阶段任务代号可保留在 docs、测试、迁移标签、源码注释和机器字段中；
 * 不得进入 i18n 用户文案或可能透传给用户的中文服务消息。
 * 正式业务/技术代码（P0-P3 脱敏等级、P10/P50/P90、设备位号、Excel
 * 单元格、算法缩写等）不在本门禁的禁止集合中。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const EN_PATH = path.join(ROOT, 'src', 'renderer', 'locales', 'en.js');
const SERVICE_ROOTS = [
  path.join(ROOT, 'src', 'services'),
  path.join(ROOT, 'src', 'main', 'ipc')
];
// 迁移已按版本拆到 src/main/migrations/vNNN.ts：抛错文案随之分散，只扫 db-migrations.ts
// 会让这道门形同虚设（它扫的是"会直接展示给用户的迁移异常"，而异常正在那些模块里）。
const MIGRATION_PATHS = [
  path.join(ROOT, 'src', 'main', 'db-migrations.ts'),
  ...(fs.existsSync(path.join(ROOT, 'src', 'main', 'migrations'))
    ? fs.readdirSync(path.join(ROOT, 'src', 'main', 'migrations'))
      .filter(name => name.endsWith('.ts'))
      .map(name => path.join(ROOT, 'src', 'main', 'migrations', name))
    : []),
];

const FORBIDDEN_CODE_RE = /(^|[^A-Za-z0-9_])(?:H1|H4|G2|G4|G6|G7|F2|K2|K4|M2|M3|Q2|L3|P0-D3|P0-D4|P6-2|P6-6|P6-8)(?=$|[^A-Za-z0-9_])/;
const UI_ALLOWLIST = new Set([
  // 六层上下文中的 L1-L6 是正式产品结构，不是阶段任务编号。
  'L3-工艺动态'
]);

function collectFiles(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) collectFiles(full, out);
    else if (/\.(ts|js)$/.test(name)) out.push(full);
  }
  return out;
}

function loadDictionary() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(EN_PATH, 'utf8'), sandbox);
  return sandbox.window.__I18N_EN || {};
}

function stringLiterals(line) {
  const values = [];
  const re = /(['"`])((?:\\.|(?!\1).)*)\1/g;
  let match;
  while ((match = re.exec(line)) !== null) values.push(match[2]);
  return values;
}

function scanServiceFile(file, hits) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    if (/\b(?:log|console)\.(?:debug|info|warn|error)\b/.test(line)) continue;
    for (const value of stringLiterals(line)) {
      if (!/[一-龥]/.test(value) || !FORBIDDEN_CODE_RE.test(value)) continue;
      hits.push(`${path.relative(ROOT, file)}:${index + 1} "${value.slice(0, 100)}"`);
    }
  }
}

function main() {
  const hits = [];
  const dict = loadDictionary();
  for (const key of Object.keys(dict)) {
    if (!UI_ALLOWLIST.has(key) && FORBIDDEN_CODE_RE.test(key)) {
      hits.push(`src/renderer/locales/en.js [i18n] "${key}"`);
    }
  }

  const serviceFiles = SERVICE_ROOTS.flatMap(root => collectFiles(root, []));
  serviceFiles.forEach(file => scanServiceFile(file, hits));

  // 迁移标签需要保留版本溯源，只检查会直接展示的迁移异常。
  for (const migrationPath of MIGRATION_PATHS) {
    fs.readFileSync(migrationPath, 'utf8').split(/\r?\n/).forEach((line, index) => {
      if (!/throw new (?:MigrationError|Error)\b/.test(line)) return;
      for (const value of stringLiterals(line)) {
        if (/[一-龥]/.test(value) && FORBIDDEN_CODE_RE.test(value)) {
          hits.push(`${path.relative(ROOT, migrationPath)}:${index + 1} "${value.slice(0, 100)}"`);
        }
      }
    });
  }

  console.log('===== 用户文案阶段任务代号门禁 =====');
  if (hits.length) {
    hits.forEach(hit => console.error('  [禁止] ' + hit));
    console.error(`✗ 发现 ${hits.length} 处面向用户的阶段任务代号，请改用稳定业务术语。`);
    process.exit(1);
  }
  console.log('✓ 未发现面向用户的阶段任务代号');
}

main();
