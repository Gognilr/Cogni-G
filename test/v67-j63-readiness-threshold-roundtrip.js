'use strict';
/**
 * TC67-J63-READINESS-THRESHOLD-ROUNDTRIP
 * —— 产品冻结出来的门槛，必须**能被能力门原样读回**。
 *
 * 缺陷背景（2026-09-19 阶段 7 C4 装机实测）：`ml_readiness_configuration` 里
 * `model_qualification` 明明有一行 `active=1`（2026-09-17 冻结），
 * `mlReadinessService.getAll('fcc', 3)` 的 **8 项全部** 仍报
 * `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`，`production_ready` 恒 false。
 *
 * 真因是**同一张表、两个读取方、两套必填契约**：
 *   · 产品唯一的冻结入口 `ml-readiness-config-service`（J40 新建）的
 *     `ReadinessThresholdInput` 里**没有 `min_effective_samples`**；
 *   · 读取方 `ml-readiness-service.normalizeThresholds` 把它列为必填
 *     （`min_effective_samples <= 0` 即 return null，fail-closed）。
 *   · 而 `seed-factory` 会替产品补写这个字段 ⇒ **演示语料里一切正常**，
 *     真客户环境 8 项能力门全瞎。这正是「seed-factory 替产品写的＝死层」那一族。
 *
 * 判据守**能力**不守实现——本门不断言"表里有行"、也不去数 thresholds 有几个键，
 * 而是做**往返**：`freeze()` → `mlReadinessService.get()`，要求缺配置那条 blocker 消失。
 * 将来任何一方再加/改必填项而另一方没跟上，这道门当场红，不必等下一次装机取证。
 *
 * 用法：npx electron --no-sandbox test/v67-j63-readiness-threshold-roundtrip.js
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}
function caught(fn) { try { fn(); return null; } catch (e) { return e; } }

const PROCESS = 'j63_pc';
const TARGETS = ['j63_quality', 'j63_yield'];

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j63-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'j63.db'));
    const db = database.getDatabase();
    db.prepare('INSERT INTO process_defs (process_code,process_name,industry) VALUES (?,?,?)')
      .run(PROCESS, 'J63 Readiness Fixture', 'test');
    const governance = require(path.join(root, 'dist', 'services', 'governance-service')).governanceService;
    const registry = require(path.join(root, 'dist', 'services', 'model-registry-service')).modelRegistryService;
    const readinessConfig = require(path.join(root, 'dist', 'services', 'ml-readiness-config-service')).mlReadinessConfigService;
    const { mlReadinessService } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
    const contract = require(path.join(root, 'dist', 'services', 'capability-gate-contract'));

    // ── 夹具：一个已注册模型 + 一个 ≠ 训练者的验证者 ───────────────────────
    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','admin')",
    ).run(name, name).lastInsertRowid);
    const trainerId = mkUser('j63-trainer');
    const validatorId = mkUser('j63-validator');
    const trainer = { userId: trainerId, name: 'j63-trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'j63-validator', role: 'admin' };

    const snapshot = JSON.stringify({ schema_version: 1, measurements: [
      { sample_id: 1, field_code: 'j63_feed', value_number: 1.1 },
      { sample_id: 1, field_code: 'j63_quality', value_number: 98.1 },
    ] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare(
      'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
      + " VALUES (?,'FEEDBACK','feedback:j63',?,?,'consumed','j63-trainer')",
    ).run(PROCESS, snapshot, sha).lastInsertRowid);
    const paths = { snapshot_path: '/real/ml/version_snapshots/631.json',
      artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/model-631.pkl'] } };
    const metrics = {
      status: Object.fromEntries(TARGETS.map(t => [t, { r2: 0.9, skill_score: 0.5, validation_available: true, validation_mode: 'group_batch' }])),
      version: { version_id: 631, training_run_id: 'j63-run', sample_count: 1, target_count: TARGETS.length,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
    };
    const runId = Number(db.prepare(
      'INSERT INTO model_training_runs'
      + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
      + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)'
      + " VALUES (?,?,'LOCAL_TRAINING','j63-run',?,?,?,?,?,?,'validated',?,'j63-trainer')",
    ).run(
      candidateId, PROCESS,
      JSON.stringify({ feature_field_codes: ['j63_feed'], target_field_codes: TARGETS, model_type: 'xgboost' }),
      snapshot, sha, JSON.stringify(metrics),
      JSON.stringify({ receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha }),
      JSON.stringify(paths), trainerId,
    ).lastInsertRowid);
    const grant = (grantor, granteeId, duty, action, resourceId) => {
      const scope = governance.resolveResourceScope('MODEL_VALIDATION', resourceId);
      governance.grantAccess(grantor, granteeId, duty, { action, resource_type: 'MODEL_VALIDATION', resource_id: resourceId, scope });
    };
    grant(validator, trainerId, 'MODEL_TRAINER', 'CREATE', 'training:' + runId);
    const model = registry.registerCandidate(runId, trainer);
    grant(trainer, validatorId, 'MODEL_VALIDATOR', 'VALIDATE', String(model.id));

    const qualificationOf = () => mlReadinessService.get(
      { process_code: PROCESS, capability: 'model_qualification', model_registry_id: model.id }, db);
    const hasBlocker = (result, code) => (result.quality_blockers || []).some(b => b.code === code);

    // ── ① 冻结之前：必须 fail-closed，且报"还没配"（这个能力**有**冻结入口）──
    const before = qualificationOf();
    check('① 冻结前 fail-closed，且原因码是"还没配"（有入口的能力）', () => {
      assert.strictEqual(before.production_ready, false, '没冻结门槛不得 production_ready');
      assert.ok(hasBlocker(before, 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
        `实际 blockers=${JSON.stringify(before.quality_blockers)}`);
    });

    // ── ② 往返：产品冻结入口写出来的门槛，必须能被能力门原样读回 ────────────
    const baseInput = {
      reason: 'J63 门：往返校验用',
      target_fields: TARGETS,
      min_effective_samples: 1,
      min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1,
      min_operating_domains: 1, min_verified_labels_per_target: 1, max_ood_rate: 0.1,
      engineering_tolerance_by_target: { [TARGETS[0]]: 0.5, [TARGETS[1]]: 0.8 },
    };
    const frozen = readinessConfig.freeze(model.id, baseInput, validator);
    check('② 前置：冻结确实落行且生效（否则往返判据恒真）', () => {
      assert.ok(frozen && frozen.id > 0, '冻结应返回配置行');
      const n = db.prepare('SELECT COUNT(*) n FROM ml_readiness_configuration WHERE model_registry_id=? AND active=1').get(model.id).n;
      assert.strictEqual(n, 1, `active 配置应恰有 1 行，实际 ${n}`);
    });

    const after = qualificationOf();
    check('② **主判据**：冻结之后能力门不得再报"缺冻结配置"——写入方与读取方的契约必须一致', () => {
      assert.ok(!hasBlocker(after, 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
        '冻结成功却读不回来（正是 J63 的形态）。实际 blockers=' + JSON.stringify(after.quality_blockers)
        + '；冻结出的 thresholds=' + JSON.stringify(frozen.thresholds));
      assert.ok(!hasBlocker(after, 'PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE'),
        'model_qualification 是有冻结入口的能力，不得报"没有入口"');
    });
    check('② 读回之后进入的是**真实证据评价**（报的是证据不足，不是配置不见了）', () => {
      assert.strictEqual(after.production_ready, false, '这个夹具库没有生产批次事实，仍须 fail-closed');
      assert.ok((after.next_actions || []).length > 0, '必须给得出下一步');
      assert.ok(!(after.next_actions || []).some(a => a.code === 'CONFIGURE_PRODUCTION_THRESHOLD'),
        '已经冻结过了，不该再让人去冻结');
    });

    // ── ③ 反例：把 min_effective_samples 从已冻结的 thresholds 里拿掉 ────────
    const row = db.prepare('SELECT id, thresholds_json FROM ml_readiness_configuration WHERE model_registry_id=? AND active=1').get(model.id);
    const parsed = JSON.parse(row.thresholds_json);
    check('③ 前置：冻结出的 thresholds 里确实带着 min_effective_samples（反例有的可拿）', () => {
      assert.ok(Number(parsed.min_effective_samples) > 0,
        `冻结出的门槛缺 min_effective_samples：${row.thresholds_json}`);
    });
    delete parsed.min_effective_samples;
    db.prepare('UPDATE ml_readiness_configuration SET thresholds_json=? WHERE id=?').run(JSON.stringify(parsed), row.id);
    const stripped = qualificationOf();
    check('③ 反例：抽掉该字段后必须重新 fail-closed（证明这条往返判据不是恒真）', () => {
      assert.strictEqual(stripped.production_ready, false);
      assert.ok(hasBlocker(stripped, 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
        `抽掉必填项后应回到"缺配置"，实际 ${JSON.stringify(stripped.quality_blockers)}`);
    });
    db.prepare('UPDATE ml_readiness_configuration SET thresholds_json=? WHERE id=?').run(row.thresholds_json, row.id);
    check('③ 还原后往返重新成立（红是注入造成的，不是环境）', () => {
      assert.ok(!hasBlocker(qualificationOf(), 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'));
    });

    // ── ④ 生产充分线不得低于算法可运行下限 ──────────────────────────────────
    const runnableMin = contract.runnableMinimumOf('model_qualification');
    check('④ 前置：契约里查得到该能力的算法可运行下限', () => {
      assert.ok(Number.isFinite(runnableMin) && runnableMin > 0, `实际 ${runnableMin}`);
    });
    const tooLow = caught(() => readinessConfig.freeze(model.id, {
      ...baseInput, reason: '把生产线压到技术下限之下', min_effective_samples: 0,
    }, validator));
    check('④ 反例：min_effective_samples 非正数被拒（不得用 0 把这道门架空）', () => {
      assert.ok(tooLow && /有效证据下限门槛必须是正数|必须是正数/.test(tooLow.message),
        `实际：${tooLow ? tooLow.message : '没有抛错'}`);
    });
    // ⚠ `model_qualification` 的算法可运行下限就是 1，所以"正数且低于下限"这种取值
    //   在整数上根本不存在——照直写会和上面那条 0 的反例**撞成同一条**，是恒真。
    //   要真的逼出这条分支，得让契约里的下限暂时高于 1，再拿一个介于中间的值去冻结。
    //   这同时验的是**能力**：那个比较值必须来自契约，而不是源码里写死的常数。
    const defn = contract.CAPABILITY_GATE_DEFINITIONS.find(d => d.key === 'model_qualification');
    const savedMin = defn.runnableMinimum;
    defn.runnableMinimum = 5;
    const belowRunnable = caught(() => readinessConfig.freeze(model.id, {
      ...baseInput, reason: '低于算法可运行下限', min_effective_samples: 3,
    }, validator));
    defn.runnableMinimum = savedMin;
    check('④ 反例：正数但低于算法可运行下限时被拒，且错误里指名那个下限（比较值来自契约，不是写死的常数）', () => {
      assert.ok(belowRunnable, '应当抛错——否则生产充分线可以低于技术下限');
      assert.ok(/不得低于该能力的算法可运行下限 5/.test(belowRunnable.message),
        `错误必须指名契约里的下限 5，实际：${belowRunnable.message}`);
    });
    check('④ 还原：契约下限已改回（本门不得把契约留在被改过的状态）', () => {
      assert.strictEqual(contract.CAPABILITY_GATE_DEFINITIONS.find(d => d.key === 'model_qualification').runnableMinimum, savedMin);
      const ok = caught(() => readinessConfig.freeze(model.id, {
        ...baseInput, reason: '还原后按原下限应可冻结', min_effective_samples: 1,
      }, validator));
      assert.strictEqual(ok, null, `还原后应能正常冻结，实际：${ok && ok.message}`);
    });

    // ── ⑤ 没有冻结入口的能力，必须报"没有配的地方"，而不是"管理员还没配" ────
    const all = mlReadinessService.getAll(PROCESS, model.id, db);
    check('⑤ 前置：能力门恰好 8 项（候选集形状正确，否则逐项断言失去意义）', () => {
      assert.strictEqual(all.length, 8, `实际 ${all.length} 项`);
    });
    // ⚠ V6.7 J69：8 项**全部**有冻结入口了，"缺门槛"只有一种含义——还没冻。
    //   J63 期间曾分出过 `PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE`（"压根没有配的地方"），
    //   入口补齐后它成了死码并已删除；这里改为钉住它**不得复活**。
    //   冻结覆盖面本身由 `TC67-J69-CAPABILITY-FREEZE-COVERAGE` 逐项守着。
    check('⑤ 已冻结的能力不得再报缺门槛；未冻结的报"还没配"，且不得出现已删除的分型码', () => {
      for (const result of all) {
        const missing = hasBlocker(result, 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING');
        assert.ok(!hasBlocker(result, 'PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE'),
          `${result.capability} 报了已删除的 ENTRY_UNAVAILABLE——8 项都有入口之后它不该再出现`);
        if (result.capability === 'model_qualification') {
          assert.ok(!missing, 'model_qualification 本段已冻结，不该再报缺门槛');
        } else {
          assert.ok(missing, `${result.capability} 未冻结，应 fail-closed 到"还没配"，实际 ${JSON.stringify(result.quality_blockers)}`);
        }
      }
    });
    check('⑤ 未冻结的能力必须给出**指名该能力**的下一步（不得只丢一个原因码）', () => {
      const one = all.find(r => r.capability !== 'model_qualification');
      const action = (one.next_actions || []).find(a => a.code === 'CONFIGURE_PRODUCTION_THRESHOLD');
      assert.ok(action, `缺少 next_action，实际 ${JSON.stringify(one.next_actions)}`);
      // ⚠ `MlReadinessResult` 里**没有** label 字段（它在契约定义上）。
      //   直接写 `one.label` 会得到 undefined，`includes(undefined)` 恒 false——
      //   那样这条就成了"永远红"的假判据，同样不可信。
      const definition = contract.CAPABILITY_GATE_DEFINITIONS.find(d => d.key === one.capability);
      assert.ok(definition && definition.label, `契约里查不到 ${one.capability} 的中文名`);
      assert.ok(action.label.includes(definition.label),
        `下一步应指名是哪个能力的门槛（应含「${definition.label}」），实际：${action.label}`);
    });

    // ── ⑥ IPC 契约必须跟上（服务层收了、通道不收 = 界面照样冻不出正确门槛）──
    const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'model-qualification.ts'), 'utf8');
    const rendererSrc = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    check('⑥ 冻结 IPC 的入参 schema 收 min_effective_samples', () => {
      assert.ok(/min_effective_samples:\s*z\.number\(\)\.int\(\)\.positive\(\)/.test(ipcSrc),
        'FreezeThresholdsSchema 必须收这个必填项，否则界面传不进来');
    });
    check('⑥ 界面模板把它填进去（模板漏了，用户照模板填出来的门槛照样读不回）', () => {
      const hits = (rendererSrc.match(/min_effective_samples/g) || []).length;
      assert.ok(hits >= 2, `模板两个分支（有旧门槛 / 无旧门槛）都要带上，实际命中 ${hits} 处`);
    });

    console.log(`[TC67-J63-READINESS-THRESHOLD-ROUNDTRIP] 通过 ${passed.length} 项`);
    passed.forEach(name => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J63-READINESS-THRESHOLD-ROUNDTRIP] 失败 ${failed.length} 项`);
      failed.forEach(msg => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J63-READINESS-THRESHOLD-ROUNDTRIP] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(failed.length ? 1 : 0);
  }
});
