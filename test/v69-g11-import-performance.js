'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const scratchRoot = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g11-performance-resource-20261018');
fs.mkdirSync(scratchRoot, { recursive: true });
const root = path.resolve(__dirname, '..');
const isElectron = Boolean(process.versions.electron);
if (!isElectron) {
  const dir = fs.mkdtempSync(path.join(scratchRoot, 'run-'));
  const childEnv = { ...process.env, TEMP: dir, TMP: dir, G11_PERF_RUN_DIR: dir };
  delete childEnv.NODE_ENV;
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const electronPath = require('electron');
  const child = spawnSync(electronPath, ['--no-sandbox', __filename], { env: childEnv, encoding: 'utf8', windowsHide: true });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  let exitCode = child.error ? 1 : (child.status ?? 1);
  const resolvedRoot = path.resolve(scratchRoot);
  const resolvedDir = path.resolve(dir);
  if (!resolvedDir.toLowerCase().startsWith(`${resolvedRoot.toLowerCase()}${path.sep}`)) {
    process.stderr.write(`G11_PERF_RUN_DIR_OUTSIDE_SCRATCH:${resolvedDir}\n`);
    exitCode = 1;
  } else {
    try { fs.rmSync(resolvedDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
    catch (error) { process.stderr.write(`G11_PERF_RUN_CLEANUP_FAILED:${error.message}\n`); exitCode = 1; }
  }
  process.exitCode = exitCode;
} else {
  const dir = path.resolve(process.env.G11_PERF_RUN_DIR || '');
  const resolvedRoot = path.resolve(scratchRoot);
  if (!dir.startsWith(`${resolvedRoot}${path.sep}`)) throw new Error(`G11_PERF_RUN_DIR_OUTSIDE_SCRATCH:${dir}`);
  process.env.TEMP = dir;
  process.env.TMP = dir;
  const { app } = require('electron');
  app.setPath('userData', path.join(dir, 'userData'));
const mutation = process.env.G11_PERF_MUTATION;
if (mutation === 'first_write_rebuild' || mutation === 'first_write_rebuild_first_per_field') {
  const originalLoader = Module._extensions['.js'];
  const writerPath = path.resolve(root, 'dist/services/historian-compact-observation-writer.js');
  Module._extensions['.js'] = (loadedModule, filename) => {
    if (path.resolve(filename) !== writerPath) return originalLoader(loadedModule, filename);
    let source = fs.readFileSync(filename, 'utf8');
    const anchor = `            sql.insertSource.run(fieldId, sampledSecond, batchId);\n            result.created++;\n            result.sourcesAdded++;\n            continue;`;
    // `first_write_rebuild_first_per_field` preserves the earlier partial mutation receipt;
    // `first_write_rebuild` removes the fast path for every fresh key.
    const rebuild = mutation === 'first_write_rebuild'
      ? '            rebuildObservation(db, key); // G11 full fast-path mutation'
      : '            if (result.created === 0) rebuildObservation(db, key); // G11 partial fast-path mutation';
    const replacement = `            sql.insertSource.run(fieldId, sampledSecond, batchId);\n${rebuild}\n            result.created++;\n            result.sourcesAdded++;\n            continue;`;
    assert.ok(source.includes(anchor), 'G11_PERF_MUTATION_ANCHOR_MISSING');
    loadedModule._compile(source.replace(anchor, replacement), filename);
  };
} else if (mutation) {
  throw new Error(`G11_PERF_UNKNOWN_MUTATION:${mutation}`);
}
app.whenReady().then(async () => {
  const database = require(path.join(root, 'dist/main/database'));
  let exitCode = 0;
  try {
    const db = database.initDatabase(path.join(dir, 'gate.db'));
    let candidateRebuildAllCalls = 0;
    const originalPrepare = db.prepare.bind(db);
    db.prepare = (sql, ...args) => {
      const statement = originalPrepare(sql, ...args);
      if (!String(sql).includes('SELECT c.batch_id,c.candidate_value FROM historian_observation_contributions c')) return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (property === 'all') return (...allArgs) => { candidateRebuildAllCalls += 1; return target.all(...allArgs); };
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };
    const packs = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packs.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const service = require(path.join(root, 'dist/services/historian-import-service')).historianImportService;
    service.upsertMapping({ tag_name: 'TI-G11.PV', field_code: 'fcc_feed_preheat_temp' });
    service.upsertMapping({ tag_name: 'PI-G11.PV', field_code: 'fcc_stab_pressure' });
    const lines = ['time,tag,value'];
    const base = Date.UTC(2026, 2, 1);
    for (let i = 0; i < 50000; i++) {
      const time = new Date(base + i * 60000).toISOString().slice(0, 19);
      lines.push(`${time},TI-G11.PV,${100 + i % 50}`, `${time},PI-G11.PV,${2 + i % 30 / 100}`);
    }
    const filePath = path.join(dir, '100k.csv');
    fs.writeFileSync(filePath, lines.join('\n'));
    const started = performance.now();
    const report = await service.importFile({ filePath, layout: 'long', processCode: 'fcc', operatorName: 'G11 performance gate' });
    const elapsed = Math.round(performance.now() - started);
    console.log(`G11_IMPORT_100K_MS=${elapsed}`);
    assert.equal(report.insertedSamples, 100000);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions WHERE batch_id=?').get(report.batchId).n, 100000);
    console.log(`G11_FIRST_WRITE_CANDIDATE_REBUILD_ALL_CALLS=${candidateRebuildAllCalls}`);
    assert.equal(candidateRebuildAllCalls, 0, 'G11_FIRST_WRITE_AVOIDS_CANDIDATE_REBUILD_QUERIES');
    assert.ok(elapsed < 30000, `G11_IMPORT_100K_UNDER_30S: ${elapsed}ms must be below 30000ms`);
    console.log('[V69-G11-PERFORMANCE] 100k rows, 100k contributions, zero first-write candidate rebuild queries, and under 30s passed');
  } catch (error) {
    console.error('FAIL G11_IMPORT_PERFORMANCE', error.stack || error);
    exitCode = 1;
  } finally {
    try { database.closeDatabase(); }
    catch (error) { console.error('FAIL G11_DATABASE_CLOSE', error.stack || error); exitCode = 1; }
  }
  app.exit(exitCode);
}).catch(error => { console.error(error); app.exit(1); });
}
