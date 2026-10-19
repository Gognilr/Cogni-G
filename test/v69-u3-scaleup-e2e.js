'use strict';

// U3: 真 Electron / 正式模式 / 已签名旗舰许可。所有数据库只在独立 userData 中。
// 启动：env -u NODE_ENV node test/v69-u3-scaleup-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const BetterSqlite = require('better-sqlite3');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const SCRATCH = 'E:\\CogniG-scratch\\v69-u3-scaleup-e2e-20261017';
const USERDATA = path.join(SCRATCH, 'user-data');
const PASSWORD = 'U3Admin@2026';
const DIST = (...p) => path.join(ROOT, 'dist', ...p);
const assertNamed = (name, fn) => { fn(); console.log(`PASS ${name}`); };

async function seed(app, mockEndpoint) {
  return app.evaluate(async ({ app: electronApp }, { password, root, mockEndpoint }) => {
    const req = process.mainModule.require.bind(process.mainModule);
    const path = req('node:path');
    const fs = req('node:fs');
    const dist = (...p) => path.join(electronApp.getAppPath(), 'dist', ...p);
    const db = req(dist('main', 'database')).getDatabase();
    const { hashArgon2idPassword } = req(dist('main', 'auth-password'));
    const { userRepository } = req(dist('repositories', 'user-repository'));
    const { licenseService } = req(dist('services', 'license-service'));
    const { switchMode } = req(dist('services', 'runtime-mode-service'));
    const { taskRepository } = req(dist('repositories', 'task-repository'));
    const { TaskLayerPlacement } = req(dist('services', 'task-layer-placement'));
    const { scaleupService } = req(dist('services', 'scaleup-service'));
    const { scaleupFieldMappingService } = req(dist('services', 'scaleup-field-mapping-service'));
    const { modelConfigService } = req(dist('services', 'model-config-service'));
    const { auditRepository } = req(dist('repositories', 'audit-repository'));

    const actorUser = userRepository.create({ username: 'u3admin', display_name: 'U3测试管理员',
      password_hash: await hashArgon2idPassword(password), role: 'admin' });
    const actor = { userId: actorUser.id, name: actorUser.display_name };
    const signedLicense = fs.readFileSync(path.join(root, 'scripts/.keys/license_flagship_1789211988705.json'), 'utf8');
    const license = licenseService.importLicense(signedLicense);
    if (!license.valid || license.tier !== 'flagship' || !license.features.includes('scaleup'))
      throw new Error('正式许可夹具未通过应用验签或缺少 scaleup');
    switchMode('PRODUCTION', { name: 'U3 isolated E2E' }, db);
    licenseService.requireFeatureIfLicensed('scaleup');
    // 仅指向本门本进程监听的 127.0.0.1 stub；凭据为虚构字符串，绝不出本机。
    modelConfigService.saveProvider({ id: 'u3-local-http-stub', name: 'U3 本机合成端点',
      provider_type: 'cloud', vendor: 'openai', endpoint_url: mockEndpoint,
      api_key: 'u3-synthetic-not-a-real-key', model_name: 'u3-synthetic-model',
      enabled: true, is_default: true, timeout_ms: 10000, max_tokens: 1200 });

    const FROM = 'u3_e2e_lab', TO = 'u3_e2e_pilot';
    for (const [code, name] of [[FROM, 'U3隔离小试工艺'], [TO, 'U3隔离中试工艺']]) {
      db.prepare('INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?,?,1)')
        .run(code, name);
    }
    const insertField = db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,canonical_unit,data_type,field_category,process_code)
      VALUES (?,?,?,'degC','number','process',?)`);
    insertField.run('u3_lab_temp', 'U3小试温度', '℃', FROM);
    insertField.run('u3_pilot_temp', 'U3中试温度', '℃', TO);
    // 在隔离夹具内登记B类字段，允许外发且不允许还原；正式覆盖检查仍按产品规则执行。
    auditRepository.upsertFieldClassification({ field_code: 'u3_pilot_temp', field_category: 'process_metric',
      classification: 'B', notes: 'U3合成E2E字段；非真实工艺数据' });
    // 仅为U7正式渲染截图提供真实应用读取的字段语义；不用于推演输入，也不保存修订。
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,canonical_unit,data_type,field_category,process_code,instrument_role,measurement_status)
      VALUES ('fcc_riser_outlet_temp','提升管出口温度与反应区温度测点','℃','degC','number','process',?,'PV','ACTIVE')`)
      .run(TO);
    db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,node_code,parent_area_code,parent_stage_code,process_code,is_active)
      VALUES ('u3-pilot-unit','unit','U3中试反应器','U3-PILOT-UNIT','A1','S1',?,1)`).run(TO);
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id,field_code,sort_order,is_external_send)
      VALUES ('u3-pilot-unit','u3_pilot_temp',0,1)`).run();
    db.prepare(`INSERT INTO cp_graph_node_metrics (node_id,field_code,sort_order,is_external_send)
      VALUES ('u3-pilot-unit','fcc_riser_outlet_temp',1,0)`).run();
    scaleupFieldMappingService.upsertManualMapping({ from_process_code: FROM, to_process_code: TO,
      from_field_code: 'u3_lab_temp', to_field_code: 'u3_pilot_temp', note: 'U3 isolated E2E' }, actor);

    const task = taskRepository.createTask({ task_name: 'U3合成基准任务', task_type: 'current_optimization',
      task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 'U3合成基准',
      creator_name: actor.name, creator_user_id: actorUser.id, process_code: FROM });
    const parents = new TaskLayerPlacement(db, task.id).processParents(null);
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send)
      VALUES (?,?,?,?,?,?,1)`).run(task.id, parents.stageId, parents.unitId, 'u3_lab_temp', 'U3小试温度', 180);

    // 左栏多项目确保真实长列表溢出；目标项目最后创建，按 DESC 默认选中。
    for (let i = 0; i < 24; i++) {
      const p = scaleupService.createProject({ name: `U3滚动夹具项目${String(i + 1).padStart(2, '0')}` });
      scaleupService.upsertLevel({ project_id: p.id, level: 'lab', process_code: FROM, scale_basis: { volume_m3: 0.01 } });
      scaleupService.upsertLevel({ project_id: p.id, level: 'pilot', process_code: TO, scale_basis: { volume_m3: 0.05 } });
    }
    const project = scaleupService.createProject({ name: 'U3真实推演E2E项目' });
    scaleupService.upsertLevel({ project_id: project.id, level: 'lab', process_code: FROM, scale_basis: { volume_m3: 0.01 } });
    scaleupService.upsertLevel({ project_id: project.id, level: 'pilot', process_code: TO, scale_basis: { volume_m3: 0.05 } });
    return { username: actorUser.username, projectId: project.id, baseTaskId: task.id,
      license: { valid: license.valid, tier: license.tier, features: license.features }, mode: 'PRODUCTION' };
  }, { password: PASSWORD, root: ROOT, mockEndpoint });
}

async function answerCapabilityIfNeeded(win, timeoutMs = 10000) {
  const input = win.locator('#capabilityPasswordInput');
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await input.count() && await input.isVisible().catch(() => false)) {
      await input.fill(PASSWORD);
      await win.locator('#capabilitySubmitBtn').click();
      await input.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
      return true;
    }
    await win.waitForTimeout(200);
  }
  return false;
}

async function main() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  if (fs.existsSync(USERDATA)) fs.rmSync(USERDATA, { recursive: true, force: true });
  fs.mkdirSync(USERDATA, { recursive: true });
  let app;
  const mockCalls = [];
  const mockContent = JSON.stringify({ target_node: 'U3中试反应器', action_type: 'HOLD',
    target_metric: 'u3_pilot_temp', reasoning_chain: '建议保持目标温度并逐步验证；该结论仅为本机合成模型响应，需由专家复核。' });
  const mockServer = http.createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw); } catch (_) { /* 证据只留字段摘要 */ }
      mockCalls.push({ method: request.method, url: request.url,
        model: payload.model || null, stream: payload.stream === true,
        bodyBytes: Buffer.byteLength(raw), authorizationPresent: !!request.headers.authorization });
      const body = JSON.stringify({ id: 'u3-stub-completion', object: 'chat.completion',
        model: 'u3-synthetic-model', choices: [{ index: 0, message: { role: 'assistant', content: mockContent },
          finish_reason: 'stop' }], usage: { prompt_tokens: 64, completion_tokens: 32, total_tokens: 96 } });
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
      response.end(body);
    });
  });
  await new Promise((resolve, reject) => {
    mockServer.once('error', reject);
    mockServer.listen(0, '127.0.0.1', resolve);
  });
  const address = mockServer.address();
  const mockEndpoint = `http://127.0.0.1:${address.port}/v1/chat/completions`;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${USERDATA}`, '.'],
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: undefined, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: USERDATA },
      timeout: 60000,
    });
    const win = await app.firstWindow();
    win.on('pageerror', e => console.error('PAGEERROR', e.stack || e));
    win.on('dialog', d => d.dismiss().catch(() => {}));
    const seeded = await seed(app, mockEndpoint);
    assertNamed('U3_SIGNED_SCALEUP_LICENSE_AND_PRODUCTION_MODE', () => {
      assert.equal(seeded.license.valid, true);
      assert.equal(seeded.license.tier, 'flagship');
      assert.ok(seeded.license.features.includes('scaleup'));
      assert.equal(seeded.mode, 'PRODUCTION');
    });

    await win.waitForSelector('#authLoginForm', { state: 'visible', timeout: 40000 });
    await win.locator('#authUsername').fill(seeded.username);
    await win.locator('#authPassword').fill(PASSWORD);
    await win.locator('#authSubmitBtn').click();
    await win.waitForFunction(() => {
      const a = document.getElementById('authOverlay');
      return !a || getComputedStyle(a).display === 'none' || a.style.display === 'none';
    }, undefined, { timeout: 40000 });

    // U5/U7：正式页面截图，使用本门隔离数据库和可见 renderer。U7只打开语义表单，不保存。
    await win.setViewportSize({ width: 1440, height: 980 });
    await win.locator('.nav-item[data-page="page-process-graph"]').click();
    await win.waitForSelector('#pgViewMode', { state: 'visible', timeout: 20000 });
    await win.waitForSelector('#pgSetDefaultProcBtn', { state: 'visible', timeout: 10000 });
    await win.waitForTimeout(1200);
    const u5Screenshot = path.join(SCRATCH, 'u5-process-graph-default-process.png');
    await win.screenshot({ path: u5Screenshot, fullPage: true });
    const u5Controls = await win.evaluate(() => ({
      buttonText: document.getElementById('pgSetDefaultProcBtn')?.innerText || '',
      visibleAdminRoleLabel: [...document.querySelectorAll('body *')].some(el => el.children.length === 0 && el.innerText?.trim() === '角色：admin'),
      viewMode: document.getElementById('pgViewMode')?.value || null,
    }));
    console.log('U5_SCREENSHOT', JSON.stringify({ path: u5Screenshot, ...u5Controls }));

    const processFilter = win.locator('#pgProcessFilter');
    await processFilter.selectOption('u3_e2e_pilot');
    await win.waitForFunction(() => document.querySelectorAll('#pgCanvas .x6-node').length > 0, undefined, { timeout: 20000 });
    await win.locator('#pgCanvas .x6-node').filter({ hasText: 'U3中试反应器' }).click();
    await win.waitForFunction(() => (document.getElementById('pgMetricList_u3-pilot-unit')?.innerText || '').includes('提升管出口温度与反应区温度测点'), undefined, { timeout: 15000 });
    const measurementGet = await win.evaluate(() => window.api.measurement.get({ field_code: 'fcc_riser_outlet_temp' }));
    console.log('U7_MEASUREMENT_GET', JSON.stringify(measurementGet));
    assertNamed('U7_MEASUREMENT_GET_RETURNS_HUMAN_FIELD_NAME', () => {
      assert.equal(measurementGet?.ok, true);
      assert.equal(measurementGet?.data?.field_name, '提升管出口温度与反应区温度测点');
    });
    await win.evaluate(() => window.pgMetricEditMeasurement('u3-pilot-unit', 'fcc_riser_outlet_temp'));
    await win.waitForFunction(() => document.getElementById('pgMeasureRole') && document.getElementById('pgMeasureStatus'), undefined, { timeout: 10000 });
    const u7ModalTitle = await win.locator('#globalModal .modal-title').innerText().catch(async () =>
      (await win.locator('#globalModal').innerText()).split('\n')[0]);
    assertNamed('U7_SEMANTIC_EDITOR_TITLE_USES_FIELD_NAME', () => {
      assert.ok(u7ModalTitle.includes('提升管出口温度与反应区温度测点'), u7ModalTitle);
    });
    const u7Screenshot = path.join(SCRATCH, 'u7-measurement-semantics-human-labels.png');
    await win.screenshot({ path: u7Screenshot, fullPage: true });
    const u7Controls = await win.evaluate(() => ({
      fieldTitle: document.querySelector('#globalModal .modal-title')?.innerText || document.getElementById('globalModal')?.innerText?.slice(0, 120) || '',
      roleOptions: [...document.getElementById('pgMeasureRole').options].map(o => o.text),
      statusOptions: [...document.getElementById('pgMeasureStatus').options].map(o => o.text),
      longNameVisible: document.getElementById('globalModal')?.innerText.includes('提升管出口温度与反应区温度测点') || false,
    }));
    console.log('U7_SCREENSHOT', JSON.stringify({ path: u7Screenshot, ...u7Controls }));
    await win.getByRole('button', { name: '取消', exact: true }).click();
    await win.waitForFunction(() => !document.getElementById('globalModal')?.open, undefined, { timeout: 5000 });
    const u7InspectorScreenshot = path.join(SCRATCH, 'u7-measurement-name-inspector.png');
    const u7InspectorText = await win.locator('#pgMetricList_u3-pilot-unit').innerText();
    await win.screenshot({ path: u7InspectorScreenshot, fullPage: true });
    console.log('U7_INSPECTOR_SCREENSHOT', JSON.stringify({ path: u7InspectorScreenshot,
      longNameVisible: u7InspectorText.includes('提升管出口温度与反应区温度测点'), inspectorText: u7InspectorText.slice(0, 500) }));

    await win.setViewportSize({ width: 1024, height: 620 });
    await win.locator('.nav-item[data-page="page-scaleup-center"]').click();
    await win.waitForSelector('#scaleupCenter', { timeout: 15000 }).catch(() => {});
    await win.waitForFunction(() => document.body.innerText.includes('U3真实推演E2E项目'), undefined, { timeout: 15000 });

    const scaleupCanvas = win.locator('#page-scaleup-center .content .page-container.h-full');
    const leftScroll = scaleupCanvas.locator(':scope > .gw-card').first().locator(':scope > .flex-1.overflow-auto');
    await leftScroll.waitFor({ state: 'visible', timeout: 10000 });
    const leftBefore = await leftScroll.evaluate(el => ({
      style: { cardDisplay: getComputedStyle(el.parentElement).display,
        cardFlexDirection: getComputedStyle(el.parentElement).flexDirection,
        cardMinHeight: getComputedStyle(el.parentElement).minHeight,
        scrollOverflowY: getComputedStyle(el).overflowY, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, clientWidth:el.clientWidth,scrollWidth:el.scrollWidth },
      scrollTop: el.scrollTop,
    }));
    await leftScroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const leftAfter = await leftScroll.evaluate(el => el.scrollTop);
    assertNamed('U3_PROJECT_CARD_COMPUTED_STYLE_AND_SCROLL', () => {
      assert.equal(leftBefore.style.cardDisplay, 'flex');
      assert.equal(leftBefore.style.cardFlexDirection, 'column');
      assert.ok(leftBefore.style.scrollHeight > leftBefore.style.clientHeight, JSON.stringify(leftBefore.style));
      assert.ok(leftAfter > leftBefore.scrollTop, `scrollTop ${leftBefore.scrollTop} -> ${leftAfter}`);
    });

    // 切换到真实推演页签，通过可见控件触发页面状态变更。
    await win.locator('#page-scaleup-center [role="tab"]').filter({ hasText: '推演' }).click();
    await win.waitForFunction(() => document.getElementById('suDedStartBtn') &&
      !document.getElementById('suDedStartBtn').disabled, undefined, { timeout: 20000 });
    const detailScroll = scaleupCanvas.locator(':scope > .gw-card').nth(1).locator(':scope > .flex-1.overflow-auto.p-4');
    await detailScroll.waitFor({ state: 'visible', timeout: 10000 });
    const detailBefore = await detailScroll.evaluate(el => ({
      style: { cardDisplay: getComputedStyle(el.parentElement).display,
        cardFlexDirection: getComputedStyle(el.parentElement).flexDirection,
        cardMinHeight: getComputedStyle(el.parentElement).minHeight,
        scrollOverflowY: getComputedStyle(el).overflowY, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, clientWidth:el.clientWidth,scrollWidth:el.scrollWidth },
      scrollTop: el.scrollTop,
    }));
    await detailScroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const detailAfter = await detailScroll.evaluate(el => el.scrollTop);
    assertNamed('U3_DEDUCTION_CARD_COMPUTED_STYLE_AND_SCROLL', () => {
      assert.equal(detailBefore.style.cardDisplay, 'flex');
      assert.equal(detailBefore.style.cardFlexDirection, 'column');
      assert.ok(detailBefore.style.scrollHeight > detailBefore.style.clientHeight, JSON.stringify(detailBefore.style));
      assert.ok(detailAfter > detailBefore.scrollTop, `scrollTop ${detailBefore.scrollTop} -> ${detailAfter}`);
    });
    assertNamed('U3_DEDUCTION_CARD_NO_HORIZONTAL_OVERFLOW',()=>{
      assert.ok(detailBefore.style.scrollWidth<=detailBefore.style.clientWidth+1,JSON.stringify(detailBefore.style));
    });
    await leftScroll.evaluate(el=>{el.scrollTop=0;});
    await detailScroll.evaluate(el=>{el.scrollTop=0;el.scrollLeft=0;});
    const shot = path.join(SCRATCH, 'u3-scaleup-deduction.png');
    await win.screenshot({ path: shot, fullPage: true });

    // 由真实 renderer 按钮发起 deductionCreate IPC，之后验证主进程数据库实际投影。
    await win.locator('#suDedStartBtn').click();
    await answerCapabilityIfNeeded(win, 1500);
    // 完整走首次外发：策略预览 → 选择在线方式 → 真实请求正文确认。
    await win.locator('#dpTab1Btn').waitFor({ state: 'visible', timeout: 15000 });
    console.log('DESENS_MODAL', (await win.locator('#globalModal').innerText()).slice(0, 900));
    await win.getByRole('button', { name: /下一步：选择模型与方式/ }).click();
    await win.locator('#chkDoOnline').waitFor({ state: 'visible', timeout: 10000 });
    if (!(await win.locator('#chkDoOnline').isChecked())) await win.locator('#chkDoOnline').check();
    console.log('OUTBOUND_METHOD_MODAL', JSON.stringify({ checked: await win.locator('#chkDoOnline').isChecked(),
      providers: await win.locator('.provider-cb').evaluateAll(items => items.map(i => ({ value: i.value, checked: i.checked, disabled: i.disabled }))),
      text: (await win.locator('#globalModal').innerText()).slice(0, 1000) }));
    await win.getByRole('button', { name: '继续分析', exact: true }).click();
    await answerCapabilityIfNeeded(win, 12000);
    const outboundApprove = win.locator('[data-outbound-preview-approve]');
    try { await outboundApprove.waitFor({ state: 'visible', timeout: 12000 }); }
    catch (error) {
      await win.screenshot({ path: path.join(SCRATCH, 'u3-no-outbound-preview.png'), fullPage: true }).catch(() => {});
      console.error('NO_OUTBOUND_STATE', JSON.stringify({ modal: await win.locator('#globalModal').innerText().catch(() => ''),
        body: (await win.locator('body').innerText()).slice(-1400), providerRequests: mockCalls.length }));
      throw error;
    }
    const previewText = await win.locator('#globalModal').innerText();
    const previewDisabled = await outboundApprove.isDisabled();
    await win.screenshot({ path: path.join(SCRATCH, 'u3-outbound-preview.png'), fullPage: true });
    console.log('OUTBOUND_PREVIEW_READY', JSON.stringify({ text: previewText.slice(0, 2600), disabled: previewDisabled }));
    assert.ok(previewText.includes('确认并发送此完整请求') && !previewDisabled,
      '应显示待确认的完整外发请求');
    await outboundApprove.click();

    const evidenceDb = new BetterSqlite(path.join(USERDATA, 'chemical-decision.db'), { readonly: true, fileMustExist: true });
    evidenceDb.pragma('busy_timeout = 2000');
    const readTaskEvidence = evidenceDb.prepare(`SELECT d.task_id, d.project_id, d.base_task_id, d.from_process_code, d.to_process_code,
      d.scale_ratio, t.task_type, t.task_status, t.process_code,
      (SELECT COUNT(*) FROM task_process_metric_values v WHERE v.task_id=d.task_id AND v.data_source='scaleup_basis') AS basis_values,
      (SELECT COUNT(*) FROM recommendations r WHERE r.task_id=d.task_id) AS recommendation_count,
      (SELECT COUNT(*) FROM external_call_audits ea WHERE ea.task_id=d.task_id AND ea.call_status='success') AS successful_model_calls
      FROM scaleup_deduction_tasks d JOIN analysis_tasks t ON t.id=d.task_id
      WHERE d.project_id=? ORDER BY d.created_at DESC, d.task_id DESC LIMIT 1`);
    let created;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      created = readTaskEvidence.get(seeded.projectId);
      if (created && ['awaiting_expert_decision', 'analysis_failed'].includes(created.task_status)) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    evidenceDb.close();
    assertNamed('U3_REAL_RENDERER_IPC_CREATED_DEDUCTION_AND_DB_EVIDENCE', () => {
      assert.ok(created, 'scaleup_deduction_tasks row missing');
      assert.equal(created.project_id, seeded.projectId);
      assert.equal(created.base_task_id, seeded.baseTaskId);
      assert.equal(created.from_process_code, 'u3_e2e_lab');
      assert.equal(created.to_process_code, 'u3_e2e_pilot');
      assert.equal(created.task_type, 'scale_up_deduction');
      assert.equal(created.process_code, 'u3_e2e_pilot');
      assert.ok(created.scale_ratio > 1);
      assert.equal(created.basis_values, 1);
      assert.equal(created.task_status, 'awaiting_expert_decision', '模型分析完成后应进入待专家决策');
      assert.ok(created.recommendation_count >= 1, `合成响应建议应已落库：${JSON.stringify(created)}`);
      assert.ok(created.successful_model_calls >= 1, `成功模型调用记录应已落库：${JSON.stringify(created)}`);
      assert.ok(mockCalls.length >= 1, '请求必须到达本机合成 HTTP 端点');
    });
    fs.writeFileSync(path.join(SCRATCH, 'u3-result.json'), JSON.stringify({ seeded: {
      projectId: seeded.projectId, baseTaskId: seeded.baseTaskId, license: seeded.license, mode: seeded.mode,
    }, layout: { leftBefore, leftAfter, detailBefore, detailAfter, screenshot: shot }, deduction: created }, null, 2));
    fs.writeFileSync(path.join(SCRATCH, 'u3-mock-http.json'), JSON.stringify({ bindHost: '127.0.0.1',
      calls: mockCalls, syntheticKeyUsed: true, responseType: 'synthetic-openai-compatible', externalProviders: false }, null, 2));
    console.log(`EVIDENCE ${path.join(SCRATCH, 'u3-result.json')}`);
    console.log(`SCREENSHOT ${shot}`);
    console.log(`MOCK_HTTP_CALLS ${mockCalls.length}`);
    console.log('NOTE 正式模式安全确认与模型队列执行由本机合成端点完成，不代表真实模型/供应商质量证据。');
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => mockServer.close(resolve));
    // userData 含隔离测试库，仅删除本脚本创建的 scratch 数据目录，保留截图/日志/JSON。
    if (fs.existsSync(USERDATA)) fs.rmSync(USERDATA, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0)).catch(error => { console.error(error && error.stack || error); process.exit(1); });
