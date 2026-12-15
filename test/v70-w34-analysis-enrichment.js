'use strict';

/**
 * V7.0 W3-4 共用底座：后台增强证据「先算好、落库、构建时只读」（方案第 0 节）。
 *
 * 锁定六件事（每条失败信息带原因码，便于指名真因）：
 *   ① v122 迁移：新库建表 / 反向脚本后升级回补 / 同名畸形表使整包回滚且 user_version 不前进；
 *   ② ensure 幂等：同一任务输入第二次调用，提供者 compute 调用次数为 0；
 *   ③ 提供者抛错、超时、超出整体预算：ensure 不抛，只写 SKIPPED + 原因码；
 *   ④ build() 只读当前输入哈希的 READY 行；任务输入变了，旧证据不再进上下文；
 *   ⑤ 出境顶层键白名单：未知顶层块、无投影函数的增强块、占位投影（返回 null）的块全部整键删除；
 *   ⑥ 两次独立「ensure → build → desensitize」（预览与发送同一口径）中增强块逐字节相等，且第二次零重算。
 *
 * 回退反例（不逐个跑，复核时按需回退验证）：
 *   · 删去 desensitization-pipeline 末尾 enforceOutboundTopLevelKeys(result) → W34_UNKNOWN_TOP_LEVEL_REMOVED 转红；
 *   · ensure 去掉「已有 READY/SKIPPED 直接返回」→ W34_ENSURE_IDEMPOTENT 转红（第二次 compute 次数 1）；
 *   · runProvider 去掉 try/catch 或超时竞速 → W34_PROVIDER_THROW_SKIPPED / W34_PROVIDER_TIMEOUT_SKIPPED 转红（ensure 抛出或悬挂）；
 *   · getReadyEnrichments 去掉 input_sha256 条件 → W34_STALE_INPUT_EXCLUDED 转红；
 *   · projectOutboundEnrichmentBlocks 对无投影函数的块放行 → W34_UNPROJECTED_BLOCK_REMOVED 转红。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const SCRATCH = require('node:os').tmpdir();

if (!process.versions.electron) {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'v70-w34-enrichment-'));
  const env = { ...process.env, W34_DIR: dir, TEMP: dir, TMP: dir };
  delete env.NODE_ENV; delete env.ELECTRON_RUN_AS_NODE;
  let code = 1;
  try {
    const result = require('node:child_process').spawnSync(require('electron'), ['--no-sandbox', __filename],
      { cwd: root, env, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    code = result.status ?? 1;
  } finally {
    assert.ok(path.resolve(dir).startsWith(path.resolve(SCRATCH) + path.sep));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  process.exit(code);
}

const { app } = require('electron');
const dir = process.env.W34_DIR;
app.setPath('userData', path.join(dir, 'userData'));

let failed = 0;
let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  try {
    const database = require(path.join(root, 'dist/main/database'));
    const db = database.initDatabase(path.join(dir, 'w34.db'));
    const migrations = require(path.join(root, 'dist/main/db-migrations'));
    const { V122_REVERSE_SQL } = require(path.join(root, 'dist/main/migrations/v122'));
    const BetterSqlite = require('better-sqlite3');

    // ── ① 迁移 ─────────────────────────────────────────────────────────────
    const tableCols = d => d.prepare("SELECT name FROM pragma_table_info('task_analysis_enrichments')").all().map(r => r.name);
    // Only for these disposable VACUUM copies. Resetting user_version alone
    // leaves later DDL (notably v125 triggers and epochs) in a fake v121.
    const restoreV121Fixture = d => d.transaction(() => {
      assert.equal(d.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION);
      for (const { version } of migrations.getMigrationPlan(122).reverse()) {
        const ddl = require(path.join(root, 'dist/main/migrations/v' + version))['V' + version + '_REVERSE_SQL'];
        assert.ok(typeof ddl === 'string' && ddl.trim(), 'Missing fixture reverse SQL for v' + version);
        d.exec(ddl);
      }
      d.exec(V122_REVERSE_SQL);
      assert.deepEqual(tableCols(d), []);
      assert.equal(d.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_definition_epochs'").get(), undefined);
      d.pragma('user_version = 121');
    })();

    await test('v122 新库：表、唯一键与 status 约束就位，user_version=LATEST', () => {
      assert.equal(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION, 'W34_V122_FRESH_VERSION');
      assert.ok(migrations.LATEST_MIGRATION_VERSION >= 122, 'W34_V122_REGISTERED');
      assert.deepEqual(tableCols(db).sort(),
        ['computed_at', 'id', 'input_sha256', 'kind', 'model_version_id', 'payload_json', 'reason_code', 'status', 'task_id'], 'W34_V122_FRESH_COLUMNS');
      assert.throws(() => db.prepare(`INSERT INTO task_analysis_enrichments (task_id,kind,input_sha256,status,reason_code,computed_at)
        VALUES (1,'material_balance',?, 'DONE','X','t')`).run('a'.repeat(64)), /CHECK/, 'W34_V122_STATUS_CHECK');
    });

    await test('v122 反向脚本后从 v121 升级：表被回补、版本回到 LATEST', () => {
      const p = path.join(dir, 'upgrade.db');
      db.exec(`VACUUM INTO '${p.replace(/'/g, "''")}'`);
      const d = new BetterSqlite(p);
      try {
        restoreV121Fixture(d);
        assert.deepEqual(tableCols(d), [], 'W34_V122_REVERSE_DROPS_TABLE');
        migrations.finalizeMigrationBaseline(d);
        assert.equal(d.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION, 'W34_V122_UPGRADE_VERSION');
        assert.ok(tableCols(d).includes('input_sha256'), 'W34_V122_UPGRADE_RESTORES_TABLE');
      } finally { d.close(); }
    });

    await test('v122 遇同名畸形表：整包回滚、user_version 停在 121、畸形表原样保留', () => {
      const p = path.join(dir, 'malformed.db');
      db.exec(`VACUUM INTO '${p.replace(/'/g, "''")}'`);
      const d = new BetterSqlite(p);
      try {
        restoreV121Fixture(d);
        d.exec('CREATE TABLE task_analysis_enrichments (id INTEGER PRIMARY KEY)');
        assert.throws(() => migrations.finalizeMigrationBaseline(d), /v122/, 'W34_V122_FAILURE_ROLLBACK');
        assert.equal(d.pragma('user_version', { simple: true }), 121, 'W34_V122_FAILURE_VERSION_STAYS');
        assert.deepEqual(tableCols(d), ['id'], 'W34_V122_FAILURE_KEEPS_PREEXISTING');
        assert.equal(d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='idx_task_analysis_enrichments_task'").get().n, 0,
          'W34_V122_FAILURE_NO_PARTIAL_INDEX');
      } finally { d.close(); }
    });

    // ── 夹具：一个带工艺指标的任务 ─────────────────────────────────────────
    const fixture = `w34_${Date.now()}`;
    const processCode = `${fixture}_process`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'W34 fixture', 1)`).run(processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,process_code,target_summary)
      VALUES (?, ?, 'current_optimization','manual','draft','normal','W34 fixture',?,'enrichment fixture')`)
      .run(`${fixture}_task`, `${fixture} task`, processCode).lastInsertRowid);
    const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,0)').run(taskId, 'W34A', 'W34区').lastInsertRowid;
    const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,0)')
      .run(taskId, area, 'W34S', 'W34段').lastInsertRowid;
    const unit = db.prepare(`INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,'reactor',0)`)
      .run(taskId, stage, 'W34U', 'W34单元').lastInsertRowid;
    const metricCode = `${fixture}_feed_flow`;
    const metricRowId = db.prepare(`INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit, is_external_send)
      VALUES (?,?,?,?,?,?,?,1)`).run(taskId, stage, unit, metricCode, '进料流量', 123.4567, 't/h').lastInsertRowid;
    db.prepare(`INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
      VALUES (?,?,?,0,1,1)`).run(metricCode, 'process_metric', 'A');

    const { analysisEnrichmentService, computeTaskInputSha256, ENRICHMENT_BLOCK_KEYS } = require(path.join(root, 'dist/services/analysis-enrichment-service'));
    const { processRepository } = require(path.join(root, 'dist/repositories/process-repository'));
    const { taskContextBuilder } = require(path.join(root, 'dist/services/task-context-builder'));
    const { desensitizationPipeline } = require(path.join(root, 'dist/services/desensitization-pipeline'));
    const projection = require(path.join(root, 'dist/services/outbound/context-projection'));
    const { qualifiedLocalModel } = require(path.join(root, 'dist/services/ml-model-eligibility'));
    const rows = () => db.prepare('SELECT kind, status, reason_code, input_sha256, payload_json FROM task_analysis_enrichments WHERE task_id=? ORDER BY kind').all(taskId);

    await test('无提供者注册：ensure 立即返回空报告、不写行，build/desensitize 零回归', async () => {
      assert.deepEqual(analysisEnrichmentService.listProviderKinds(), [], 'W34_NO_PROVIDERS_BY_DEFAULT');
      const report = await analysisEnrichmentService.ensure(taskId);
      assert.deepEqual(report.items, [], 'W34_EMPTY_ENSURE');
      assert.equal(rows().length, 0, 'W34_EMPTY_ENSURE_NO_ROWS');
      const ctx = taskContextBuilder.build(processRepository.getTaskDetail(taskId));
      for (const key of Object.values(ENRICHMENT_BLOCK_KEYS)) assert.ok(!(key in ctx), `W34_NO_BLOCK_WITHOUT_ROWS:${key}`);
    });

    await test('qualifiedLocalModel 桩在 W4-3 之前恒返回 null', () => {
      assert.equal(qualifiedLocalModel(processCode), null, 'W34_QUALIFIED_STUB_NULL');
    });

    // ── ② 幂等 ─────────────────────────────────────────────────────────────
    let computeCalls = 0;
    const unregisterBalance = analysisEnrichmentService.registerProvider({
      kind: 'material_balance',
      applicable: () => true,
      compute: async view => {
        computeCalls++;
        await sleep(5);
        return { status: 'READY', payload: { conclusion: '通过', imbalance_ratio_pct: 1.25, raw_flow_total: 9876.54321, input: view.inputSha256.slice(0, 8) } };
      },
    });
    await test('ensure 幂等：同一输入第二次调用，提供者 compute 调用次数为 0', async () => {
      const first = await analysisEnrichmentService.ensure(taskId);
      assert.equal(computeCalls, 1, 'W34_ENSURE_FIRST_COMPUTES');
      assert.equal(first.items[0].status, 'READY', 'W34_ENSURE_FIRST_READY');
      const before = computeCalls;
      const second = await analysisEnrichmentService.ensure(taskId);
      assert.equal(computeCalls - before, 0, 'W34_ENSURE_IDEMPOTENT');
      assert.equal(second.items[0].cached, true, 'W34_ENSURE_SECOND_CACHED');
      // 并发两路（多模型并行分发）同样只算一次
      db.prepare('DELETE FROM task_analysis_enrichments WHERE task_id=?').run(taskId);
      const c0 = computeCalls;
      await Promise.all([analysisEnrichmentService.ensure(taskId), analysisEnrichmentService.ensure(taskId)]);
      assert.equal(computeCalls - c0, 1, 'W34_ENSURE_CONCURRENT_DEDUP');
      const stored = rows();
      assert.equal(stored.length, 1, 'W34_ENSURE_ONE_ROW');
      assert.equal(stored[0].input_sha256, computeTaskInputSha256(processRepository.getTaskDetail(taskId)), 'W34_ENSURE_ROW_HASH');
    });

    // ── ③ 抛错 / 超时 / 预算 ───────────────────────────────────────────────
    await test('提供者抛错：ensure 不抛，写 SKIPPED(PROVIDER_ERROR)，其它提供者照常', async () => {
      const off = analysisEnrichmentService.registerProvider({
        kind: 'root_cause', applicable: () => true, compute: () => { throw new Error('sidecar exploded'); },
      });
      try {
        const report = await analysisEnrichmentService.ensure(taskId);
        const item = report.items.find(i => i.kind === 'root_cause');
        assert.equal(item.status, 'SKIPPED', 'W34_PROVIDER_THROW_SKIPPED');
        assert.equal(item.reasonCode, 'PROVIDER_ERROR', 'W34_PROVIDER_THROW_REASON');
        assert.equal(rows().find(r => r.kind === 'root_cause').status, 'SKIPPED', 'W34_PROVIDER_THROW_ROW');
        assert.equal(report.items.find(i => i.kind === 'material_balance').status, 'READY', 'W34_OTHER_PROVIDER_UNAFFECTED');
      } finally { off(); }
    });

    await test('提供者超时：ensure 按时返回，写 SKIPPED(TIMEOUT)；超出整体预算写 SKIPPED(BUDGET)', async () => {
      const offTimeout = analysisEnrichmentService.registerProvider({
        kind: 'local_gain', applicable: () => true, timeoutMs: 30, compute: () => new Promise(() => { /* 永不返回 */ }),
      });
      const offBudget = analysisEnrichmentService.registerProvider({
        kind: 'sampling_gap', applicable: () => true, compute: () => new Promise(() => { /* 永不返回 */ }),
      });
      try {
        const started = Date.now();
        const report = await analysisEnrichmentService.ensure(taskId, { budgetMs: 120 });
        assert.ok(Date.now() - started < 2000, `W34_ENSURE_RESPECTS_BUDGET:${Date.now() - started}ms`);
        assert.equal(report.items.find(i => i.kind === 'local_gain').reasonCode, 'TIMEOUT', 'W34_PROVIDER_TIMEOUT_SKIPPED');
        assert.equal(report.items.find(i => i.kind === 'sampling_gap').reasonCode, 'BUDGET', 'W34_PROVIDER_BUDGET_SKIPPED');
        const stored = rows();
        assert.equal(stored.find(r => r.kind === 'local_gain').status, 'SKIPPED', 'W34_TIMEOUT_ROW');
        assert.equal(stored.find(r => r.kind === 'sampling_gap').status, 'SKIPPED', 'W34_BUDGET_ROW');
      } finally { offTimeout(); offBudget(); }
    });

    await test('不适用的提供者写 SKIPPED(NOT_APPLICABLE)，同一输入不再询问', async () => {
      let asked = 0;
      const off = analysisEnrichmentService.registerProvider({
        kind: 'similar_batches', applicable: () => { asked++; return false; }, compute: () => { throw new Error('不应被调用'); },
      });
      try {
        await analysisEnrichmentService.ensure(taskId);
        await analysisEnrichmentService.ensure(taskId);
        assert.equal(asked, 1, 'W34_NOT_APPLICABLE_CACHED');
        assert.equal(rows().find(r => r.kind === 'similar_batches').reason_code, 'NOT_APPLICABLE', 'W34_NOT_APPLICABLE_ROW');
      } finally { off(); }
    });

    // ── ④ build 只读当前输入的 READY 行 ────────────────────────────────────
    await test('build() 把 READY 行装成顶层块；SKIPPED 行不进上下文', () => {
      const ctx = taskContextBuilder.build(processRepository.getTaskDetail(taskId));
      assert.equal(ctx.material_balance_evidence?.conclusion, '通过', 'W34_BUILD_READS_READY');
      for (const key of ['root_cause_chain', 'ml_local_gain', 'ml_sampling_gap', 'similar_batches_summary']) {
        assert.ok(!(key in ctx), `W34_BUILD_SKIPS_NON_READY:${key}`);
      }
    });

    // ── ⑤ 出境顶层键白名单 ─────────────────────────────────────────────────
    await test('未知顶层块、无投影函数的增强块在出境前被整键删除', () => {
      const ctx = taskContextBuilder.build(processRepository.getTaskDetail(taskId));
      ctx.__w34_unknown_probe = { secret_value: 4242.4242 };
      ctx.ml_local_gain = { raw_gain: 7.7777 }; // 增强块但没有注册投影函数
      const out = desensitizationPipeline.desensitize(taskId, ctx);
      assert.ok(!('__w34_unknown_probe' in out), 'W34_UNKNOWN_TOP_LEVEL_REMOVED');
      assert.ok(!('ml_local_gain' in out), 'W34_UNPROJECTED_BLOCK_REMOVED');
      // 占位投影（W3-4 后续子项实现前恒 null）：物料衡算块整块不出境
      assert.ok(!('material_balance_evidence' in out), 'W34_PLACEHOLDER_PROJECTION_DROPS');
      const json = JSON.stringify(out);
      assert.ok(!json.includes('4242.4242') && !json.includes('9876.54321'), 'W34_NO_RAW_VALUE_LEAK');
      // 既有块不受影响
      for (const key of ['task_summary', 'layer3_process_dynamic', 'data_quality']) assert.ok(key in out, `W34_EXISTING_BLOCK_KEPT:${key}`);
    });

    await test('白名单函数本身：列表外键被删并回报，列表内键保留', () => {
      const probe = { task_summary: {}, layer1_static: [], zz_unknown: 1, material_balance_evidence: { a: 1 } };
      const removed = projection.enforceOutboundTopLevelKeys(probe);
      assert.deepEqual(Object.keys(probe).sort(), ['layer1_static', 'material_balance_evidence', 'task_summary'], 'W34_WHITELIST_FUNCTION');
      assert.deepEqual(removed, ['zz_unknown'], 'W34_WHITELIST_REPORTS_REMOVED');
    });

    // ── ⑥ 预览与发送同源 ───────────────────────────────────────────────────
    await test('两次独立 ensure→build→desensitize：增强块逐字节相等，第二次零重算', async () => {
      const off = projection.registerOutboundEnrichmentProjection('material_balance_evidence', block => ({
        conclusion: block.conclusion, imbalance_ratio_pct: block.imbalance_ratio_pct,
      }));
      try {
        const run = async () => {
          await analysisEnrichmentService.ensure(taskId);
          return desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)));
        };
        const c0 = computeCalls;
        const preview = await run();
        const send = await run();
        assert.equal(computeCalls - c0, 0, 'W34_PREVIEW_SEND_NO_RECOMPUTE');
        assert.ok(preview.material_balance_evidence, 'W34_PROJECTED_BLOCK_PRESENT');
        assert.deepEqual(Object.keys(preview.material_balance_evidence).sort(), ['conclusion', 'imbalance_ratio_pct'], 'W34_PROJECTION_APPLIED');
        assert.equal(JSON.stringify(preview.material_balance_evidence), JSON.stringify(send.material_balance_evidence), 'W34_PREVIEW_SEND_BYTE_EQUAL');
        assert.ok(!JSON.stringify(preview).includes('9876.54321'), 'W34_PROJECTION_DROPS_RAW');
      } finally { off(); }
    });

    await test('任务输入变了：旧哈希证据不再进上下文，重新 ensure 才算新值', async () => {
      db.prepare('UPDATE task_process_metric_values SET actual_value=? WHERE id=?').run(130.5, metricRowId);
      const ctx = taskContextBuilder.build(processRepository.getTaskDetail(taskId));
      assert.ok(!('material_balance_evidence' in ctx), 'W34_STALE_INPUT_EXCLUDED');
      const c0 = computeCalls;
      await analysisEnrichmentService.ensure(taskId);
      assert.equal(computeCalls - c0, 1, 'W34_NEW_INPUT_RECOMPUTES');
      const kinds = rows().filter(r => r.kind === 'material_balance');
      assert.equal(kinds.length, 1, 'W34_STALE_ROW_PRUNED');
    });

    unregisterBalance();
    await test('W34_BALANCE_TRANSIENT_RETRY: only retry material balance temporary skips after a persisted backoff on demand', async()=>{
      const {AnalysisEnrichmentService,BALANCE_TRANSIENT_RETRY_MS}=require(path.join(root,'dist/services/analysis-enrichment-service'));
      let clock=Date.now();
      for(const [kind,reason,shouldRetry] of [
        ['material_balance','TIMEOUT',true],['material_balance','BUDGET',true],['material_balance','PROVIDER_ERROR',true],
        ['material_balance','MISSING_MEASUREMENT',false],['root_cause','PROVIDER_ERROR',false],
      ]){
        let ready=false, calls=0;
        const opts={kind,dependencies:()=>({case:kind+reason}),applicable:()=>true,timeoutMs:20,compute:()=>{
          calls++;if(ready)return {status:'READY',payload:{fixture:true}};
          if(reason==='TIMEOUT')return new Promise(()=>{});
          if(reason==='PROVIDER_ERROR')throw Error('fixture temporarily unavailable');
          return {status:'SKIPPED',reasonCode:reason};}};
        const setup=()=>{const svc=new AnalysisEnrichmentService(()=>clock);svc.registerProvider(opts);return svc;};
        const first=await setup().ensure(taskId,reason==='BUDGET'?{budgetMs:0}:{});assert.equal(first.items[0].reasonCode,reason);
        const before=calls;ready=true;clock+=BALANCE_TRANSIENT_RETRY_MS-1;
        const restarted=setup();const inBackoff=await restarted.ensure(taskId);
        assert.equal(inBackoff.items[0].cached,true);assert.equal(calls,before,'restart must not reset cooldown');
        clock+=1;
        const [a,b]=await Promise.all([restarted.ensure(taskId),restarted.ensure(taskId)]);
        assert.equal(a.items[0].status,shouldRetry?'READY':'SKIPPED');assert.equal(b.items[0].status,a.items[0].status);
        assert.equal(calls,before+(shouldRetry?1:0),'no retry loop; concurrent/other/deterministic paths are deduplicated');
        clock+=2*BALANCE_TRANSIENT_RETRY_MS;await restarted.ensure(taskId);
        assert.equal(calls,before+(shouldRetry?1:0),'success stays cached');
      }
    });
    await test('W34_BALANCE_LATE_RESULT: slower prior input cannot replace a newer ready receipt',async()=>{
      const {AnalysisEnrichmentService}=require(path.join(root,'dist/services/analysis-enrichment-service'));
      const svc=new AnalysisEnrichmentService();let revision=1, release, began;
      const pending=new Promise(resolve=>{release=resolve;});const started=new Promise(resolve=>{began=resolve;});
      svc.registerProvider({kind:'material_balance', dependencies:()=>({late:revision}),applicable:()=>true,
        compute:async()=>{const value=revision;if(value===1){began();await pending;}return {status:'READY',payload:{value}};}});
      const old=svc.ensure(taskId);await started;revision=2;const fresh=await svc.ensure(taskId);
      assert.equal(fresh.items[0].status,'READY');release();assert.equal((await old).items[0].reasonCode,'INPUT_CHANGED');
      assert.deepEqual(svc.getReadyEnrichments(taskId)[0].payload,{value:2});
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(path.join(root, 'dist/main/database')).closeDatabase?.(); } catch { /* ignore */ }
    console.log(`[V70-W34-ENRICHMENT] ${total - failed}/${total} 通过`);
    // 本文件 require('electron')：退出码必须硬落，否则 app.quit() 会吞掉失败。
    process.exit(failed ? 1 : 0);
  }
});
