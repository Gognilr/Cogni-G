'use strict';

/** S80/S81/S83/S82/S84 放大三级数据、推演、经济性、风险筛查与拓扑差异领域测试。 */
async function run(ctx) {
  const { R, path, dbMod, taskRepo, mlBridge, section, t, skip, assert, assertEq, assertGt, assertNotNull, economicsOnline } = ctx;

  section('S80 V4.0 B1 研发放大三级数据管理（项目 / 三级档案 / 去重 / 级联删除）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc80 = null;
    try { ({ scaleupService: scaleupSvc80 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc80) {
      for (let _i = 0; _i < 3; _i++) skip('S80 依赖缺失');
    } else {
      const stamp80 = Date.now();
      const pcLab80 = 'S80_LAB_' + stamp80;
      const pcPilot80 = 'S80_PILOT_' + stamp80;
      const pcProd80 = 'S80_PROD_' + stamp80;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcLab80, 'S80小试工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcPilot80, 'S80中试工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcProd80, 'S80生产工艺');
      let project80 = null;

      await t('S80-1 create/list/getProject：新项目默认 lab/pilot/prod 三级为空', () => {
        project80 = scaleupSvc80.createProject({ name: 'S80放大项目', description: 'S80三级档案' });
        assert(project80 && project80.id, '应返回项目 id');
        const detail = scaleupSvc80.getProject(project80.id);
        assertNotNull(detail, '应能读回项目详情');
        assertEq(detail.name, 'S80放大项目', '项目名称应保留');
        assert(detail.levels && detail.levels.lab === null && detail.levels.pilot === null && detail.levels.prod === null, '三级档案初始为空');
        const listed = scaleupSvc80.listProjects().find(x => x.id === project80.id);
        assertNotNull(listed, '项目列表应包含新项目');
        assertEq(listed.level_count, 0, '新项目 level_count=0');
      });

      await t('S80-2 upsertLevel：三级档案绑定工艺，重复 upsert 不新增重复行', () => {
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'lab', process_code: pcLab80, scale_basis: { volume_m3: 1 }, dataset_note: 'lab ok' });
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'pilot', process_code: pcPilot80, scale_basis: { volume_m3: 10 }, dataset_note: 'pilot ok' });
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'prod', process_code: pcProd80, scale_basis: { volume_m3: 100 }, dataset_note: 'prod ok' });
        scaleupSvc80.upsertLevel({ project_id: project80.id, level: 'lab', process_code: pcLab80, scale_basis: { volume_m3: 2, throughput_tph: 3 }, dataset_note: 'lab updated' });
        const detail = scaleupSvc80.getProject(project80.id);
        assertNotNull(detail, '应能读回三级档案详情');
        assertEq(detail.levels.lab.process_code, pcLab80, 'lab 绑定小试工艺');
        assertEq(detail.levels.pilot.process_code, pcPilot80, 'pilot 绑定中试工艺');
        assertEq(detail.levels.prod.process_code, pcProd80, 'prod 绑定生产工艺');
        const labBasis = JSON.parse(detail.levels.lab.scale_basis_json || '{}');
        assertEq(labBasis.volume_m3, 2, '重复 upsert 应更新规模基准');
        assertEq(detail.levels.lab.dataset_note, 'lab updated', '重复 upsert 应更新数据状态');
        const cnt = zdb.prepare("SELECT COUNT(*) AS n FROM scaleup_levels WHERE project_id=? AND level='lab'").get(project80.id).n;
        assertEq(cnt, 1, '同项目同级别只能有一行');
        const listed = scaleupSvc80.listProjects().find(x => x.id === project80.id);
        assertEq(listed.level_count, 3, '项目列表 level_count 应按三级档案去重计数');
      });

      await t('S80-3 F7：仅无事实草稿可删除；有 run 的项目必须归档保留证据', () => {
        zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?, ?, ?, ?, ?, ?)')
          .run(project80.id, 'lab', 'pilot', 10, JSON.stringify({ s80_y: { mean: 1, ci_low: 0, ci_high: 2 } }), 0);
        const del = scaleupSvc80.deleteProject(project80.id);
        assertEq(del.archived, true, '有 run 的项目必须转归档');
        const projectLeft = zdb.prepare('SELECT COUNT(*) AS n FROM scaleup_projects WHERE id=?').get(project80.id).n;
        const levelLeft = zdb.prepare('SELECT COUNT(*) AS n FROM scaleup_levels WHERE project_id=?').get(project80.id).n;
        const runLeft = zdb.prepare('SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=?').get(project80.id).n;
        assertEq(projectLeft, 1, '项目事实应保留');
        assertEq(levelLeft, 3, '三级档案应保留');
        assertEq(runLeft, 1, '推演记录应保留');
        assertEq(zdb.prepare('SELECT status FROM scaleup_projects WHERE id=?').get(project80.id).status, 'archived', '项目应归档');
        const empty = scaleupSvc80.createProject({ name: 'S80空草稿' });
        const emptyDel = scaleupSvc80.deleteProject(empty.id);
        assertEq(emptyDel.deleted, true, '无事实 active 草稿仍允许物理删除');
      });
    }
  }

  // ══ S81 V4.0 B2 放大推演 ══════════════════════════════════════════════════
  // scaleup-service：CI 强制输出 / ratio↑→CI 变宽 / 超外推域 ood=1 / 未绑工艺阻断（红线二）。
  section('S81 V4.0 B2 放大推演（CI 放大 / OOD 外推警示 / 落库回看）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc81 = null;
    try { ({ scaleupService: scaleupSvc81 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    const mlOnline81 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!zdb || !scaleupSvc81 || !mlBridge || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('S81 依赖缺失');
    } else if (!mlOnline81) {
      for (let _i = 0; _i < 4; _i++) skip('ml_server 离线，跳过 S81 端到端');
    } else {
      const sleep81 = ms => new Promise(r => setTimeout(r, ms));
      // ⚠ 隔离工艺码必须带时间戳，理由同 S64/S78。
      const PC = 'S81_PC_' + Date.now();
      await mlBridge.clearMLData(PC).catch(() => {});
      await mlBridge.setSchema(['s81_x1', 's81_x2'], ['s81_y'], undefined, undefined, undefined, undefined, PC);
      const samples81 = [];
      // 旧夹具的 x2=i%5 与 x1=i%10 完全耦合，(6,2) 从未出现在训练联合域内；同时
      // 40 条样本不足以稳定生成 H5 校准/评估区间。这里覆盖 10x8 联合网格并保留
      // 小幅确定性残差，使 (6,2) 是有直接样本支撑的域内点，而非绕过 OOD 门。
      for (let i = 0; i < 120; i++) {
        const x1 = i % 10;
        const x2 = Math.floor(i / 10) % 8;
        samples81.push({ s81_x1: x1, s81_x2: x2, s81_y: 2 * x1 + x2 + ((i % 7) - 3) * 0.03 });
      }
      await mlBridge.trainFromSamples(samples81, PC);
      {
        const t0 = Date.now();
        while (Date.now() - t0 < 60000) {
          const st = await mlBridge.getTrainStatus(PC);
          if (st && st.status !== 'training' && st.model_loaded) break;
          await sleep81(1000);
        }
      }
      // from 级任务（四层链带两个特征值）
      const tk81 = taskRepo.createTask({ task_name: 'S81放大', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'scaleup' });
      zdb.prepare("UPDATE analysis_tasks SET process_code=?, task_status='result_generated', analysis_completed_at=datetime('now') WHERE id=?").run(PC, tk81.id);
      const da81 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk81.id, 'S81A', 'S81装置区', 0);
      const sg81 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk81.id, da81.lastInsertRowid, 'S81S', 'S81工段', 0);
      const un81 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk81.id, sg81.lastInsertRowid, 'S81U', 'S81单元', 'reactor', 0);
      const insMv81 = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)');
      insMv81.run(tk81.id, sg81.lastInsertRowid, un81.lastInsertRowid, 's81_x1', 'S81特征1', 5);
      insMv81.run(tk81.id, sg81.lastInsertRowid, un81.lastInsertRowid, 's81_x2', 'S81特征2', 2);
      // 项目 + 三级档案（lab 1m³ → pilot 5m³ → prod 100m³，prod 超 10× 外推域）
      const pj81 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S81项目')").run().lastInsertRowid;
      const insLv81 = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
      insLv81.run(pj81, 'lab', PC, JSON.stringify({ volume_m3: 1 }));
      insLv81.run(pj81, 'pilot', PC, JSON.stringify({ volume_m3: 5 }));
      insLv81.run(pj81, 'prod', PC, JSON.stringify({ volume_m3: 100 }));

      let runPilot = null, runProd = null;

      await t('S81-1 runScaleup：强制输出 CI、predict_json 落库可回看', async () => {
        runPilot = await scaleupSvc81.runScaleup(Number(pj81), 'lab', 'pilot', { s81_x1: 6 });
        assert(runPilot.ok, `推演应成功：${runPilot.error || ''}`);
        assert(Math.abs(runPilot.scale_ratio - 5) < 1e-9, 'scale_ratio = 5/1');
        const p = runPilot.predictions.s81_y;
        assertNotNull(p, '应有目标 s81_y 预测');
        assert(p.ci_low <= p.mean && p.mean <= p.ci_high, 'CI 必须包住均值');
        assert(p.ci_high > p.ci_low, 'CI 宽度必须 > 0（禁止点估计）');
        const row = zdb.prepare('SELECT * FROM scaleup_runs WHERE id=?').get(runPilot.run_id);
        assertNotNull(row, '推演记录应落库');
        const pj = JSON.parse(row.predict_json);
        assert(pj.s81_y && typeof pj.s81_y.ci_low === 'number' && typeof pj.s81_y.ci_high === 'number', '落库 predict_json 必须含 CI');
        const snap = JSON.parse(row.run_snapshot_json);
        assertEq(snap.schema_version, 1, 'P3 run 应固化版本化上下文快照');
        assert(Array.isArray(snap.levels) && snap.levels.length === 3, 'P3 快照应固化三级档案');
        const listed = scaleupSvc81.listRuns(Number(pj81));
        assert(listed.some(r => r.id === runPilot.run_id), 'listRuns 应可回看');
      });

      await t('S81-1a P3 基准任务拒绝草稿/空数据且候选按完成时间过滤', async () => {
        const draft = taskRepo.createTask({ task_name: 'S81草稿', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'draft' });
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, draft.id);
        const candidates = scaleupSvc81.listBasisTasks(Number(pj81), 'lab');
        assert(candidates.some(x => x.id === tk81.id), '已分析且有数值的任务应可选');
        assert(!candidates.some(x => x.id === draft.id), '草稿/空数据任务不得作为基准任务');
        const rejected = await scaleupSvc81.runScaleup(Number(pj81), 'lab', 'pilot', {}, draft.id);
        assert(!rejected.ok && /尚未达到可分析状态/.test(rejected.error || ''), '显式草稿基准任务必须被阻断');
      });

      await t('S81-2 scale_ratio 增大 → CI 变宽', async () => {
        runProd = await scaleupSvc81.runScaleup(Number(pj81), 'lab', 'prod', { s81_x1: 6 });
        assert(runProd.ok, `prod 级推演应成功：${runProd.error || ''}`);
        const w1 = runPilot.predictions.s81_y.ci_high - runPilot.predictions.s81_y.ci_low;
        const w2 = runProd.predictions.s81_y.ci_high - runProd.predictions.s81_y.ci_low;
        assertGt(w2, w1, `ratio 100 的 CI 应宽于 ratio 5（${w2} vs ${w1}）`);
      });

      await t('S81-3 超可信外推域（100×>10×）→ ood=1 + 外推警示', async () => {
        assert(runProd.ood === true, '超外推域应置 OOD');
        assert((runProd.warnings || []).some(w => /外推|超出/.test(w)), '应有外推警示文案');
        const row = zdb.prepare('SELECT ood FROM scaleup_runs WHERE id=?').get(runProd.run_id);
        assertEq(row.ood, 1, '落库 ood=1');
      });

      await t('S81-4 未绑定工艺的级别 → 阻断（不静默落默认工艺）', async () => {
        const pj2 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S81无工艺')").run().lastInsertRowid;
        insLv81.run(pj2, 'lab', null, JSON.stringify({ volume_m3: 1 }));
        insLv81.run(pj2, 'pilot', PC, JSON.stringify({ volume_m3: 5 }));
        const res = await scaleupSvc81.runScaleup(Number(pj2), 'lab', 'pilot', {});
        assert(!res.ok, '未绑定工艺应失败');
        assert(/未绑定工艺|阻断/.test(res.error || ''), '错误信息应明示阻断原因');
      });

      await mlBridge.clearMLData(PC).catch(() => {});
    }
  }

  // ══ S83 V4.0 B4 放大经济性评估 ═══════════════════════════════════════════
  section('S83 V4.0 B4 放大经济性评估（预测量覆盖 / 现产对照 / ROI / econ_json）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc83 = null;
    try { ({ scaleupService: scaleupSvc83 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    // E2/T2-5：assessEcon 本身就是经济核算逻辑，T2-1 已在其内加 isEconomicsEnabled() 前置
    // 拦截（关闭态 throw），S83 测的正是其真实数值行为，整段移交 verify:econ。
    if (!economicsOnline) {
      for (let _i = 0; _i < 2; _i++) skip('S83 经济模块已下线（见 verify:econ）');
    } else if (!zdb || !scaleupSvc83 || !taskRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S83 依赖缺失');
    } else {
      const stamp83 = Date.now();
      const pc83 = 'S83_PC_' + stamp83;
      const pc83NoGolden = 'S83_NG_' + stamp83;
      const prodField83 = 's83_prod_' + stamp83;
      const energyField83 = 's83_energy_' + stamp83;
      const prodItem83 = 's83_product_' + stamp83;
      const energyItem83 = 's83_energy_item_' + stamp83;
      const book83 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S83账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc83, 'S83生产工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc83NoGolden, 'S83无黄金批次工艺');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(prodItem83, 'product', 'S83产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(energyItem83, 'energy', 'S83能耗', 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book83, prodItem83, 50, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book83, energyItem83, 1, 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(prodField83, prodItem83, 'output');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(energyField83, energyItem83, 'consume');

      function mkS83Task(processCode, name) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S83', target_summary: 'scaleup econ' });
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(processCode, tk.id);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S83A', 'S83装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S83S', 'S83工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S83U', 'S83单元', 'unit', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
          .run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, energyField83, 'S83能耗', 100, 'kWh');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)')
          .run(tk.id, prodField83, 'S83产品产量', 10, 't');
        return tk;
      }

      const currentTask83 = mkS83Task(pc83, 'S83现产黄金批次');
      const noGoldenTask83 = mkS83Task(pc83NoGolden, 'S83无黄金批次基线');
      zdb.prepare("INSERT INTO golden_batches (task_id, label, pinned_at, is_active) VALUES (?, 'S83现产', datetime('now'), 1)").run(currentTask83.id);
      const project83 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S83放大项目')").run().lastInsertRowid;
      const project83NoGolden = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S83无黄金对照项目')").run().lastInsertRowid;
      const predict83 = JSON.stringify({
        [prodField83]: { mean: 15, ci_low: 14, ci_high: 16 },
        [energyField83]: { mean: 80, ci_low: 70, ci_high: 90 }
      });
      const insLevel83 = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
      insLevel83.run(project83, 'lab', pc83, JSON.stringify({ volume_m3: 1 }));
      insLevel83.run(project83, 'prod', pc83, JSON.stringify({ volume_m3: 10 }));
      insLevel83.run(project83NoGolden, 'lab', pc83NoGolden, JSON.stringify({ volume_m3: 1 }));
      insLevel83.run(project83NoGolden, 'prod', pc83NoGolden, JSON.stringify({ volume_m3: 10 }));
      const run83 = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?,?,?,?,?,?)')
        .run(project83, 'lab', 'prod', 10, predict83, 0).lastInsertRowid;
      const run83NoGolden = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood) VALUES (?,?,?,?,?,?)')
        .run(project83NoGolden, 'lab', 'prod', 10, predict83, 0).lastInsertRowid;
      assert(noGoldenTask83.id > 0, '无黄金批次基线任务已创建');

      await t('S83-1 assessEcon：预测均值覆盖产品/能耗，现产差额与 ROI 正确并写回 econ_json', () => {
        const res = scaleupSvc83.assessEcon({ run_id: Number(run83), book_id: Number(book83), investment_cny: 2700, annual_factor: 10 });
        assertEq(res.calc.product_revenue, 750, '放大级收入 15t*50');
        assertEq(res.calc.energy_cost, 80, '放大级能耗 80kWh*1');
        assertEq(res.calc.gross_margin, 670, '放大级毛利 750-80');
        assertEq(res.current_margin, 400, '现产黄金批次毛利 10t*50-100');
        assertEq(res.vsCurrentMargin, 270, '对照差额 670-400');
        assertEq(res.annualized_margin_delta, 2700, '年化差额 270*10');
        assertEq(res.roi, 1, 'ROI=2700/2700');
        const row = zdb.prepare('SELECT econ_json FROM scaleup_runs WHERE id=?').get(run83);
        const saved = JSON.parse(row.econ_json);
        assertEq(saved.calc.gross_margin, 670, 'econ_json 应写回评估结果');
      });

      await t('S83-2 assessEcon：无同工艺黄金批次时仍给放大级毛利，ROI/对照降级为空', () => {
        const res = scaleupSvc83.assessEcon({ run_id: Number(run83NoGolden), book_id: Number(book83) });
        assertEq(res.calc.gross_margin, 670, '无黄金批次不影响放大级毛利核算');
        assertEq(res.current_margin, null, '无现产对照时 current_margin=null');
        assertEq(res.vsCurrentMargin, null, '无现产对照时差额=null');
        assertEq(res.roi, null, '无投资/无差额时 ROI=null');
        assert(res.warnings.some(w => /暂无.*黄金批次/.test(w)), '应提示缺少黄金批次对照');
      });
    }
  }

  // ══ S82 V4.0 B3 / V5.6 P2 放大风险筛查（未校准指数 / 越界尾部指标 / 设备越限，离线）═══
  section('S82 放大风险筛查（未校准指数 / 越界尾部指标 / 设备越限）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc82 = null;
    try { ({ scaleupService: scaleupSvc82 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc82) {
      for (let _i = 0; _i < 2; _i++) skip('S82 依赖缺失');
    } else {
      const stamp82 = Date.now();
      const pc82 = 'S82_PC_' + stamp82;
      const yField82 = 's82_y_' + stamp82;         // 目标（有物理极值）
      const zField82 = 's82_z_' + stamp82;         // 目标（无物理极值）
      const pressField82 = 's82_press_' + stamp82; // 工况点：压力，越管线设计压力
      const tempField82 = 's82_temp_' + stamp82;   // 工况点：温度，使用 K 输入后归一到 ℃ 再查节点/介质
      const n1 = 'S82N1_' + stamp82;
      const n2 = 'S82N2_' + stamp82;
      const n3 = 'S82N3_' + stamp82;

      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc82, 'S82放大风险工艺');
      // 图谱：两节点（n1 带 max_temp=180 约束）+ 一条边（设计压力 3.0MPa / 设计温度 350℃ / 介质 toluene）
      const insNode = zdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, physical_constraints_json, process_code, is_active) VALUES (?,?,?,?,?,1)');
      insNode.run(n1, 'reactor', 'S82反应器', JSON.stringify({ max_temp: 180 }), pc82);
      insNode.run(n2, 'tank', 'S82储罐', null, pc82);
      insNode.run(n3, 'tank', 'S82无关储罐', null, pc82);
      zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, is_active) VALUES (?,?,?,?,?,?,?,1)')
        .run('S82E1_' + stamp82, n1, n2, 'material', 'toluene', 3.0, 350);
      zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, is_active) VALUES (?,?,?,?,?,?,?,1)')
        .run('S82E2_' + stamp82, n2, n3, 'material', 'unrelated_fuel', 3.0, 350);
      // 物质安全：甲苯闪点 4℃ / 自燃点 480℃
      zdb.prepare('INSERT INTO substance_safety_props (fluid, aliases_json, flash_point_c, autoignition_c, enabled) VALUES (?,?,?,?,1)')
        .run('toluene', JSON.stringify(['甲苯']), 4, 480);
      zdb.prepare('INSERT INTO substance_safety_props (fluid, aliases_json, flash_point_c, autoignition_c, enabled) VALUES (?,?,?,?,1)')
        .run('unrelated_fuel', JSON.stringify(['无关燃料']), 100, 400);
      // 字段量纲：压力/温度（供 fieldKind 判定）
      const insDict = zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit) VALUES (?,?,?,?)');
      insDict.run(pressField82, 'S82压力', 'pressure', 'MPa');
      insDict.run(tempField82, 'S82温度', 'temperature', 'K');
      const insMetric82 = zdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order) VALUES (?,?,0)');
      insMetric82.run(n1, pressField82);
      insMetric82.run(n1, tempField82);
      // 目标 y 的物理极值 [0,105]（均值 100 未越，但 80% CI 反推 σ 后有可观越界尾概率）
      zdb.prepare('INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,?,?,?,1)')
        .run(yField82, 'S82目标Y', 0, 105, 'x');

      const project82 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S82放大风险项目')").run().lastInsertRowid;
      const insLevel82 = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)');
      insLevel82.run(project82, 'lab', pc82, JSON.stringify({ volume_m3: 1 }));
      insLevel82.run(project82, 'prod', pc82, JSON.stringify({ volume_m3: 10 }));

      // run1：有极值目标 + 越限工况点（压力 5>3、473.15K=200℃>180℃ 且 ≥甲苯闪点4℃）
      const predict82 = JSON.stringify({ [yField82]: { mean: 100, ci_low: 90, ci_high: 110 } });
      const point82 = JSON.stringify({ [pressField82]: 5, [tempField82]: 473.15 });
      const run82 = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?,?,?,?,?,?,?)')
        .run(project82, 'lab', 'prod', 10, predict82, 0, point82).lastInsertRowid;
      // run2：无极值目标 + 无工况点（降级路径）
      const run82b = zdb.prepare('INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?,?,?,?,?,?,?)')
        .run(project82, 'lab', 'prod', 10, JSON.stringify({ [zField82]: { mean: 50, ci_low: 45, ci_high: 55 } }), 0, JSON.stringify({})).lastInsertRowid;

      await t('S82-1 assessRisk：未校准风险指数 + 设备/局部介质越限，写回 risk_json', async () => {
        const res = await scaleupSvc82.assessRisk({ run_id: Number(run82), trial_cost_cny: 50000 });
        assert(res.risk_screening_index > 0 && res.risk_screening_index < 1, '风险筛查指数应落 (0,1)');
        assertEq(res.risk_screening_method, 'heuristic_v1');
        assertEq(res.calibrated, false);
        const yRisk = res.target_boundary_risks.find(r => r.field_code === yField82);
        assertNotNull(yRisk, '应有目标 y 的越界风险行');
        assert(yRisk.tail_prob > 0.1, '均值近上界 → 越界尾概率应显著 >0.1');
        assertEq(yRisk.exceeded, false, '均值 100<105 未直接越限');
        // 设备越限：压力越设计压力 + 温度归一后越节点约束 + 仅所属设备相邻介质甲苯触发闪点
        const kinds = res.equipment_risks.map(f => f.kind);
        assert(kinds.includes('edge_pressure'), '压力 5>3 应报 edge_pressure');
        assert(kinds.includes('node_temp_constraint'), '473.15K 归一后 200℃>180℃ 应报 node_temp_constraint');
        assert(kinds.includes('substance_flash'), '473.15K 归一后 200℃≥甲苯闪点4℃ 应报 substance_flash');
        assert(!res.equipment_risks.some(f => f.medium === 'unrelated_fuel'), '字段绑定设备不应比较全流程无关介质');
        // 未勾选敏感度字段 → 不跑 ML
        assertEq(res.sensitivity_available, false, '未勾选字段时敏感度不运行');
        assert(res.warnings.some(w => /未勾选敏感度/.test(w)), '应提示未勾选敏感度字段');
        // 写回 risk_json
        const row = zdb.prepare('SELECT risk_json FROM scaleup_runs WHERE id=?').get(run82);
        const saved = JSON.parse(row.risk_json);
        assertEq(saved.risk_screening_index, res.risk_screening_index, 'risk_json 应写回风险筛查指数');
        assertEq(saved.calibrated, false, 'risk_json 必须声明未校准');
      });

      await t('S82-2 assessRisk：无极值目标 + 无成本 → 尾部指标 0，不推导货币损失，降级不崩', async () => {
        const res = await scaleupSvc82.assessRisk({ run_id: Number(run82b) });
        assert(!Object.prototype.hasOwnProperty.call(res, 'expected_loss_cny'), '未校准风险指数不得推导预期损失');
        assert(res.warnings.some(w => /单次放大试验成本/.test(w)), '应提示未输入试验成本');
        assert(res.warnings.some(w => /industrial_limits|物理极值/.test(w)), '应提示目标未配置物理极值');
        const zRisk = res.target_boundary_risks.find(r => r.field_code === zField82);
        assertNotNull(zRisk, '应有目标 z 行');
        assertEq(zRisk.tail_prob, 0, '无极值 → 尾概率按 0 计');
        assertEq(res.equipment_risks.length, 0, '无工况点字段 → 无设备越限筛查命中');
      });
    }
  }

  // ══ S84 V4.0 B5 三级图谱拓扑差异对比（节点/管线差集 + 变化属性，纯 DB）═══
  section('S84 V4.0 B5 三级图谱拓扑差异对比（node_code 差集 / 变化属性 / 无位号排除）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleupSvc84 = null;
    try { ({ scaleupService: scaleupSvc84 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleupSvc84) {
      for (let _i = 0; _i < 2; _i++) skip('S84 依赖缺失');
    } else {
      const stamp84 = Date.now();
      const pcA = 'S84_A_' + stamp84;
      const pcB = 'S84_B_' + stamp84;
      const pcC = 'S84_C_' + stamp84;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcA, 'S84小试工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcB, 'S84生产工艺');
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pcC, 'S84同工艺');
      const insN = zdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, node_code, physical_constraints_json, process_code, is_active) VALUES (?,?,?,?,?,?,1)');
      const insE = zdb.prepare('INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, design_pressure, design_temperature, is_active) VALUES (?,?,?,?,?,?,?,1)');
      // A（lab）：R-101(max_temp 200) + T-201；边 R-101→T-201 water
      const a1 = 'S84A1_' + stamp84, a2 = 'S84A2_' + stamp84;
      insN.run(a1, 'reactor', 'A反应器', 'R-101', JSON.stringify({ max_temp: 200 }), pcA);
      insN.run(a2, 'tank', 'A储罐', 'T-201', null, pcA);
      insE.run('S84EA_' + stamp84, a1, a2, 'material', 'water', 2.0, 100);
      // B（prod）：R-101(max_temp 250=变化) + P-301(新增)；边 R-101→P-301 water（新增），无 R-101→T-201（缺失）
      const b1 = 'S84B1_' + stamp84, b2 = 'S84B2_' + stamp84;
      insN.run(b1, 'reactor', 'B反应器', 'R-101', JSON.stringify({ max_temp: 250 }), pcB);
      insN.run(b2, 'pump', 'B泵', 'P-301', null, pcB);
      insE.run('S84EB_' + stamp84, b1, b2, 'material', 'water', 3.0, 100);
      // C（同工艺 + 一个无位号节点）
      const c1 = 'S84C1_' + stamp84, c2 = 'S84C2_' + stamp84;
      insN.run(c1, 'reactor', 'C反应器', 'R-1', null, pcC);
      insN.run(c2, 'sensor', 'C无位号', null, null, pcC);

      const projAB = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S84差异项目')").run().lastInsertRowid;
      const projC = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S84同工艺项目')").run().lastInsertRowid;
      const insLv = zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code) VALUES (?,?,?)');
      insLv.run(projAB, 'lab', pcA);
      insLv.run(projAB, 'prod', pcB);
      insLv.run(projC, 'lab', pcC);
      insLv.run(projC, 'prod', pcC);

      await t('S84-1 diffTopology：节点/管线差集正确 + 变化属性逐项列出', () => {
        const d = scaleupSvc84.diffTopology(Number(projAB), 'lab', 'prod');
        assertEq(d.summary.node_added, 1, 'P-301 新增');
        assertEq(d.summary.node_removed, 1, 'T-201 缺失');
        assertEq(d.summary.node_changed, 1, 'R-101 变化');
        assertEq(d.summary.edge_added, 1, 'R-101→P-301 新增');
        assertEq(d.summary.edge_removed, 1, 'R-101→T-201 缺失');
        assertEq(d.summary.edge_changed, 0, '无同键管线变化');
        const rNode = d.nodes.find(n => n.node_code === 'R-101');
        assertNotNull(rNode, '应含 R-101 差异');
        assertEq(rNode.status, 'changed', 'R-101 应为变化');
        assert(rNode.changes.some(c => c.field === 'physical_constraints_json'), 'R-101 变化应含 physical_constraints_json');
        assert(d.nodes.some(n => n.node_code === 'P-301' && n.status === 'added'), 'P-301 应为新增');
        assert(d.nodes.some(n => n.node_code === 'T-201' && n.status === 'removed'), 'T-201 应为缺失');
      });

      await t('S84-2 diffTopology：同工艺无差异 + 无位号节点排除并告警 + 同级别报错', () => {
        const d = scaleupSvc84.diffTopology(Number(projC), 'lab', 'prod');
        assertEq(d.summary.node_added + d.summary.node_removed + d.summary.node_changed, 0, '同工艺应无节点差异');
        assertEq(d.summary.edge_added + d.summary.edge_removed + d.summary.edge_changed, 0, '同工艺应无管线差异');
        assert(d.warnings.some(w => /无位号/.test(w)), '应对无位号节点告警');
        let threw = false;
        try { scaleupSvc84.diffTopology(Number(projC), 'lab', 'lab'); } catch (e) { threw = true; }
        assert(threw, '相同级别对比应报错');
      });
    }
  }

}

module.exports = { run };

