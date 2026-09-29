'use strict';

/**
 * V6.8 S1-9 · 提示词出厂模板改写（机理为主、本厂模型有则引用）与版本化升级、恢复出厂（R23，⚠）。
 *
 *   ① 新库：五个在用模板的 v1 就是「出厂版本 r2」，输出结构 V2_OUTPUT_SCHEMA 不变（复盘诊断仍是诊断型协议）；
 *   ② 渲染结果（本厂模型参考缺席时）不含「SHAP / XGBoost / ML预测值 / ML异常」这类必用措辞，
 *      并含机理主线、相对当前值的方向与幅度、离操作边界余量、「不得引用或编造」、驳回教训；
 *   ③ 旧库升级（激活的是出厂版本）：插入新出厂版本并自动切换；旧出厂版本的角色/任务/推理段原样保留；
 *   ④ 该挡的仍挡——旧库激活的是客户自建版本：不切换、不改写客户版本，出现「有新的出厂版本」提示；点「知道了」后不再提示；
 *      更高的出厂版本号出现时再次提示；
 *   ⑤ 恢复出厂：激活最新出厂版本，客户版本全部保留；
 *   ⑥ 幂等：重复启动不再插入新版本；
 *   ⑦ 恢复出厂 IPC 与激活同一道令牌门槛：没有令牌不改任何东西。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const IN_USE = ['target_achievement', 'current_optimization', 'raw_material_reverse', 'process_reverse', 'review_diagnosis'];

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s1-pf-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'pf.db'));
    const db = database.getDatabase();
    const { initializeSeedData } = require(path.join(root, 'dist', 'services', 'seed-data'));
    const factory = require(path.join(root, 'dist', 'services', 'prompt-factory-service'));
    const { promptTemplateRepository } = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository'));
    const { promptRenderingService } = require(path.join(root, 'dist', 'services', 'prompt-rendering-service'));

    initializeSeedData();
    const versionsOf = (code) => db.prepare('SELECT * FROM prompt_template_versions WHERE template_code = ? ORDER BY id').all(code);
    const activeOf = (code) => promptTemplateRepository.getPromptTemplateDetail(code).active_version_no;

    const makeDetail = () => ({
      task: { id: 1, task_type: 'target_achievement', task_name: '演示', target_summary: '提高收率', constraint_summary: '', expert_note: '', task_code: 'T1', confidentiality_level: 'normal', creator_name: 'x' },
      raw_materials: [], raw_material_metrics: [], process_metric_values: [], stage_result_values: [], product_result_values: [],
      device_areas: [], process_stages: [], process_units: [],
    });

    await test('① 新库：五个在用模板的 v1 是「出厂版本 r2」，输出结构不变', async () => {
      for (const code of IN_USE) {
        const v = versionsOf(code);
        assert.strictEqual(v.length, 1, `${code} 应只有一个版本`);
        assert.strictEqual(v[0].version_no, 'v1');
        assert.strictEqual(v[0].is_system_seed, 1);
        assert.strictEqual(v[0].version_note, '出厂版本 r2');
        assert.strictEqual(activeOf(code), 'v1');
      }
      const target = versionsOf('target_achievement')[0];
      assert.ok(target.output_prompt.includes('"schema_version": "v2"') && target.output_prompt.includes('"recommendations"'), '通用输出结构必须保持 V2');
      const diagnosis = versionsOf('review_diagnosis')[0];
      assert.ok(diagnosis.output_prompt.includes('"diagnostic_findings"') && diagnosis.output_prompt.includes('recommendations 必须为 []'), '复盘诊断仍是诊断型协议');
    });

    await test('② 渲染结果（无本厂模型参考）不含 SHAP/ML 预测值等必用措辞，含机理主线与边界余量要求', async () => {
      for (const code of IN_USE) {
        const version = promptTemplateRepository.getPromptTemplateVersionDetail(code, 'v1');
        const out = promptRenderingService.renderTemplate(version, { ...makeDetail(), task: { ...makeDetail().task, task_type: code } });
        const text = [out.system_text || '', out.user_text || '', out.rendered_text || ''].join('\n');
        for (const banned of ['SHAP', 'XGBoost', 'ML预测值', 'ML 预测值', 'ML异常', 'Top-SHAP']) {
          assert.ok(!text.includes(banned), `${code} 渲染结果仍含「${banned}」`);
        }
        assert.ok(text.includes('不得引用、推测或编造') || text.includes('不得引用或编造'), `${code} 缺少「无模型参考时不得编造」的要求`);
        assert.ok(text.includes('历史驳回教训'), `${code} 缺少驳回教训占位`);
        assert.ok(text.includes('原料') && text.includes('因果链'), `${code} 缺少机理主线（因果链）`);
        if (code !== 'review_diagnosis') {
          assert.ok(text.includes('相对当前值的调整方向与幅度') && text.includes('离操作边界'), `${code} 缺少方向/幅度/边界余量要求`);
          assert.ok(text.includes('区间'), `${code} 缺少「给区间不给单点」`);
        } else {
          assert.ok(text.includes('禁止生成参数调整建议'), '复盘诊断仍须禁止给调整建议');
        }
      }
    });

    // 造一个「旧库」：把五个模板的 v1 改回旧版出厂内容（r1、旧文风），并把激活版本留在 v1
    const OLD_MARK = '【旧版出厂文风】参考SHAP特征重要性';
    const toLegacy = () => {
      for (const code of IN_USE) {
        db.prepare("DELETE FROM prompt_template_versions WHERE template_code = ? AND version_no <> 'v1'").run(code);
        db.prepare("UPDATE prompt_template_versions SET task_prompt = ?, reasoning_prompt = ?, role_prompt = ?, version_note = '系统默认首版模板' WHERE template_code = ? AND version_no = 'v1'")
          .run(OLD_MARK + ' 任务段', OLD_MARK + ' 推理段', OLD_MARK + ' 角色段', code);
        promptTemplateRepository.activatePromptTemplateVersion(code, 'v1');
      }
    };

    await test('③ 旧库升级（激活的是出厂版本）：插入新出厂版本并自动切换；旧出厂版本文风段原样保留', async () => {
      toLegacy();
      initializeSeedData();
      for (const code of IN_USE) {
        const v = versionsOf(code);
        assert.strictEqual(v.length, 2, `${code} 应新增一个出厂版本`);
        assert.strictEqual(v[1].version_no, 'v2');
        assert.deepStrictEqual([v[1].is_system_seed, v[1].version_note, v[1].created_by, v[1].source_version_no], [1, '出厂版本 r2', 'system', 'v1']);
        assert.strictEqual(activeOf(code), 'v2', `${code} 激活的是出厂版本，应自动切到新出厂版本`);
        assert.ok(v[0].task_prompt.startsWith(OLD_MARK) && v[0].role_prompt.startsWith(OLD_MARK) && v[0].reasoning_prompt.startsWith(OLD_MARK), '旧出厂版本的角色/任务/推理段不得被改写');
        assert.ok(!v[1].task_prompt.includes('SHAP'), '新出厂版本用新文风');
        assert.strictEqual(v[0].output_prompt, v[1].output_prompt, '数据段/输出段（解析协议）每次启动刷新到所有出厂版本');
      }
    });

    await test('⑥ 幂等：重复启动不再插入新版本', async () => {
      initializeSeedData(); initializeSeedData();
      for (const code of IN_USE) assert.strictEqual(versionsOf(code).length, 2);
    });

    await test('④ 该挡的仍挡：激活的是客户自建版本 → 不切换、不改写，出现提示；知道了后不再提示；更高出厂版本再提示', async () => {
      toLegacy();
      const code = 'target_achievement';
      const custom = promptTemplateRepository.createPromptTemplateVersion({
        template_code: code, role_prompt: '客户角色', task_prompt: '客户任务', data_prompt: '{{task}}', reasoning_prompt: '客户推理',
        output_prompt: versionsOf(code)[0].output_prompt, version_note: '本厂版本', created_by: 'tester', source_version_no: 'v1',
      });
      promptTemplateRepository.activatePromptTemplateVersion(code, custom.version_no);
      const before = db.prepare('SELECT role_prompt, task_prompt, reasoning_prompt, data_prompt FROM prompt_template_versions WHERE template_code = ? AND version_no = ?').get(code, custom.version_no);
      initializeSeedData();
      assert.strictEqual(activeOf(code), custom.version_no, '客户激活的版本不得被切走');
      const after = db.prepare('SELECT role_prompt, task_prompt, reasoning_prompt, data_prompt FROM prompt_template_versions WHERE template_code = ? AND version_no = ?').get(code, custom.version_no);
      assert.deepStrictEqual(after, before, '客户自建版本不得被改写');
      const notices = factory.listFactoryNotices();
      assert.ok(notices.some((n) => n.template_code === code && n.latest_factory_revision === 2), '应提示有新的出厂版本');
      assert.ok(!notices.some((n) => n.template_code === 'current_optimization'), '激活的是出厂版本的模板不应提示');
      factory.ackFactoryNotices();
      assert.strictEqual(factory.listFactoryNotices().length, 0, '点「知道了」后不再提示');
      // 再来一个更高的出厂版本号
      const seed = { template_code: code, factory_revision: 3, role_prompt: 'r3', task_prompt: 't3', data_prompt: '{{task}}', reasoning_prompt: 'x3', output_prompt: after.data_prompt };
      const res = factory.ensureFactoryPromptRevisions([seed]);
      assert.deepStrictEqual([res[0].inserted_version_no !== null, res[0].kept_custom_active, res[0].switched_active], [true, true, false]);
      assert.ok(factory.listFactoryNotices().some((n) => n.template_code === code && n.latest_factory_revision === 3), '更高的出厂版本号应再次提示');
    });

    await test('⑤ 恢复出厂：激活最新出厂版本，客户版本全部保留', async () => {
      const code = 'target_achievement';
      const countBefore = versionsOf(code).length;
      const restored = factory.restoreFactoryVersion(code);
      assert.ok(restored, '应有出厂版本可恢复');
      assert.strictEqual(activeOf(code), restored.version_no);
      assert.strictEqual(versionsOf(code).find((v) => v.version_no === restored.version_no).version_note, '出厂版本 r3');
      assert.strictEqual(versionsOf(code).length, countBefore, '恢复出厂不得删除任何版本');
      assert.ok(versionsOf(code).some((v) => v.created_by === 'tester'), '客户版本必须保留');
      assert.strictEqual(factory.restoreFactoryVersion('no_such_template'), null);
    });

    await test('⑦ 恢复出厂 IPC 与激活同一道令牌门槛：无令牌不改任何东西；有令牌才切换', async () => {
      const handlers = {};
      const originalHandle = ipcMain.handle;
      ipcMain.handle = (channel, fn) => { handlers[channel] = fn; };
      try {
        const { registerPromptHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'prompt'));
        registerPromptHandlers({ requireAuth() {}, assertPositiveInt() {}, assertEntityAccess() {} });
      } finally { ipcMain.handle = originalHandle; }
      const code = 'process_reverse';
      // 让 process_reverse 激活一个客户版本
      const custom = promptTemplateRepository.createPromptTemplateVersion({
        template_code: code, role_prompt: 'a', task_prompt: 'b', data_prompt: '{{task}}', reasoning_prompt: 'c',
        output_prompt: versionsOf(code)[0].output_prompt, version_note: '本厂版本', created_by: 'tester', source_version_no: 'v1',
      });
      promptTemplateRepository.activatePromptTemplateVersion(code, custom.version_no);
      const denied = await handlers['prompt:restoreFactory']({}, code, undefined);
      assert.strictEqual(denied.ok, false, '没有令牌必须拒绝');
      assert.strictEqual(activeOf(code), custom.version_no, '被拒后不得改变激活版本');
      const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
      capabilityManager.bindActorUserIdResolver(() => 7);   // 令牌绑定当前登录用户；夹具里用户 7
      const token = capabilityManager.issue('prompt.activate', 7);
      const ok = await handlers['prompt:restoreFactory']({}, code, token);
      assert.strictEqual(ok.ok, true, `有令牌应成功：${JSON.stringify(ok)}`);
      assert.notStrictEqual(activeOf(code), custom.version_no);
      const notices = await handlers['prompt:getFactoryNotices']({}, undefined);
      assert.strictEqual(notices.ok, true);
    });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`[V68-S1-PROMPT-FACTORY] ${passed}/${passed + failed} 通过`);
  app.exit(failed ? 1 : 0);
}).catch((error) => { console.error(error); app.exit(1); });
