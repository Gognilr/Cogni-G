'use strict';
/**
 * TC67-J69-CAPABILITY-FREEZE-COVERAGE
 * —— 契约说要配的生产门槛，产品里必须**真的配得出来**。
 *
 * 缺陷背景（2026-09-19 修 J63 时照出来的相邻问题）：8 项能力门的
 * `productionThresholdSource` 全是 `PROCESS_MODEL_CAPABILITY_CONFIGURATION`（契约说都要配），
 * 而 `mlReadinessConfigService` 的 `CAPABILITY` 写死 `'model_qualification'`——
 * **另外 7 项没有任何地方能冻结**，`production_ready` 结构性恒 false。
 * 而 `seed-factory` 会替全部 8 项补写配置 ⇒ 演示语料里一切正常（又一次「seed-factory 替产品写的＝死层」）。
 *
 * 真因不是"少写了个参数"：读取方 `normalizeThresholds` 对**所有**能力一律要求
 * `target_fields` 非空、`min_verified_labels_per_target > 0`、`max_ood_rate ∈ [0,1]`，
 * 而"逐目标已核验标签"与"模型 OOD 率"对 `clustering` / `dag` / `corpus_export` 没有语义。
 * 修法是把维度声明进契约（`productionDimensions`），读写两侧按同一份声明分化。
 *
 * 判据守**能力**：
 *   ① 契约里声明要配的能力 === 产品冻结入口支持的能力（两侧集合相等，不是"至少有一个"）；
 *   ② 8 项**逐个**走真实冻结入口，冻完必须能被能力门原样读回（往返，不是"表里有行"）；
 *   ③ 维度分化**不是放宽**：声明要某一维的能力，缺该维仍 fail-closed；
 *      不要某一维的能力，写了它一样 fail-closed（契约与配置不一致时宁可不放行）。
 *
 * 用法：npx electron --no-sandbox test/v67-j69-capability-freeze-coverage.js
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

const PROCESS = 'j69_pc';
const TARGETS = ['j69_quality', 'j69_yield'];

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j69-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'j69.db'));
    const db = database.getDatabase();
    db.prepare('INSERT INTO process_defs (process_code,process_name,industry) VALUES (?,?,?)')
      .run(PROCESS, 'J69 Capability Fixture', 'test');
    const governance = require(path.join(root, 'dist', 'services', 'governance-service')).governanceService;
    const registry = require(path.join(root, 'dist', 'services', 'model-registry-service')).modelRegistryService;
    const readinessConfig = require(path.join(root, 'dist', 'services', 'ml-readiness-config-service')).mlReadinessConfigService;
    const { mlReadinessService } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
    const contract = require(path.join(root, 'dist', 'services', 'capability-gate-contract'));

    // ── 夹具：已注册模型 + 一个 ≠ 训练者的验证者 ───────────────────────────
    const mkUser = (name) => Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','admin')",
    ).run(name, name).lastInsertRowid);
    const trainerId = mkUser('j69-trainer');
    const validatorId = mkUser('j69-validator');
    const trainer = { userId: trainerId, name: 'j69-trainer', role: 'admin' };
    const validator = { userId: validatorId, name: 'j69-validator', role: 'admin' };
    const snapshot = JSON.stringify({ schema_version: 1, measurements: [
      { sample_id: 1, field_code: 'j69_feed', value_number: 1.1 },
    ] });
    const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
    const candidateId = Number(db.prepare(
      'INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)'
      + " VALUES (?,'FEEDBACK','feedback:j69',?,?,'consumed','j69-trainer')",
    ).run(PROCESS, snapshot, sha).lastInsertRowid);
    const paths = { snapshot_path: '/real/ml/version_snapshots/691.json',
      artifact_paths: { model_meta: '/real/ml/model_meta.json', scaler: '/real/ml/scaler.pkl', models: ['/real/ml/model-691.pkl'] } };
    const metrics = {
      status: Object.fromEntries(TARGETS.map(t => [t, { r2: 0.9, skill_score: 0.5, validation_available: true, validation_mode: 'group_batch' }])),
      version: { version_id: 691, training_run_id: 'j69-run', sample_count: 1, target_count: TARGETS.length,
        snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths },
    };
    const runId = Number(db.prepare(
      'INSERT INTO model_training_runs'
      + ' (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,'
      + '  training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)'
      + " VALUES (?,?,'LOCAL_TRAINING','j69-run',?,?,?,?,?,?,'validated',?,'j69-trainer')",
    ).run(
      candidateId, PROCESS,
      JSON.stringify({ feature_field_codes: ['j69_feed'], target_field_codes: TARGETS, model_type: 'xgboost' }),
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

    const gateOf = (capability) => mlReadinessService.get(
      { process_code: PROCESS, capability, model_registry_id: model.id }, db);
    const hasBlocker = (result, code) => (result.quality_blockers || []).some(b => b.code === code);
    const MISSING = 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING';

    // ── ① 契约声明要配的能力 === 冻结入口支持的能力 ─────────────────────────
    const declared = contract.CAPABILITY_GATE_DEFINITIONS
      .filter(d => d.productionThresholdSource === 'PROCESS_MODEL_CAPABILITY_CONFIGURATION')
      .map(d => d.key).sort();
    check('① 前置：契约里确实声明了要配生产门槛的能力（候选集非空）', () => {
      assert.strictEqual(declared.length, 8, `应为 8 项，实际 ${declared.length}：${JSON.stringify(declared)}`);
    });
    check('① **主判据**：契约声明要配的能力集合 === FREEZABLE_CAPABILITIES（不是"至少有一个"）', () => {
      assert.deepStrictEqual([...contract.FREEZABLE_CAPABILITIES].sort(), declared,
        '契约说要配、产品没地方配 ⇒ 那几项的 production_ready 结构性恒 false。'
        + `实际可冻：${JSON.stringify([...contract.FREEZABLE_CAPABILITIES].sort())}`);
    });
    check('① 每个能力都有维度声明（缺声明时服务层必须 fail-closed，不能当成"都不要"）', () => {
      for (const key of declared) {
        const dims = contract.productionDimensionsOf(key);
        assert.ok(dims && typeof dims.perTargetLabels === 'boolean' && typeof dims.oodRate === 'boolean',
          `${key} 缺 productionDimensions：${JSON.stringify(dims)}`);
      }
    });

    /** 按该能力声明的维度拼一组合法门槛。 */
    const inputFor = (key, overrides) => {
      const dims = contract.productionDimensionsOf(key);
      const base = {
        reason: `J69 门：${key} 往返校验`,
        min_effective_samples: Math.max(1, contract.runnableMinimumOf(key) || 1),
        min_independent_batches: 1, min_time_span_days: 1,
        min_raw_material_domains: 1, min_operating_domains: 1,
      };
      if (dims.perTargetLabels) {
        base.target_fields = TARGETS;
        base.min_verified_labels_per_target = 1;
        base.engineering_tolerance_by_target = { [TARGETS[0]]: 0.5, [TARGETS[1]]: 0.8 };
      }
      if (dims.oodRate) base.max_ood_rate = 0.1;
      return Object.assign(base, overrides || {});
    };

    // ── ② 8 项逐个往返 ─────────────────────────────────────────────────────
    check('② 前置：冻结之前 8 项全部 fail-closed 到"缺冻结配置"', () => {
      for (const key of declared) {
        const before = gateOf(key);
        assert.strictEqual(before.production_ready, false, `${key} 没冻门槛却 production_ready`);
        assert.ok(hasBlocker(before, MISSING), `${key} 实际 blockers=${JSON.stringify(before.quality_blockers)}`);
      }
    });
    const frozenOk = [];
    for (const key of declared) {
      const err = caught(() => readinessConfig.freeze(model.id, inputFor(key), validator, key));
      if (!err) frozenOk.push(key);
      check(`② 冻结走通：${key}`, () => {
        assert.strictEqual(err, null, `冻结失败：${err && err.message}`);
      });
    }
    check('② **主判据**：8 项冻完之后，全部不再报"缺冻结配置"（写入方与读取方契约一致）', () => {
      const stillMissing = declared.filter(key => hasBlocker(gateOf(key), MISSING));
      assert.deepStrictEqual(stillMissing, [],
        `这些能力冻结成功却读不回来：${JSON.stringify(stillMissing)}`);
    });
    check('② 读回之后进的是真实证据评价（报的是证据不足，不是配置不见了）', () => {
      for (const key of declared) {
        const after = gateOf(key);
        assert.ok(!(after.next_actions || []).some(a => a.code === 'CONFIGURE_PRODUCTION_THRESHOLD'),
          `${key} 已冻结却仍让人去冻结`);
      }
    });
    check('② 冻结全程留痕（每次一条 FROZEN）', () => {
      const n = db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_code='ML_READINESS_THRESHOLDS_FROZEN'").get().n;
      assert.strictEqual(n, frozenOk.length, `审计 ${n} 条 ≠ 成功冻结 ${frozenOk.length} 次`);
    });

    // ── ③ 维度分化不是放宽 ─────────────────────────────────────────────────
    const needLabels = declared.filter(k => contract.productionDimensionsOf(k).perTargetLabels);
    const noLabels = declared.filter(k => !contract.productionDimensionsOf(k).perTargetLabels);
    check('③ 前置：两类能力都非空（否则下面两条反例各自恒真）', () => {
      assert.ok(needLabels.length > 0 && noLabels.length > 0,
        `需要逐目标标签 ${JSON.stringify(needLabels)}；不需要 ${JSON.stringify(noLabels)}`);
    });
    check('③ 反例：声明要逐目标标签的能力，缺 target_fields 必须被拒（该维判定一字未改）', () => {
      const key = needLabels[0];
      const err = caught(() => readinessConfig.freeze(model.id, inputFor(key, { target_fields: [] }), validator, key));
      assert.ok(err && /至少为一个目标字段声明门槛/.test(err.message), `实际：${err && err.message}`);
    });
    check('③ 反例：不要这一维的能力，传了 target_fields 一样被拒（契约与输入不一致 ⇒ 不放行）', () => {
      const key = noLabels[0];
      const err = caught(() => readinessConfig.freeze(model.id, inputFor(key, { target_fields: TARGETS }), validator, key));
      assert.ok(err && /不按目标字段逐一判定/.test(err.message), `实际：${err && err.message}`);
    });
    const noOod = declared.filter(k => !contract.productionDimensionsOf(k).oodRate);
    check('③ 反例：不判 OOD 的能力，冻了 max_ood_rate 一样被拒', () => {
      assert.ok(noOod.length > 0, '没有"不判 OOD"的能力，本条会恒真');
      const err = caught(() => readinessConfig.freeze(model.id, inputFor(noOod[0], { max_ood_rate: 0.1 }), validator, noOod[0]));
      assert.ok(err && /不判 OOD 率/.test(err.message), `实际：${err && err.message}`);
    });
    check('③ 反例：五维共有项缺一仍 fail-closed（min_effective_samples 抽掉后读不回来）', () => {
      const key = noLabels[0];
      const row = db.prepare(`SELECT id, thresholds_json FROM ml_readiness_configuration
        WHERE model_registry_id=? AND capability=? AND active=1`).get(model.id, key);
      assert.ok(row, `${key} 应已有生效配置`);
      const parsed = JSON.parse(row.thresholds_json);
      assert.ok(Number(parsed.min_effective_samples) > 0, '前置：该字段本来就在（否则反例无的可抽）');
      delete parsed.min_effective_samples;
      db.prepare('UPDATE ml_readiness_configuration SET thresholds_json=? WHERE id=?').run(JSON.stringify(parsed), row.id);
      const stripped = gateOf(key);
      db.prepare('UPDATE ml_readiness_configuration SET thresholds_json=? WHERE id=?').run(row.thresholds_json, row.id);
      assert.ok(hasBlocker(stripped, MISSING), `抽掉必填项后应回到"缺配置"，实际 ${JSON.stringify(stripped.quality_blockers)}`);
      assert.ok(!hasBlocker(gateOf(key), MISSING), '还原后应恢复（证明红是注入造成的）');
    });
    check('③ 不判 OOD 的能力不得再报 OOD_EVIDENCE_MISSING（否则等于换个码继续钉死）', () => {
      for (const key of noOod) {
        const result = gateOf(key);
        assert.ok(!hasBlocker(result, 'OOD_EVIDENCE_MISSING'),
          `${key} 不判 OOD 却报 OOD_EVIDENCE_MISSING：${JSON.stringify(result.quality_blockers)}`);
      }
    });

    // ── ④ 通道与界面必须跟上（服务层能冻、界面冻不了 = 死层又往外挪一层）──
    const ipcSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'model-qualification.ts'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const dashSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');
    const mlSrc = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    check('④ IPC 收 capability，且合法值取自契约（不在通道层另抄一份能力清单）', () => {
      assert.ok(/capability: z\.string\(\)\.refine\(value => CAPABILITY_KEYS\.has/.test(ipcSrc),
        '冻结 schema 必须收 capability');
      assert.ok(/CAPABILITY_KEYS = new Set<string>\(CAPABILITY_GATE_DEFINITIONS\.map/.test(ipcSrc),
        '合法能力键必须从契约派生');
    });
    check('④ preload 桥透传 capability', () => {
      assert.ok(/activeThresholds: \(modelId: number, capability\?: string\)/.test(preloadSrc));
    });
    check('④ 渲染层给得出**就地**冻结入口（不是把人指向别的页再自己找）', () => {
      assert.ok(dashSrc.includes("gwAction('dash.freezeCapabilityThreshold'"), '能力卡必须带冻结按钮');
      assert.ok(dashSrc.includes("'dash.freezeCapabilityThreshold':"), '必须注册对应 action');
      assert.ok(/window\.mlFreezeThresholds\(active\.id, capabilityKey/.test(dashSrc), '必须把能力键传下去');
      assert.ok(/window\.mlFreezeThresholds = async function\(modelId, capability, capDimensions, capRunnableMinimum\)/.test(mlSrc),
        '冻结表单必须按能力 + 维度 + 该能力的算法可运行下限生成');
    });
    check('④ 渲染层不得自己抄一份维度表（抄一份就是"两处各写各的"的起点）', () => {
      assert.ok(!/CAPABILITY_PRODUCTION_DIMENSIONS/.test(mlSrc + dashSrc),
        '维度必须由服务端下发的能力项带来，不能在渲染层硬编码');
    });
    // ── ⑤ 模板必须**可提交**：给空数组等于让用户照着填也过不去 ─────────────
    check('⑤ 服务层给得出该模型声明的训练目标（模板预填的事实来源）', () => {
      assert.ok(typeof readinessConfig.declaredTargets === 'function', '缺少 declaredTargets');
      assert.deepStrictEqual(readinessConfig.declaredTargets(model.id).sort(), [...TARGETS].sort(),
        '必须如实返回训练收据里声明的目标');
      assert.deepStrictEqual(readinessConfig.declaredTargets(999999), [], '不存在的模型应回空数组而不是抛错');
    });
    check('⑤ 该通道已桥到界面（服务在、界面够不着 = 死层又往外挪一层）', () => {
      assert.ok(/modelQualification:declaredTargets/.test(ipcSrc), 'IPC 必须注册');
      assert.ok(/declaredTargets: \(modelId: number\)/.test(preloadSrc), 'preload 必须桥出');
      assert.ok(/window\.api\.modelQualification\.declaredTargets/.test(mlSrc), '冻结表单必须真的调用它');
    });
    check('⑤ 无旧门槛时模板用声明目标预填，而不是空数组', () => {
      assert.ok(/tpl\.target_fields = thresholds \? \(thresholds\.target_fields \|\| \[\]\) : declaredTargets;/.test(mlSrc),
        'target_fields 必须预填 declaredTargets');
      assert.ok(/for \(var ti = 0; ti < declaredTargets\.length; ti \+= 1\) tol\[declaredTargets\[ti\]\] = 1;/.test(mlSrc),
        'engineering_tolerance_by_target 也要逐目标预填——空对象同样会被服务端拒');
    });
    // ⚠ 这条是本门此前**没守住界面**的地方：门自己的 `inputFor` 用的是
    //   `runnableMinimumOf(key)`（正确值），而界面模板写死 1 ⇒ 门全绿、用户照模板填却被拒
    //   （`ml_train` 的下限是 5）。门用对值不等于产品用对值——判据必须落到产品那一侧。
    check('⑤ 模板的 min_effective_samples 取自该能力的算法可运行下限，不是写死的常数', () => {
      assert.ok(/Math\.max\(1, Number\(capRunnableMinimum\) \|\| 1\)/.test(mlSrc),
        '默认值必须来自能力的 runnableMinimum');
      assert.ok(!/tpl\.min_effective_samples = thresholds \? thresholds\.min_effective_samples : 1;/.test(mlSrc),
        '不得退回写死 1');
      assert.ok(/window\.mlFreezeThresholds\(active\.id, capabilityKey, item\.productionDimensions \|\| null, item\.runnableMinimum\)/.test(dashSrc),
        '驾驶舱必须把该能力的 runnableMinimum 传下去');
    });
    check('⑤ **等价于"照模板填能过"**：用模板会产出的那组值逐个能力冻结，必须全部成功', () => {
      // 模板产出 = { min_effective_samples: runnableMinimum, target_fields: declaredTargets, … }
      const declaredForModel = readinessConfig.declaredTargets(model.id);
      const failures = [];
      for (const key of declared) {
        const dims = contract.productionDimensionsOf(key);
        const tpl = {
          reason: `J69 门：模板等价值冻结 ${key}`,
          min_effective_samples: Math.max(1, contract.runnableMinimumOf(key) || 1),
          min_independent_batches: 3, min_time_span_days: 14,
          min_raw_material_domains: 1, min_operating_domains: 1,
        };
        if (dims.perTargetLabels) {
          tpl.target_fields = declaredForModel;
          tpl.min_verified_labels_per_target = 30;
          tpl.engineering_tolerance_by_target = Object.fromEntries(declaredForModel.map(t => [t, 1]));
        }
        if (dims.oodRate) tpl.max_ood_rate = 0.1;
        const err = caught(() => readinessConfig.freeze(model.id, tpl, validator, key));
        if (err) failures.push(`${key}: ${err.message}`);
      }
      assert.deepStrictEqual(failures, [],
        '照界面模板的默认值填写必须能冻结成功，否则用户会撞上"照着填也过不去"');
    });
    check('⑤ 反例：真给空目标时，阻断必须**指名可选目标**（不能只说"必须至少一个"）', () => {
      const key = needLabels[0];
      const err = caught(() => readinessConfig.freeze(model.id, inputFor(key, { target_fields: [] }), validator, key));
      assert.ok(err, '应当抛错');
      for (const target of TARGETS) {
        assert.ok(err.message.includes(target),
          `阻断原因里必须列出可选目标 ${target}，否则用户不知道去哪补。实际：${err.message}`);
      }
    });

    console.log(`[TC67-J69-CAPABILITY-FREEZE-COVERAGE] 通过 ${passed.length} 项`);
    passed.forEach(name => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J69-CAPABILITY-FREEZE-COVERAGE] 失败 ${failed.length} 项`);
      failed.forEach(msg => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J69-CAPABILITY-FREEZE-COVERAGE] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(failed.length ? 1 : 0);
  }
});
