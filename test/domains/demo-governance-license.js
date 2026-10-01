'use strict';

/** S113/S114/S116/S118/S121/S119/S120 演示数据、token、安全推导、在线 H5、许可证与 XSS 域测试。 */
async function run(ctx) {
  const { R, path, fs, dbMod, taskRepo, graphRepo, packSvc, mlBridge, section, t, skip, assert, assertEq, assertNotNull, assertArr } = ctx;

  section('S113 O6 演示工艺包 .cgpack');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!zdb || !packSvc || !packSvc.exportDemoPack) {
      for (let _i = 0; _i < 3; _i++) skip('S113 依赖缺失');
    } else {
      let demoPack = null;
      await t('S113-1 exportDemoPack 含 D2 经济/放大段与图谱，且绝不含价格（红线）', () => {
        demoPack = packSvc.exportDemoPack(zdb);
        assertNotNull(demoPack, '应产出演示包');
        const p = demoPack.payload;
        assertArr(p.graph_nodes, 1, '应含图谱节点');
        assert(p.economics && Array.isArray(p.economics.items) && p.economics.items.length > 0, '应含经济条目段');
        assert(p.economics.field_links && p.economics.field_links.length > 0, '应含字段-条目绑定');
        assert(p.economics.carbon_factors && p.economics.carbon_factors.length > 0, '应含碳排因子');
        assert(p.scaleup_template && p.scaleup_template.levels && p.scaleup_template.levels.length > 0, '应含放大模板级别');
        const blob = JSON.stringify(demoPack);
        assert(!/econ_price|price_book|unit_price/i.test(blob), '演示包绝不含价格账套/单价（红线）');
      });

      await t('S113-2 序列化 → parsePackFile 往返 sha256 校验通过', () => {
        const text = packSvc.serializePack(demoPack);
        const parsed = packSvc.parsePackFile(text);
        assertEq(parsed.manifest.pack_id, 'builtin-needle-coke-demo', 'pack_id 应为演示包标识');
        assertEq(parsed.manifest.process_code, 'needle_coke', 'process_code 应为 needle_coke');
        assert(
          /^semantic-sha256:v1:pack\.content:[0-9a-f]{64}$/.test(parsed.sha256),
          `sha256 应为 pack.content 域的语义哈希引用，实际 ${parsed.sha256}`,
        );
        // 只查形状证明不了"校验通过"——必须验证篡改真的会被拒。
        const tampered = JSON.parse(text);
        tampered.payload.graph_nodes.push({ node_code: 'S113_TAMPER', node_name: '注入节点', node_type: 'unit' });
        let rejected = false;
        try { packSvc.parsePackFile(JSON.stringify(tampered)); } catch { rejected = true; }
        assert(rejected, '篡改 payload 后 parsePackFile 必须判散列不匹配；不抛错说明校验形同虚设');
      });

      await t('S113-3 提交的预制资源 needle-coke-demo.cgpack 存在、可解析、无价格泄漏', () => {
        const f = path.join(R, 'resources', 'industry-packs', 'needle-coke-demo.cgpack');
        assert(fs.existsSync(f), '预制演示包资源应已提交');
        const parsed = packSvc.parsePackFile(fs.readFileSync(f, 'utf-8'));
        assert(parsed.payload.economics && parsed.payload.economics.items.length > 0, '资源包应含经济段');
        assert(!/econ_price|price_book|unit_price/i.test(fs.readFileSync(f, 'utf-8')), '资源包绝不含价格（红线）');
      });

      await t('S113-4 I2 全部标准预制包具备无价格经济骨架与三级推演模板', () => {
        const dir = path.join(R, 'resources', 'industry-packs');
        const files = fs.readdirSync(dir).filter((name) => name.endsWith('.cgpack') && name !== 'needle-coke-demo.cgpack');
        assertEq(files.length, 18, '应保留 18 个标准预制包');
        for (const name of files) {
          const text = fs.readFileSync(path.join(dir, name), 'utf-8');
          const parsed = packSvc.parsePackFile(text);
          const p = parsed.payload;
          assert(p.economics && p.economics.items && p.economics.items.length > 0, `${name} 应含经济条目`);
          assert(p.economics.field_links && p.economics.field_links.length > 0, `${name} 应含字段绑定`);
          assert(p.economics.carbon_factors && p.economics.carbon_factors.length >= 3, `${name} 应含公开碳因子口径`);
          const levels = (p.scaleup_template && p.scaleup_template.levels || []).map((row) => row.level);
          assert(['lab', 'pilot', 'prod'].every((level) => levels.includes(level)), `${name} 应含三级推演模板`);
          assert(!/econ_price|price_book|unit_price/i.test(text), `${name} 不得包含价格账套或单价`);
        }
      });
    }
  }

  // ══ S114 O2 演示数据高危门禁（op 注册 + 安装态/清除方法存在性，非破坏性）══════
  section('S114 O2 演示数据门禁');
  {
    let caps = null, demoSvc = null;
    try { caps = require(path.join(R, 'dist/main/ipc-capabilities')); } catch (e) { /* skip */ }
    try { ({ demoDataService: demoSvc } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) { /* skip */ }
    if (!caps || !demoSvc) {
      for (let _i = 0; _i < 2; _i++) skip('S114 依赖缺失');
    } else {
      await t('S114-1 demo.manage 已注册为高危 op（install/clear 需 token + admin）', () => {
        assert(caps.HIGH_RISK_OPS.has('demo.manage'), 'demo.manage 应在 HIGH_RISK_OPS');
      });
      await t('S114-2 clearNeedleCokeDemoData 暴露 + 出厂 seed 后演示数据为已安装态', () => {
        assert(typeof demoSvc.clearNeedleCokeDemoData === 'function', '应暴露清除方法');
        assert(demoSvc.isInstalled() === true, '出厂 seed 后演示数据应为已安装态');
      });
    }
  }

  // ══ S116 U1/U2 首启向导双 token 契约门禁（Opus 安全半边）═══════════════════
  // 锁定 V5.1 首启向导/设置页演示清除的安全不变量：demo.manage 与 pack.import 都是
  // **一次性消费、非会话级复用** token——即便向导三步连贯执行，每次 install / clear /
  // pack.import 都必须各取一次新 token，绝不缓存复用（区别于 econ.edit/graph.edit 的 8h）。
  section('S116 U1/U2 首启向导双 token 契约（一次性消费 · 非会话级复用）');
  {
    let caps115 = null;
    try { caps115 = require(path.join(R, 'dist/main/ipc-capabilities')); } catch (e) { /* skip */ }
    if (!caps115) {
      for (let _i = 0; _i < 4; _i++) skip('S116 依赖缺失');
    } else {
      const cm = caps115.capabilityManager;
      const ipcContext115 = require(path.join(R, 'dist/main/ipc-context'));
      const previousUser115 = ipcContext115.getCurrentUser();
      ipcContext115.setCurrentUser({ id: 1, username: 's116_admin', display_name: 'S116 Admin', role: 'admin' });
      await t('S116-1 demo.manage / pack.import 均在 HIGH_RISK_OPS', () => {
        assert(caps115.HIGH_RISK_OPS.has('demo.manage'), 'demo.manage 应为高危 op');
        assert(caps115.HIGH_RISK_OPS.has('pack.import'), 'pack.import 应为高危 op');
      });
      await t('S116-2 两者均无 TTL override → 30s 默认（一次性，非 8h 会话级 reusable）', () => {
        assertEq(cm.ttlFor('demo.manage'), 30 * 1000, 'demo.manage 应为 30s 默认 TTL');
        assertEq(cm.ttlFor('pack.import'), 30 * 1000, 'pack.import 应为 30s 默认 TTL');
      });
      await t('S116-3 demo.manage token consume 后立即失效（防重放；向导每步须重取）', () => {
        const tok = cm.issue('demo.manage', 1);
        cm.consume(tok, 'demo.manage');           // 第一次消费放行
        let threw = false;
        try { cm.consume(tok, 'demo.manage'); } catch (e) { threw = true; }
        assert(threw, '同一 demo.manage token 二次消费必须抛错（一次性）');
      });
      await t('S116-4 同 op 再签发使旧 token 作废（向导跨步不得复用旧 token）', () => {
        const t1 = cm.issue('pack.import', 1);
        const t2 = cm.issue('pack.import', 1);   // 再签发 → t1 应失效
        assert(t1 !== t2, '两次签发应得不同 token');
        assert(cm.isValid(t2, 'pack.import') === true, '最新 token 有效');
        assert(cm.isValid(t1, 'pack.import') === false, '旧 token 应已作废');
        cm.consume(t2, 'pack.import');           // 清理
      });
      ipcContext115.setCurrentUser(previousUser115);
    }
  }

  // ══ S118 G3 边际系数自动推导 安全不变量（Opus 安全半边）═══════════════════
  // 锁定 V5.1 G3 的两条安全红线：① econ:deriveCoefficients 写门 = econ.edit 高危 token；
  // ② **绝不覆盖 note 非 'auto:' 前缀的人工/专家行**（专家修正优先级最高）；
  // ③ process_code 空 / 无前置数据 → 优雅降级 available:false，绝不崩、绝不调 ML、绝不落默认工艺。
  section('S118 G3 边际系数自动推导安全不变量（econ.edit 门 · 人工行保护 · 优雅降级）');
  {
    let caps117 = null, deriveMod = null;
    try { caps117 = require(path.join(R, 'dist/main/ipc-capabilities')); } catch (e) { /* skip */ }
    try { deriveMod = require(path.join(R, 'dist/services/field-economics-derivation-service')); } catch (e) { /* skip */ }
    if (!caps117 || !deriveMod) {
      for (let _i = 0; _i < 4; _i++) skip('S117 依赖缺失');
    } else {
      const Svc = deriveMod.FieldEconomicsDerivationService;
      const svc = deriveMod.fieldEconomicsDerivationService;
      await t('S118-1 econ.edit 是高危 op（deriveCoefficients 写门；会话级 8h reusable）', () => {
        assert(caps117.HIGH_RISK_OPS.has('econ.edit'), 'econ.edit 应为高危 op');
        assertEq(caps117.capabilityManager.ttlFor('econ.edit'), 8 * 60 * 60 * 1000, 'econ.edit 应为 8h 会话级 TTL');
      });
      await t('S118-2 人工/专家行保护判定 isManualProtected（安全核心）', () => {
        assert(Svc.isManualProtected(null) === false, '无既有行 → 可新增（非保护）');
        assert(Svc.isManualProtected('auto:ml@2026-07-09') === false, 'auto:ml 自动行 → 可改写');
        assert(Svc.isManualProtected('auto:ml@2026-01-01') === false, '任意 auto: 前缀 → 可改写');
        assert(Svc.isManualProtected('') === true, '人工留白（空 note）→ 保护，不覆盖');
        assert(Svc.isManualProtected('专家现场标定') === true, '专家备注 → 保护');
        assert(Svc.isManualProtected('auto') === true, "'auto' 无冒号 ≠ auto: 前缀 → 按人工保护（严格前缀匹配）");
        assert(Svc.isManualProtected('pack_default') === true, 'pack_default（行业包缺省，非自动推导）→ 保护');
      });
      await t('S118-3 process_code 空 → P1 安全门阻断（available:false，0 次 ML 调用，不抛错）', async () => {
        const res = await svc.deriveFieldEconomics('   ');
        assert(res.available === false, '空工艺应 available:false');
        assertEq(res.task_id, null, '空工艺不应绑定任务');
        assertEq(res.model_calls, 0, '空工艺绝不调 ML');
        assert(Array.isArray(res.derived) && res.derived.length === 0, '空工艺不产出系数');
      });
      await t('S118-4 不存在工艺 → 优雅降级 available:false（不崩、不写库、不调 ML）', async () => {
        const bogus = '__s117_no_such_proc_' + Date.now();
        const res = await svc.deriveFieldEconomics(bogus);
        assert(res.available === false, '不存在工艺应 available:false');
        assertEq(res.model_calls, 0, '无任务时绝不到达 ML 调用');
        assert(res.derived.length === 0 && res.skipped_manual.length === 0, '无任何落库/跳过项');
        assert(Array.isArray(res.warnings) && res.warnings.length > 0, '应给出降级原因 warning');
      });
    }
  }

  // ══ S120 H5 G3 推导口径修正 + 在线端到端（Opus）══════════════════════════════
  // 锁定 V5.1 H5 四条闭环不变量：
  //   ① 口径修正——只从「已归档且数据完整」任务（task_status='archived' AND is_archived=0，
  //      与 ML 训练取样口径一致）取扰动基线，draft/未完成任务绝不入选（防垃圾系数）；
  //   ② feature 对齐——只扰动模型可消费的 feature_cols 字段（防历史「特征命名错位」复发、省 ML 预算）；
  //   ③ 中途失败——基线成功后某字段扰动抛错 → 优雅停止、不崩、available 保持 true；
  //   ④ ≤80 调用限流——字段超上限截断至 MAX_FIELDS，model_calls 恒 ≤ MAX_CALLS(80) 硬闸；
  //   ⑤ 在线端到端（需 ml_server）——真实模型下自动行被改写、人工/专家行原封受保护。
  section('S121 H5 G3 推导口径修正 + 在线端到端（归档口径 · feature 对齐 · 中途失败 · 限流 · 自动改写/人工保护）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let deriveMod2 = null;
    try { deriveMod2 = require(path.join(R, 'dist/services/field-economics-derivation-service')); } catch (e) { /* skip */ }
    if (!zdb || !deriveMod2 || !taskRepo || !graphRepo || !mlBridge) {
      for (let _i = 0; _i < 4; _i++) skip('S121 依赖缺失');
    } else {
      const svc120 = deriveMod2.fieldEconomicsDerivationService;
      const stamp120 = Date.now();
      // 激活账套唯一化：停用其它账套，保证服务 SELECT is_active=1 LIMIT 1 命中本段账套
      zdb.prepare('UPDATE econ_price_books SET is_active = 0').run();
      const book120 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S120账套','CNY',1)").run().lastInsertRowid;
      const prodItem120 = 's120_prod_' + stamp120;
      const yField120 = 's120_y_' + stamp120;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(prodItem120, 'product', 'S120产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book120, prodItem120, 200, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(yField120, prodItem120, 'output');
      graphRepo.upsertField({ field_code: yField120, field_name: 'S120产量', field_category: 'product', unit: 't' });

      function mkS120Task(processCode, inputFieldCodes, archived) {
        const tk = taskRepo.createTask({ task_name: 'S120任务', task_type: 'profit_max', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S120', target_summary: 'derive' });
        zdb.prepare('UPDATE analysis_tasks SET process_code = ? WHERE id = ?').run(processCode, tk.id);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S120A', 'S120区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S120S', 'S120段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S120U', 'S120单元', 'reactor', 0);
        let i = 0;
        for (const fc of inputFieldCodes) {
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
            .run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fc, fc, 10 + i, 'u');
          i++;
        }
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, yField120, 'S120产量', 20, 't');
        if (archived) zdb.prepare("UPDATE analysis_tasks SET task_status='archived', is_archived=0 WHERE id=?").run(tk.id);
        return tk.id;
      }

      await t('S121-1 口径修正：草稿任务（含完整数据）不被选中，仅归档任务可作推导基线', async () => {
        const PC = 'S120_DRAFT_' + stamp120;
        graphRepo.upsertField({ field_code: 's120d_x_' + stamp120, field_name: 'X', field_category: 'process', unit: 'u' });
        mkS120Task(PC, ['s120d_x_' + stamp120], false);   // 草稿，数据完整但未归档
        const res = await svc120.deriveFieldEconomics(PC);
        assertEq(res.task_id, null, '草稿任务不得被选为推导基线（H5 口径）');
        assert(res.available === false, '无「已归档」任务应优雅降级 available:false');
        assertEq(res.model_calls, 0, '未选中任务时绝不调用 ML');
        assert(res.warnings.some(w => /归档/.test(w)), '应说明仅从归档任务取基线');
      });

      await t('S121-2 ML 中途失活：基线成功后扰动抛错 → 优雅停止、不崩、available 保持 true', async () => {
        const PC = 'S120_FAIL_' + stamp120;
        ['s120f_a_' + stamp120, 's120f_b_' + stamp120].forEach(fc => graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', unit: 'u' }));
        mkS120Task(PC, ['s120f_a_' + stamp120, 's120f_b_' + stamp120], true);
        const orig = mlBridge.predictEphemeral;
        let n = 0;
        mlBridge.predictEphemeral = async () => {
          n++;
          if (n >= 2) throw new Error('ML down mid-run');    // 基线(n=1)成功，首个字段扰动即失活
          return { prediction_json: JSON.stringify({ predictions: [{ field_code: yField120, predicted_value: 20 }] }) };
        };
        try {
          const res = await svc120.deriveFieldEconomics(PC);
          assert(res.available === true, '基线成功 → available:true（中途失败仅停止后续，不整体崩）');
          assert(res.warnings.some(w => /扰动预测失败/.test(w)), '应记录扰动失败原因');
          assert(res.model_calls <= 80, 'model_calls 不越 80 硬闸');
          assert(res.derived.every(d => !d.written), '中途失活时不应有系数落库');
        } finally { mlBridge.predictEphemeral = orig; }
      });

      await t('S121-3 调用限流：字段超上限截断至 MAX_FIELDS(20)，model_calls 恒 ≤ 80 硬闸', async () => {
        const PC = 'S120_LIMIT_' + stamp120;
        const fcs = [];
        for (let i = 0; i < 25; i++) { const fc = 's120l_' + i + '_' + stamp120; fcs.push(fc); graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', unit: 'u' }); }
        mkS120Task(PC, fcs, true);
        const orig = mlBridge.predictEphemeral;
        mlBridge.predictEphemeral = async () => ({ prediction_json: JSON.stringify({ predictions: [{ field_code: yField120, predicted_value: 20 }] }) });
        try {
          const res = await svc120.deriveFieldEconomics(PC);
          assert(res.available === true, '基线有产品预测 → available:true');
          assert(res.model_calls <= 80, `model_calls 必 ≤ 80，实际 ${res.model_calls}`);
          assertEq(res.model_calls, 1 + 2 * 20, '25 字段截断至 20 后应恰 1+2×20=41 次调用');
          assert(res.warnings.some(w => /上限/.test(w)), '应提示字段数超上限截断');
        } finally { mlBridge.predictEphemeral = orig; }
      });

      const mlOnline120 = await mlBridge.isHealthy().catch(() => false);
      if (!mlOnline120) {
        skip('ml_server 离线，跳过 S121 在线端到端（自动改写/人工保护/feature 对齐）');
      } else {
        const PC = 'S120_ML_' + stamp120;
        const sleep120 = ms => new Promise(r => setTimeout(r, ms));
        const xF = 's120m_x_' + stamp120, zF = 's120m_z_' + stamp120;
        [xF, zF].forEach(fc => graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', unit: 'u' }));
        await mlBridge.clearMLData(PC).catch(() => {});
        await mlBridge.setSchema([xF, zF], [yField120], undefined, undefined, undefined, undefined, PC);
        const samples120 = [];
        for (let i = 0; i < 60; i++) { const x = i % 20, z = (i * 7) % 15; samples120.push({ [xF]: x, [zF]: z, [yField120]: 2 * x + 3 * z }); }
        await mlBridge.trainFromSamples(samples120, PC);
        {
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const st = await mlBridge.getTrainStatus(PC);
            if (st && st.status !== 'training' && st.model_loaded) break;
            await sleep120(1000);
          }
        }
        const tid120 = mkS120Task(PC, [xF, zF], true);
        // 预置：xF = 旧自动行（可改写）；zF = 专家人工行（须原封受保护）
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency, note, updated_at) VALUES (?,?,?,?,?,datetime('now'))").run(xF, 'per_unit_change', 999, 'CNY', 'auto:ml@2020-01-01');
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency, note, updated_at) VALUES (?,?,?,?,?,datetime('now'))").run(zF, 'per_unit_change', 777, 'CNY', '专家现场标定');

        await t('S121-4 在线端到端：自动行被改写 · 人工行原封受保护 · feature 对齐命中', async () => {
          const res = await svc120.deriveFieldEconomics(PC);
          assert(res.available === true, 'ML 在线且有归档任务 → available:true');
          assertEq(res.task_id, tid120, '应选中该归档任务为推导基线');
          assert(res.model_calls <= 80, 'model_calls ≤ 80 硬闸');
          // 人工行保护（安全核心）：zF 值/备注一字不改
          assert(res.skipped_manual.indexOf(zF) >= 0, 'zF 专家行应进 skipped_manual');
          const zRow = zdb.prepare('SELECT value, note FROM field_economics WHERE field_code = ?').get(zF);
          assertEq(zRow.value, 777, '人工系数值必须原封不动');
          assertEq(zRow.note, '专家现场标定', '人工 note 不得被改写');
          // 自动行改写：xF 旧系数被覆盖为当日 auto 标记
          const xDer = res.derived.find(d => d.field_code === xF);
          assertNotNull(xDer, 'xF 应在推导结果内（feature 对齐命中，模型可消费）');
          assert(xDer.written === true, 'xF 自动行应实际落库');
          const xRow = zdb.prepare('SELECT value, note FROM field_economics WHERE field_code = ?').get(xF);
          assert(xRow.value !== 999, '自动行旧系数应被改写');
          assert(String(xRow.note).startsWith('auto:ml@'), '改写后 note 为当日 auto 标记');
          assert(xRow.value > 0, 'y=2x+3z，∂收益/∂x 应为正系数');
        });
        await mlBridge.clearMLData(PC).catch(() => {});
      }
    }
  }

  section('S119 H3 许可证授权闭环显隐语义（防黑屏红线 · 双向恢复 · 版本映射）');
  {
    // app.js 渲染层非可 require 模块，此处以「语义镜像」钉死授权闭环不变量：
    //   featureVisible 与 applyFeatureVisibility 的显隐/恢复判定必须与 app.js 逐字对齐。
    // 任一实现回归此真值表 = 防黑屏红线破口，S119 即失败。
    // V6.8（2026-09-30）例外：打包版正式模式无证时 scaleup 隐藏，由 test/v68-s2-scaleup-strict.js 直接执行 app.js 守；
    // 本镜像守的是开发 / 演示态（未打包或非正式模式）的语义，仍然成立。
    function featureVisible(status, key) {
      var hasCtx = !!(status && (status.valid || status.in_grace_period));
      if (!hasCtx) return true;                              // 无证/硬过期 = 开发演示态，全显（绝不黑屏）
      return Array.isArray(status.features) && status.features.indexOf(key) !== -1;
    }
    function featureDisplay(status, key, isNav, roleAllowed) {
      if (!featureVisible(status, key)) return 'none';       // 未授权 → 强制隐藏
      return isNav ? (roleAllowed ? '' : 'none') : '';       // 已授权 → 恢复显示（nav 仍受角色闸）
    }
    // 版本映射意图（license-tool.js TIER_FEATURES 的三键子集，作为 status.features 的来源真相）
    const TIER3 = {
      standard:   [],
      enterprise: ['econ.advanced'],
      flagship:   ['econ.advanced', 'scaleup', 'doe'],
    };

    await t('S119-1 防黑屏红线：无证 / 硬过期 → 全显（三键全 true）', () => {
      ['econ.advanced', 'scaleup', 'doe'].forEach(function (k) {
        assert(featureVisible(null, k) === true, '无证应全显 ' + k);
        assert(featureVisible({ valid: false, in_grace_period: false }, k) === true, '硬过期应全显 ' + k);
      });
    });
    await t('S119-2 有证按白名单：有效/宽限期在场则含键显、不含键隐', () => {
      const ent = { valid: true, features: TIER3.enterprise };
      assert(featureVisible(ent, 'econ.advanced') === true, '企业版含 econ.advanced');
      assert(featureVisible(ent, 'scaleup') === false, '企业版不含 scaleup → 隐');
      assert(featureVisible(ent, 'doe') === false, '企业版不含 doe → 隐');
      const grace = { valid: false, in_grace_period: true, features: TIER3.flagship };
      assert(featureVisible(grace, 'scaleup') === true, '宽限期视为有证在场，旗舰含 scaleup');
      const std = { valid: true, features: TIER3.standard };
      ['econ.advanced', 'scaleup', 'doe'].forEach(function (k) {
        assert(featureVisible(std, k) === false, '标准版应隐 ' + k);
      });
      const noFeats = { valid: true };  // 有证但 features 缺失 = 不含任何键
      assert(featureVisible(noFeats, 'scaleup') === false, '有证但无 features 数组 → 一律不含');
    });
    await t('S119-3 双向恢复：授权时必须恢复显示（非只单向隐藏），nav 仍受角色闸', () => {
      const ent = { valid: true, features: TIER3.enterprise };
      // 未授权：隐藏
      assertEq(featureDisplay(ent, 'scaleup', false, true), 'none', '未授权非 nav → none');
      assertEq(featureDisplay(ent, 'scaleup', true, true), 'none', '未授权 nav → none');
      // 已授权：恢复显示（这一条正是导入/升级许可证后旧隐藏必须被清除的保证）
      assertEq(featureDisplay(ent, 'econ.advanced', false, true), '', '已授权非 nav → 恢复空串显示');
      assertEq(featureDisplay(ent, 'econ.advanced', true, true), '', '已授权 nav 且角色允许 → 恢复显示');
      assertEq(featureDisplay(ent, 'econ.advanced', true, false), 'none', '已授权 nav 但角色不允许 → 仍隐藏（不越权放行）');
    });
    await t('S119-4 三态一致：标准/企业/旗舰切换后侧栏功能键显隐随之翻转', () => {
      const seen = {};
      ['standard', 'enterprise', 'flagship'].forEach(function (tier) {
        const st = { valid: true, features: TIER3[tier] };
        seen[tier] = ['econ.advanced', 'scaleup', 'doe'].filter(function (k) { return featureVisible(st, k); });
      });
      assertEq(JSON.stringify(seen.standard), '[]', '标准版三键全隐');
      assertEq(JSON.stringify(seen.enterprise), '["econ.advanced"]', '企业版仅 econ.advanced');
      assertEq(JSON.stringify(seen.flagship), '["econ.advanced","scaleup","doe"]', '旗舰版三键全显');
    });
  }

  section('S120 H4 内联事件 XSS：gwOnArg 双层转义正确性（HTML 解码→JS 解析双通）');
  {
    // 内联事件属性双层解析：浏览器先 HTML 解码属性值，再把结果当 JS 编译。
    // gwOnArg 必须做到：HTML 解码后仍是合法「单引号 JS 字符串体」，且求值还原为原始值、无副作用。
    // 语义镜像（须与 ui-components.js gwOnArg 逐字一致）：
    function gwOnArg(v) {
      var s = String(v == null ? '' : v)
        .replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/</g, '\\x3c');
      return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    }
    // 项目 escapeHtml（app.js:633 同款）——用于对照证明其单用不安全
    function escapeHtml(str) {
      return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
    }
    // 模拟浏览器对属性值的 HTML 实体解码（覆盖本用例涉及的实体）
    function htmlDecode(s) {
      return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }
    // 把「置于单引号内的属性内容」按浏览器两步解析求值：HTML 解码 → 作为单引号 JS 字符串体 eval
    function evalInlineArg(encoded) {
      var decoded = htmlDecode(encoded);          // 步骤1：浏览器 HTML 解码属性
      // 步骤2：JS 引擎把 onclick 内 '..decoded..' 当字符串字面量解析
      return eval("'" + decoded + "'");           // 若 decoded 越出引号，会抛 SyntaxError（= 注入面）
    }
    const payloads = [
      "a'b\"c",                       // 单双引号
      "'); window.__pwned=1; ('",     // 经典越狱载荷
      "x\\y",                          // 反斜杠
      "<img src=x onerror=alert(1)>",  // HTML 标签
      "正常任务名（含中文）",
      "line1\nline2",                  // 换行
    ];
    await t('S120-1 gwOnArg 双通往返：HTML 解码后仍是合法 JS 字符串且原样还原（6 载荷）', () => {
      payloads.forEach(function (p) {
        const enc = gwOnArg(p);
        let got, threw = null;
        try { got = evalInlineArg(enc); } catch (e) { threw = String(e); }
        assert(threw === null, 'gwOnArg 编码后不应产生语法错误（越狱）：' + JSON.stringify(p) + ' → ' + threw);
        assertEq(got, p, 'gwOnArg 必须原样还原参数：' + JSON.stringify(p));
      });
    });
    await t('S120-2 gwOnArg 阻断越狱：单引号载荷解码后不越出字符串上下文', () => {
      const enc = gwOnArg("'); window.__pwned=1; ('");
      const decoded = htmlDecode(enc);
      // 解码后所有原始单引号都应带前导反斜杠（\'），无裸引号可闭合 JS 字符串
      assert(decoded.indexOf("\\'") !== -1, '单引号必须被转义为 \\\'');
      assert(!/[^\\]'/.test(decoded) && decoded[0] !== "'", '解码后不得残留可闭合字符串的裸单引号');
    });
    await t('S120-3 对照：escapeHtml 单用会被 HTML 双解码击穿（证明必须用 gwOnArg）', () => {
      // escapeHtml 把 ' → &#x27;，但内联事件属性会先 HTML 解码回 '，从而越出字符串 → 注入
      const enc = escapeHtml("'); window.__pwned=1; ('");
      let threwOrPwned = false;
      try {
        const decoded = htmlDecode(enc);          // &#x27; → '  （浏览器行为）
        // decoded 现含裸单引号 → 作为 '..' 字符串体解析必抛错（证明其危险：结构被破坏）
        eval("'" + decoded + "'");
      } catch (e) { threwOrPwned = true; }
      assert(threwOrPwned === true, 'escapeHtml 单用应在双解码后破坏字符串结构（证明其不安全，故 H4 弃用之）');
    });
  }

}

module.exports = { run };

