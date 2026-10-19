'use strict';

// N3 field-test package verification. This script lives outside the repository.
// Default mode only reads the package. Launch requires the explicit --launch-first-run flag.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const repo = 'E:/GitHub/Cogni-G';
const scratch = 'E:/CogniG-scratch/v69-fieldtest-after-review-20261019-package';
const unpacked = path.join(scratch, 'win-unpacked');
const resources = path.join(unpacked, 'resources');
const asarPath = path.join(resources, 'app.asar');
const staging = 'E:/CogniG-scratch/v69-fieldtest-20261019-staging';
const launchRequested = process.argv.includes('--launch-first-run');
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const runRoot = path.join(scratch, `first-run-${runId}`);
const userData = path.join(runRoot, 'userData');
const tempDir = path.join(runRoot, 'temp');
const evidencePath = path.join(scratch, launchRequested ? `n3-package-verification-${runId}.json` : 'n3-package-verification-static.json');
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
const inside = (parent, child) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
};
const walkFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : entry.isFile() ? [full] : [];
  });
};
const fail = (message) => { throw new Error(message); };

function compareTree(label, expectedDir, actualDir) {
  if (!fs.existsSync(expectedDir)) fail(`${label}: 缺少基准目录 ${expectedDir}`);
  if (!fs.existsSync(actualDir)) fail(`${label}: 缺少目标目录 ${actualDir}`);
  const expected = new Map(walkFiles(expectedDir).map((f) => [path.relative(expectedDir, f).replace(/\\/g, '/'), f]));
  const actual = new Map(walkFiles(actualDir).map((f) => [path.relative(actualDir, f).replace(/\\/g, '/'), f]));
  const missing = [...expected.keys()].filter((key) => !actual.has(key));
  const extra = [...actual.keys()].filter((key) => !expected.has(key));
  const mismatched = [];
  for (const [key, from] of expected) {
    if (!actual.has(key)) continue;
    const left = sha256(fs.readFileSync(from));
    const right = sha256(fs.readFileSync(actual.get(key)));
    if (left !== right) mismatched.push({ file: key, expected: left, actual: right });
  }
  if (missing.length || extra.length || mismatched.length) {
    fail(`${label}: 文件树不一致 ${JSON.stringify({ missing, extra, mismatched: mismatched.slice(0, 20) })}`);
  }
  return { files: expected.size, sha256Tree: sha256(Buffer.from([...expected.keys()].sort().map((key) => `${key}\0${sha256(fs.readFileSync(expected.get(key)))}`).join('\n'))) };
}

async function main() {
  const report = {
    task: 'N3 field-test unpacked package re-verification',
    mode: launchRequested ? 'static+first-run' : 'static-only',
    generatedAt: new Date().toISOString(),
    paths: { repo, unpacked, asarPath, staging, userData, evidencePath },
    checks: {},
  };
  if (!fs.existsSync(unpacked)) fail(`尚未有待验收的解包目录：${unpacked}`);
  if (!fs.existsSync(asarPath)) fail(`缺少 app.asar：${asarPath}`);
  const exe = path.join(unpacked, 'CogniG.exe');
  if (!fs.existsSync(exe)) fail(`缺少打包应用可执行文件：${exe}`);

  const asar = require(path.join(repo, 'node_modules/@electron/asar'));
  const archivePaths = new Map(asar.listPackage(asarPath).map((p) => [p.replace(/^[\\/]+/, '').replace(/\\/g, '/'), p.slice(1)]));
  const packedHash = (rel) => {
    if (!archivePaths.has(rel)) fail(`app.asar缺少必需文件 ${rel}`);
    return sha256(asar.extractFile(asarPath, archivePaths.get(rel)));
  };
  const compareAppTree = (label, sourceDir, prefix, exclude = () => false) => {
    const files = walkFiles(sourceDir).filter((f) => !exclude(path.relative(sourceDir, f).replace(/\\/g, '/')));
    const absent = [];
    const changed = [];
    for (const file of files) {
      const relLocal = path.relative(sourceDir, file).replace(/\\/g, '/');
      const relAsar = `${prefix}/${relLocal}`;
      if (!archivePaths.has(relAsar)) { absent.push(relAsar); continue; }
      const sourceHash = sha256(fs.readFileSync(file));
      const bundleHash = packedHash(relAsar);
      if (sourceHash !== bundleHash) changed.push({ file: relAsar, workspace: sourceHash, package: bundleHash });
    }
    if (absent.length || changed.length) fail(`${label}: app.asar与工作区不一致 ${JSON.stringify({ counts: { absent: absent.length, changed: changed.length }, absentSample: absent.slice(0, 20), changedSample: changed.slice(0, 20) })}`);
    return { files: files.length, result: 'MATCH' };
  };
  report.checks.dist = compareAppTree('dist runtime', path.join(repo, 'dist'), 'dist', (rel) => rel.startsWith('tools/') || rel.endsWith('.d.ts') || rel.endsWith('.d.ts.map'));
  report.checks.renderer = compareAppTree('renderer runtime', path.join(repo, 'src/renderer'), 'src/renderer');
  const requiredRuntime = ['dist/main/index.js', 'dist/main/ipc/historian.js', 'dist/main/preload.js', 'dist/services/historian-import-service.js', 'dist/services/historian-field-read-service.js', 'dist/services/authorized-historian-reader.js', 'dist/services/historian-compact-observation-writer.js', 'dist/services/file-adapters/csv-rows.js', 'dist/services/file-adapters/long-table-evidence.js', 'dist/main/migrations/v119.js'];
  report.checks.requiredRuntime = requiredRuntime.map((file) => ({ file, sha256: packedHash(file) }));

  const sourceFiles = [
    'src/main/ipc/historian.ts',
    'src/main/preload.ts',
    'src/services/historian-import-service.ts',
    'src/services/historian-field-read-service.ts',
    'src/services/authorized-historian-reader.ts',
    'src/services/historian-compact-observation-writer.ts',
    'src/services/file-adapters/csv-rows.ts',
    'src/services/file-adapters/long-table-evidence.ts',
    'src/main/migrations/v119.ts',
    'src/renderer/pages/data-gateway/operator-import-panel.js',
    'src/renderer/pages/page-data-gateway.js',
    'src/renderer/pages/page-settings.js',
  ];
  report.checks.sourceAnchors = sourceFiles.map((rel) => {
    const full = path.join(repo, rel);
    if (!fs.existsSync(full)) fail(`缺少N3/F0-F4或v119源码锚点 ${rel}`);
    return { file: rel, sha256: sha256(fs.readFileSync(full)) };
  });

  const sidecarSource = path.join(repo, 'ml/dist/ml_server');
  const sidecarStaged = path.join(staging, 'ml_server');
  const sidecarPacked = path.join(resources, 'cognig-ml-release/ml_server');
  report.checks.sidecar = {
    staged: compareTree('staging sidecar', sidecarSource, sidecarStaged),
    packaged: compareTree('packaged sidecar', sidecarSource, sidecarPacked),
  };
  const stagedModelsDir = path.join(staging, 'ml_models');
  if (!fs.existsSync(stagedModelsDir) || !fs.statSync(stagedModelsDir).isDirectory()) fail('staging必须包含空ml_models目录');
  const stagedModelFiles = walkFiles(stagedModelsDir);
  if (stagedModelFiles.length) fail('staging不可含随包模型文件，发现 ' + stagedModelFiles.length);
  report.checks.stagingModels = { directoryPresent: true, files: 0 };
  const modelDir = path.join(resources, 'cognig-ml-release/ml_models');
  const modelDirPresent = fs.existsSync(modelDir) && fs.statSync(modelDir).isDirectory();
  const modelFiles = modelDirPresent ? walkFiles(modelDir) : [];
  if (modelFiles.length) fail('R14要求包内无随包模型；发现 ' + modelFiles.length + ' 个文件：' + modelFiles.slice(0, 10).join(', '));
  report.checks.mlModels = { directoryPresent: modelDirPresent, files: 0, emptyState: modelDirPresent ? 'present-empty' : 'omitted-empty-directory' };

  const seedDir = path.join(resources, 'seed-db');
  const dbResources = walkFiles(resources).filter((f) => /\.db(?:-(?:wal|shm))?$/i.test(f));
  if (fs.existsSync(seedDir) || dbResources.length) fail(`N3空库包不应包含seed-db/数据库文件：${JSON.stringify({ seedDirExists: fs.existsSync(seedDir), dbResources })}`);
  report.checks.seedDb = { seedDirPresent: false, databaseFiles: 0 };

  const autoConfig = path.join(resources, 'auto-config.json');
  if (fs.existsSync(autoConfig)) {
    const text = fs.readFileSync(autoConfig, 'utf8');
    if (/data[_-]?dir|data-location/i.test(text)) fail(`包内auto-config.json包含数据目录配置，首启隔离不安全：${autoConfig}`);
    report.checks.autoConfig = { present: true, containsDataLocation: false, sha256: sha256(fs.readFileSync(autoConfig)) };
  } else report.checks.autoConfig = { present: false };

  if (launchRequested) {
    if (fs.existsSync(userData) && fs.readdirSync(userData).length) fail(`首启userData非空，拒绝覆盖：${userData}`);
    if (!inside(scratch, unpacked) || !inside(scratch, userData) || !inside(scratch, tempDir)) fail('包、userData或TEMP路径越出指定scratch根目录');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(tempDir, { recursive: true });
    const playwright = require(path.join(repo, 'node_modules/playwright'));
    const env = {};
    for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'COMPUTERNAME', 'USERNAME', 'OS', 'PROCESSOR_ARCHITECTURE']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    env.TEMP = tempDir;
    env.TMP = tempDir;
    delete env.NODE_ENV;
    delete env.ELECTRON_RUN_AS_NODE;
    const dbPath = path.join(userData, 'chemical-decision.db');
    let app;
    try {
      app = await playwright._electron.launch({
        executablePath: exe,
        args: [`--user-data-dir=${userData}`, '--no-sandbox'],
        cwd: unpacked,
        env,
        timeout: 120000,
      });
      const actualUserData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      if (path.resolve(actualUserData).toLowerCase() !== path.resolve(userData).toLowerCase()) fail(`Electron实际userData不符：${actualUserData}`);
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded', { timeout: 120000 });
      await win.waitForFunction(() => { const f = document.getElementById('authInitForm'); return f && getComputedStyle(f).display !== 'none'; }, undefined, { timeout: 60000 });
      const ui = await win.evaluate(() => ({ title: document.title, bodyText: (document.body?.innerText || '').slice(0, 500), readyState: document.readyState }));
      if (!ui.title || !ui.bodyText || ui.readyState !== 'complete') fail(`首屏未加载完成：${JSON.stringify(ui)}`);
      const screenshot = path.join(runRoot, 'n3-first-run-empty-userdata.png');
      await win.screenshot({ path: screenshot, fullPage: true });
      const dbCreated = fs.existsSync(dbPath);
      if (dbCreated && !inside(userData, dbPath)) fail(`数据库路径越出隔离userData：${dbPath}`);
      report.checks.firstRun = {
        result: 'UI_LOADED',
        pid: app.process().pid,
        actualUserData,
        expectedUserData: userData,
        databasePath: dbPath,
        databaseCreated: dbCreated,
        title: ui.title,
        bodyText: ui.bodyText,
        note: '未在UI提交管理员初始化；未注入许可证/模型/API密钥；退出只关闭Playwright持有的实例。',
      };
    } finally {
      if (app) await app.close().catch(() => {});
    }
    if (fs.existsSync(dbPath)) {
      const Database = require(path.join(repo, "node_modules/better-sqlite3"));
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      try {
        db.pragma("query_only = ON");
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
        const count = (table) => tables.includes(table) ? db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n : null;
        const activeRuntime = tables.includes("system_runtime_profiles") ? db.prepare("SELECT mode FROM system_runtime_profiles WHERE is_active=1").all().map((r) => r.mode) : [];
        const userKindCounts = tables.includes("users") && db.prepare("PRAGMA table_info(users)").all().some((c) => c.name === "account_kind")
          ? db.prepare("SELECT account_kind, COUNT(*) AS n FROM users GROUP BY account_kind").all()
          : [];
        const humanUserCount = userKindCounts.filter((r) => r.account_kind === "human").reduce((n, r) => n + r.n, 0);
        const systemUserCount = userKindCounts.filter((r) => r.account_kind === "system").reduce((n, r) => n + r.n, 0);
        report.checks.firstRun.databaseReadOnly = {
          activeRuntimeModes: activeRuntime,
          counts: Object.fromEntries(["users", "historian_import_batches", "historian_observations", "steady_state_windows", "analysis_tasks"].map((name) => [name, count(name)])),
          humanUserCount, systemUserCount, userAccountKinds: userKindCounts,
          tablesPresent: tables.length,
        };
        if (activeRuntime.length !== 1 || activeRuntime[0] !== 'PRODUCTION') fail('首启持久模式不为PRODUCTION');
        if (humanUserCount !== 0 || systemUserCount !== 1) fail('首启账号结构不符合空库');
        for (const key of ['historian_import_batches', 'historian_observations', 'steady_state_windows', 'analysis_tasks']) { if (count(key) !== 0) fail('首启业务数据不为空：' + key); }
      } finally {
        db.close();
      }
    } else {
      fail('首启未创建隔离数据库');
    }
  } else {
    report.checks.firstRun = { result: 'NOT_RUN', instruction: '包建成后用 --launch-first-run 才启动隔离首启实例' };
  }
  fs.writeFileSync(evidencePath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ result: 'PASS', evidencePath, mode: report.mode, checks: report.checks }, null, 2));
}

main().catch((error) => {
  console.error(`[N3_FIELDTEST_VERIFY_FAIL] ${error && error.stack || error}`);
  process.exitCode = 1;
});








