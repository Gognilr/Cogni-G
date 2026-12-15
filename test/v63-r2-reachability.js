'use strict';

/**
 * V6.3 R2 TC63-REACHABILITY：真实 Electron 窗口旅程。
 *
 * 本门不替代 R1 IPC E2E，也不把 renderer 内部函数当作用户行为：
 *   1. 首次安装并登录真实窗口；
 *   2. 通过主进程当前数据库连接植入最小、受权、VALID 夹具；
 *   3. 真实选择授权任务/批次，确认详情不出现手工操作；另在夹具内挂载原控件，点击启动与刷新；
 *   4. 在主进程后台制造 RUNNING，重新进入页面后点击取消，再点击失败/取消重试。
 *
 * 夹具只存在于临时 userData，ML 预测替身只在本测试的主进程内注入；
 * 所有实际动作仍从 Chromium DOM 事件经 preload → IPC → service 完成。
 */
const assert = require('assert');
const { fillInitFormAndSubmit } = require('./helpers/ui-first-login');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'R2 UI 管理员', username: 'r2uiadmin', password: 'R2Ui@12345' };
const NOW = '2026-08-06T00:00:00.000Z';
const sha = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

/**
 * V6.7 D2 升级：等待流水线状态。
 *
 * 原写法等的是「面板文本里出现 COMPLETED / CANCELLED」——那是**裸英文枚举**，
 * 等于把"页面必须显示机器码"写进了门。本轮把流水线状态接进人语注册表
 * （src/renderer/human-labels.js）后它必然超时，而超时的根因恰恰是**修好了**。
 *
 * 判据改成两条，都比原来强：
 *   ① 机器真相：window._decisionPipelineUi[taskId].state.status === 期望值
 *      （这本来就是紧随其后那条 assert 的判据，等待条件与断言口径统一）；
 *   ② 人语上屏：面板文本必须出现注册表给出的中文标签，且**不得**出现裸英文枚举。
 * 于是这道门从"守某个英文串还在"变成"守状态正确 + 人语到位"。
 */
async function waitPipelineStatus(win, expected, timeout = 30000) {
  // 等待条件必须**同时**满足"机器真相已更新"与"DOM 已重绘"：
  // 只等状态对象会早于重绘返回（实测在重试那一步取到的徽标还停在上一次的「已取消」），
  // 只等文本又会退回原来那种"守某个英文串"的写法。两条一起等，才既同步得准又守得住人语。
  await win.waitForFunction(
    (want) => {
      const ui = window._decisionPipelineUi && window._decisionPipelineUi[window._currentDecisionTaskId];
      if (!ui || !ui.state || ui.state.status !== want) return false;
      const label = window.HumanLabels ? window.HumanLabels.enumLabel('runState', want) : null;
      const tag = document.querySelector('#decisionPipelineStatusTag');
      return !!(label && tag && tag.textContent.includes(label));
    },
    expected,
    { timeout },
  );
  const view = await win.evaluate((want) => ({
    label: window.HumanLabels ? window.HumanLabels.enumLabel('runState', want) : null,
    // 判据定位到**状态徽标本身**，不拿整个面板做包含判断：面板里还有 O2/O3/O5 的
    // 技术 reason_codes（如 CANCELLED_BY_USER），那是给专家看的诊断码、另一个命题，
    // 不能因为它含有同样的词就把状态人语这条断言判红（本轮实测踩过）。
    tag: document.querySelector('#decisionPipelineStatusTag')?.textContent || '',
  }), expected);
  assert(view.label && view.label !== expected,
    `状态 ${expected} 必须在人语注册表里有中文名（实测拿到「${view.label}」）`);
  assert(view.tag.includes(view.label),
    `流水线状态徽标必须显示人语「${view.label}」（实测徽标文本：「${view.tag}」）`);
  assert(!view.tag.includes(expected),
    `流水线状态徽标不得再出现裸英文枚举 ${expected}（实测徽标文本：「${view.tag}」）`);
}


function makeRequest(manifestId, modelId, idempotencyKey, supersedesRunId = null) {
  return {
    manifest_id: manifestId,
    idempotency_key: idempotencyKey,
    intent: { goal: '在安全边界内验证 R2 UI 可达旅程', preferred_strategy: 'BALANCED' },
    candidates: [{
      contract: 'decision_candidate_envelope.v1',
      candidate_id: `r2-ui-${idempotencyKey}`,
      source: 'GPBO',
      snapshot_id: 'renderer-fake-snapshot',
      process_code: 'RENDERER-FAKE-PC',
      model_registry_id: modelId,
      feature_schema_sha256: sha('r2-ui-features'),
      constraint_set_sha256: sha('r2-ui-constraints'),
      variables: [{ field_code: 'MV_TEMP', from_value: 486, to_value: 490, unit: 'C', max_step: 10, max_rate: 10 }],
      predicted_outcomes: { MV_TEMP: { point: 490, lower: 480, upper: 500, unit: 'C' } },
      ood: 'IN_DOMAIN',
      cvar: 0.1,
      cvar_status: 'CALIBRATED',
      objective_values: { MV_TEMP: 490 },
      random_seed: 7,
    }],
    objective_senses: { MV_TEMP: 'maximize' },
    ...(supersedesRunId ? { supersedes_run_id: supersedesRunId } : {}),
  };
}

async function seedFixture(app) {
  return app.evaluate(({ app: electronApp }, args) => {
    const req = process.mainModule.require.bind(process.mainModule);
    const sha = value => req('crypto').createHash('sha256').update(String(value)).digest('hex');
    const dbModule = req(req('path').join(args.root, 'dist', 'main', 'database'));
    const db = dbModule.getDatabase();
    const { governanceService } = req(req('path').join(args.root, 'dist', 'services', 'governance-service'));
    const { mlBridgeService } = req(req('path').join(args.root, 'dist', 'services', 'ml-bridge-service'));
    // V6.8 S3-2（S3-b）：v109 起库里先有系统账号，首位真人管理员不再恒为 id=1——按用户名取真实 id。
    const adminId = db.prepare('SELECT id FROM users WHERE username=?').get(args.adminUsername).id;
    const actor = { userId: adminId, name: args.actorName, role: 'admin' };
    const taskCode = 'R2-UI-TASK';
    const batchId = 'r2-ui-batch';
    const snapshotId = 'r2-ui-snapshot';
    const now = args.now;

    const ids = db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO production_batches
        (id,process_code,batch_type,batch_no,start_time,end_time,status,plant_code,created_by_user_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        batchId, 'needle_coke', 'process', 'R2-UI-001', now, now, 'confirmed', 'R2-UI-PLANT', 1, now, now,
      );
      let task = db.prepare('SELECT id FROM analysis_tasks WHERE task_code=?').get(taskCode);
      if (!task) {
        const result = db.prepare(`INSERT INTO analysis_tasks
          (task_code,task_name,task_type,task_source,linked_batch_code,plant_code,shift_code,
           operator_name,creator_name,creator_user_id,responsible_user_id,executor_user_id,
           confidentiality_level,outbound_permission,task_status,target_summary,review_status,
           feedback_status,is_archived,analysis_completed_at,process_code,production_batch_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          taskCode, 'R2 UI 可达测试任务', 'process_optimization', 'r2_reachability_fixture', batchId,
          'R2-UI-PLANT', 'A', args.actorName, args.actorName, 1, 1, 1, 'internal', 0,
          'awaiting_expert_decision', '验证真实决策流水线页面旅程', 'review_completed', 'pending', 0, now, 'needle_coke', batchId,
        );
        task = { id: Number(result.lastInsertRowid) };
      }
      const taskId = Number(task.id);
      db.prepare(`INSERT OR REPLACE INTO production_evidence_snapshots
        (id,task_id,batch_id,process_code,evidence_status,data_grade,model_status,ood_status,rule_status,
         safety_status,economic_status,evidence_json,snapshot_status,snapshot_sha256,
         evidence_window_start,evidence_window_end,evidence_timezone,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        snapshotId, taskId, batchId, 'needle_coke', 'QUALIFIED', 'A', 'QUALIFIED', 'IN_DOMAIN',
        'corroborated', 'WITHIN', 'ACTUAL_COMPLETE',
        JSON.stringify({ dims: { mv: 'MV_ACTIONABLE', physicsCheckPassed: true } }), 'VALID', sha('r2-ui-snapshot'),
        now, now, 'UTC', now,
      );

      const training = db.prepare(`INSERT OR IGNORE INTO model_training_runs
        (process_code,source_type,source_reference,training_run_id,dataset_snapshot_json,dataset_sha256,
         training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at)
        VALUES ('needle_coke','LOCAL_TRAINING','r2-ui-fixture','r2-ui-training','{}',?,'{}','{}','{}','validated',1,?,?)`)
        .run(sha('r2-ui-dataset'), args.actorName, now);
      const trainingId = Number((db.prepare("SELECT id FROM model_training_runs WHERE training_run_id='r2-ui-training'").get() || {}).id || training.lastInsertRowid);
      db.prepare(`INSERT OR IGNORE INTO ml_model_registry
        (model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,
         training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,created_at)
        VALUES ('r2-ui-model','needle_coke',?,'r2-ui-training',?,?, '{}','{}','{}','active',1,?,?)`)
        .run(trainingId, sha('r2-ui-dataset'), sha('r2-ui-model-evidence'), args.actorName, now);
      const modelId = Number(db.prepare("SELECT id FROM ml_model_registry WHERE model_version='r2-ui-model'").get().id);
      // O1 的 GPBO 编译要求工艺存在明确的 MV 白名单、单位、量纲和安全范围。
      db.prepare(`INSERT OR REPLACE INTO field_dictionary
        (field_code,field_name,process_code,field_category,data_type,unit,standard_field_type,
         safe_range_min,safe_range_max,max_step_change,variable_role,is_manipulable)
        VALUES ('MV_TEMP','R2 可调温度','needle_coke','process','number','C','temperature',0,1000,10,'MV',1)`).run();
      db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
        (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id)
        VALUES ('temperature',0,0,0,1,0,'r2-ui')`).run();

      // whatif_snapshot manifests are entity-scoped through whatif_runs; the
      // entity-access guard rejects a manifest whose entity_id has no matching
      // whatif run, even for the admin fixture actor.
      let whatif = db.prepare('SELECT id FROM whatif_runs WHERE task_id=? LIMIT 1').get(taskId);
      if (!whatif) {
        const result = db.prepare(`INSERT INTO whatif_runs
          (task_id,overrides_json,result_json,created_at)
          VALUES (?, '{}', '{}', ?)`)
          .run(taskId, now);
        whatif = { id: Number(result.lastInsertRowid) };
      }
      const whatifId = Number(whatif.id);

      const manifest = db.prepare(`INSERT INTO decision_run_manifests
        (entity_type,entity_id,task_id,evidence_snapshot_id,input_snapshot_sha256,model_version,model_pool_sha256,
         graph_sha256,rule_set_sha256,unit_set_sha256,algorithm_version,settings_json,manifest_sha256,created_at)
        VALUES ('whatif_snapshot',?,?,?,?,?,?,?,?,?,'r2-ui-algorithm','{}',?,?)`).run(
        whatifId, taskId, snapshotId, sha('r2-ui-input'), 'r2-ui-model', sha('r2-ui-pool'), sha('r2-ui-graph'),
        sha('r2-ui-rules'), sha('r2-ui-units'), sha('r2-ui-manifest'), now,
      );
      const manifestId = Number(manifest.lastInsertRowid);
      db.prepare(`INSERT OR REPLACE INTO ml_prediction_results
        (task_id,prediction_json,shap_json,anomaly_flags_json,model_version,computed_at)
        VALUES (?,?,?,?,?,?)`).run(
        taskId,
        JSON.stringify({ predictions: [{ field_code: 'MV_TEMP', field_name: 'R2 可调温度', current_value: 486, predicted_value: 490, lower: 480, upper: 500, unit: 'C' }] }),
        '{}', '{}', 'r2-ui-model', now,
      );
      return { taskId, manifestId, modelId };
    })();

    const scope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(ids.manifestId));
    try {
      governanceService.grantAccess(actor, adminId, 'ANALYST', {
        action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(ids.manifestId), scope,
      });
    } catch (error) {
      if (!String(error && error.message || error).includes('已存在')) throw error;
    }
    mlBridgeService.predictEphemeral = async () => ({
      prediction_json: JSON.stringify({ predictions: [{ field_code: 'MV_TEMP', predicted_value: 490, lower: 480, upper: 500, unit: 'C' }] }),
      ood_status: 'in_dist',
    });
    return ids;
  }, { root: ROOT, actorName: ADMIN.displayName, adminUsername: ADMIN.username, now: NOW });
}

async function patchMl(app, delayMs) {
  await app.evaluate(({ app: electronApp }, { delay }) => {
    const req = process.mainModule.require.bind(process.mainModule);
    const { mlBridgeService } = req(req('path').join(electronApp.getAppPath(), 'dist', 'services', 'ml-bridge-service'));
    mlBridgeService.predictEphemeral = async () => {
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      return {
        prediction_json: JSON.stringify({ predictions: [{ field_code: 'MV_TEMP', predicted_value: 490, lower: 480, upper: 500, unit: 'C' }] }),
        ood_status: 'in_dist',
      };
    };
  }, { delay: delayMs });
}

async function latestRun(app, manifestId) {
  return app.evaluate(({ app: electronApp }, id) => {
    const req = process.mainModule.require.bind(process.mainModule);
    const db = req(req('path').join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
    const rows = db.prepare(`SELECT action_target_uuid AS run_id, detail_json
      FROM audit_logs WHERE action_target_type='decision_pipeline_run'
        AND action_code='DECISION_PIPELINE_STARTED' ORDER BY id DESC`).all();
    for (const row of rows) {
      try { const detail = JSON.parse(row.detail_json || '{}'); if (Number(detail.manifest_id) === Number(id)) return row.run_id; }
      catch (_) { /* ignore malformed unrelated audit row */ }
    }
    return null;
  }, manifestId);
}

async function backgroundStart(app, fixture, supersedesRunId, delayMs) {
  return app.evaluate(({ app: electronApp }, args) => {
    const req = process.mainModule.require.bind(process.mainModule);
    const path = req('path');
    const { decisionPipelineOrchestrator } = req(path.join(electronApp.getAppPath(), 'dist', 'services', 'decision-pipeline-orchestrator'));
    const { governanceService } = req(path.join(electronApp.getAppPath(), 'dist', 'services', 'governance-service'));
    const { mlBridgeService } = req(path.join(electronApp.getAppPath(), 'dist', 'services', 'ml-bridge-service'));
    mlBridgeService.predictEphemeral = async () => {
      await new Promise(resolve => setTimeout(resolve, args.delayMs));
      return { prediction_json: JSON.stringify({ predictions: [{ field_code: 'MV_TEMP', predicted_value: 490, lower: 480, upper: 500, unit: 'C' }] }), ood_status: 'in_dist' };
    };
    const dbForActor = req(path.join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
    const actor = { userId: dbForActor.prepare('SELECT id FROM users WHERE username=?').get(args.adminUsername).id, name: args.actorName, role: 'admin' };
    const scope = governanceService.resolveResourceScope('DECISION_CANDIDATE', String(args.fixture.manifestId));
    const grant = governanceService.assertAccess(actor, {
      action: 'CREATE', resource_type: 'DECISION_CANDIDATE', resource_id: String(args.fixture.manifestId), scope,
    });
    const request = args.request;
    globalThis.__r2ReachabilityPending = decisionPipelineOrchestrator.start(request, actor, { ...grant, scope })
      .catch(error => ({ error: String(error && error.message || error) }));
    const db = req(path.join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
    const row = db.prepare("SELECT action_target_uuid AS run_id FROM audit_logs WHERE action_code='DECISION_PIPELINE_STARTED' ORDER BY id DESC LIMIT 1").get();
    return row ? row.run_id : null;
  }, { fixture, request: makeRequest(fixture.manifestId, fixture.modelId, `r2-bg-${Date.now()}`, supersedesRunId), delayMs, actorName: ADMIN.displayName, adminUsername: ADMIN.username });
}

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v63-r2-ui-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    const pageErrors = [];
    win.on('pageerror', error => pageErrors.push(String(error && error.message || error)));

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    // ㊸：填表后核对四字段、空字段先取证落盘再重填一次（完整 verify 中偶发「只剩用户名为空」）
    await fillInitFormAndSubmit(win, ADMIN, 'v63-r2-reachability');
    try {
      await win.waitForFunction(() => {
        const hidden = (id) => { const node = document.getElementById(id); return !node || getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden'; };
        return hidden('authOverlay') && hidden('startupOverlay');
        // waitForFunction(fn, arg, options)：options 放第 2 位会被当作 arg，超时回落默认 30s。
      }, undefined, { timeout: 90000 });
    } catch (error) {
      const postLoginState = await win.evaluate(() => {
        const readOverlay = id => {
          const node = document.getElementById(id);
          return node ? { display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility, opacity: getComputedStyle(node).opacity, className: node.className } : null;
        };
        const authError = document.getElementById('authError');
        const startupStep = document.getElementById('startupStep');
        return {
          auth: readOverlay('authOverlay'), startup: readOverlay('startupOverlay'),
          authError: authError ? { display: getComputedStyle(authError).display, text: authError.textContent } : null,
          startupStep: startupStep ? startupStep.textContent : null,
          page: window.currentPage || null,
          bodyText: (document.body && document.body.innerText || '').slice(0, 800),
        };
      }).catch(stateError => ({ captureError: String(stateError && stateError.message || stateError) }));
      throw new Error(`${error.message}; post-login state=${JSON.stringify(postLoginState)}; pageErrors=${JSON.stringify(pageErrors)}`);
    }

    const fixture = await seedFixture(app);
    await win.evaluate(() => window.switchPage('page-decision-center'));
    await win.waitForSelector('#decisionTaskSelector', { state: 'visible', timeout: 15000 });
    const taskOption = win.locator(`#decisionTaskSelector option[value="${fixture.taskId}"]`);
    await taskOption.waitFor({ state: 'attached', timeout: 10000 });
    await win.selectOption('#decisionTaskSelector', String(fixture.taskId));
    // The fixture has no bound local comparison. Verify the actual user surface
    // before mounting the historical controls solely inside this test window.
    await win.waitForSelector('#decisionDetailContent', { state: 'visible', timeout: 20000 });
    const absent = '#decisionPipelinePanel, [data-action^="dec.pipeline"], [data-decision-local-comparison]';
    assert.strictEqual(await win.locator(absent).count(), 0, '无证正式详情不能提供手工入口或伪造比较结果');
    await win.evaluate(async ({ id, absent }) => {
      const original = window.viewDecisionDetail;
      const mount = async () => {
        const detail = document.querySelector('#decisionDetailContent');
        if (!detail || window._currentDecisionTaskId !== id || detail.querySelector(absent)) {
          throw new Error('R2 fixture: unexpected detail or production controls');
        }
        const [task, recs, prediction] = await Promise.all([
          window.api.task.getById(id), window.api.recommendation.listByTask(id), window.api.ml.getPrediction(id)
        ]);
        if (!detail.isConnected || window._currentDecisionTaskId !== id || task?.id !== id) {
          throw new Error('R2 fixture: task changed during read');
        }
        detail.insertAdjacentHTML('afterbegin', window._renderDecisionPipelinePanel(id, task, recs, prediction));
      };
      window.viewDecisionDetail = async function (taskId, visit) {
        const shown = await original(taskId, visit);
        if (shown !== false && taskId === id) await mount();
        return shown;
      };
      await mount();
    }, { id: fixture.taskId, absent });
    await win.waitForSelector('#decisionPipelinePanel', { state: 'visible', timeout: 20000 });
    await win.waitForSelector('#decisionPipelineManifest option', { state: 'attached', timeout: 10000 });
    await win.waitForSelector('#decisionPipelineModel option', { state: 'attached', timeout: 10000 });
    // 初始化管理员后首用向导仍可能留在全局 dialog；将其关闭后再走真实页面点击，
    // 避免测试以 overlay 拦截误判流水线按钮不可达。
    await win.evaluate(() => {
      try { if (typeof closeModal === 'function') closeModal(); } catch (_) { /* ignore */ }
      document.querySelectorAll('dialog[open]').forEach((dialog) => {
        try { dialog.close(); } catch (_) { /* ignore */ }
        if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
      });
    });
    await win.waitForTimeout(500);
    const selectors = await win.evaluate(() => ({
      selectedTask: String(window._currentDecisionTaskId || ''),
      manifestCount: document.querySelectorAll('#decisionPipelineManifest option[value]:not([value=""])').length,
      modelCount: document.querySelectorAll('#decisionPipelineModel option[value]:not([value=""])').length,
      startDisabled: document.querySelector('[data-action="dec.pipelineStart"]')?.hasAttribute('disabled') || false,
    }));
    assert.strictEqual(selectors.selectedTask, String(fixture.taskId));
    assert(selectors.manifestCount > 0 && selectors.modelCount > 0, '真实授权任务必须返回可执行 manifest/model 下拉选项');
    assert.strictEqual(selectors.startDisabled, false, '存在授权选项时启动按钮不得被禁用');

    await win.click('[data-action="dec.pipelineStart"]');
    try {
      await waitPipelineStatus(win, 'COMPLETED', 30000);
    } catch (error) {
      const diagnostics = await win.evaluate(() => ({
        text: document.querySelector('#decisionPipelinePanel')?.textContent,
        state: window._decisionPipelineUi && window._decisionPipelineUi[window._currentDecisionTaskId],
      }));
      const audit = await app.evaluate(({ app: electronApp }) => {
        const req = process.mainModule.require.bind(process.mainModule);
        const db = req(req('path').join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
        return db.prepare("SELECT action_code,detail_json FROM audit_logs WHERE action_target_type='decision_pipeline_run' ORDER BY id DESC LIMIT 8").all();
      });
      console.error('R2 start diagnostics:', diagnostics, audit);
      throw error;
    }
    const afterStart = await win.evaluate(() => ({
      state: window._decisionPipelineUi && window._decisionPipelineUi[window._currentDecisionTaskId]?.state,
      statusText: document.querySelector('#decisionPipelinePanel')?.textContent,
      sixSteps: ['O1', 'O2', 'O3', 'O4', 'O5', 'C6'].every(code => document.querySelector('#decisionPipelinePanel')?.textContent.includes(code)),
      receipt: document.querySelector('#decisionPipelinePanel')?.textContent.includes('收据标识'),
    }));
    assert(afterStart.sixSteps && afterStart.state && afterStart.state.receipt_id, '真实启动点击后页面必须呈现 O1-O5/C6 与收据状态');

    await win.click('[data-action="dec.pipelineRefresh"]');
    await waitPipelineStatus(win, 'COMPLETED', 15000);
    const afterRefresh = await win.evaluate(() => window._decisionPipelineUi && window._decisionPipelineUi[window._currentDecisionTaskId]?.state?.status);
    assert.strictEqual(afterRefresh, 'COMPLETED', '真实刷新点击后必须回读主进程完成状态');

    const completedRunId = await latestRun(app, fixture.manifestId);
    assert(completedRunId, '启动后必须存在可重放的流水线 run_id');
    const backgroundRunId = await backgroundStart(app, fixture, completedRunId, 4000);
    assert(backgroundRunId, '后台运行夹具必须先落 RUNNING 审计，再进入页面');

    await win.click('[data-action="dec.closeDetail"]');
    await win.waitForSelector('#decisionTaskSelector', { state: 'visible', timeout: 15000 });
    await win.selectOption('#decisionTaskSelector', String(fixture.taskId));
    await win.waitForSelector('[data-action="dec.pipelineCancel"]', { state: 'visible', timeout: 15000 });
    await win.click('[data-action="dec.pipelineCancel"]');
    await waitPipelineStatus(win, 'CANCELLED', 15000);
    const afterCancel = await win.evaluate(() => window._decisionPipelineUi && window._decisionPipelineUi[window._currentDecisionTaskId]?.state?.status);
    assert.strictEqual(afterCancel, 'CANCELLED', '真实取消点击后必须呈现主进程 CANCELLED 状态');

    await patchMl(app, 0);
    await win.waitForSelector('[data-action="dec.pipelineRetry"]', { state: 'visible', timeout: 10000 });
    await win.click('[data-action="dec.pipelineRetry"]');
    await waitPipelineStatus(win, 'COMPLETED', 30000);
    const afterRetry = await win.evaluate(() => window._decisionPipelineUi && window._decisionPipelineUi[window._currentDecisionTaskId]?.state?.status);
    assert.strictEqual(afterRetry, 'COMPLETED', '真实重试点击后必须呈现主进程 COMPLETED 状态');
    assert.strictEqual(pageErrors.length, 0, `R2 真实旅程不应出现 renderer pageerror: ${pageErrors.slice(0, 3).join(' | ')}`);

    const output = await app.evaluate(({ app: electronApp }, manifestId) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const db = req(req('path').join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
      const rows = db.prepare("SELECT action_code FROM audit_logs WHERE action_target_type='decision_pipeline_run' ORDER BY id DESC LIMIT 80").all();
      return { manifestId, actions: rows.map(row => row.action_code) };
    }, fixture.manifestId);
    for (const action of ['DECISION_PIPELINE_STARTED', 'DECISION_PIPELINE_CANCELLED', 'DECISION_PIPELINE_COMPLETED']) {
      assert(output.actions.includes(action), `审计链必须包含 ${action}`);
    }
    console.log('V6.3 R2 TC63-REACHABILITY: read-only task selector + isolated maintenance controls start/refresh/cancel/retry passed');
    return 0;
  } finally {
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* 临时目录清理失败不覆盖主断言 */ }
  }
}

main().then(code => { process.exit(code); }).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
