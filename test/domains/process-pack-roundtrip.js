'use strict';

/** S51-S53 ?????????????????????????? */
async function run(ctx) {
  const {
    R, path, fs, db, dbMod, packSvc, graphRepo, taskRepo, processRepo, corpusRepo,
    section, t, skip, assert, assertEq, assertGt, assertNotNull,
  } = ctx;

  // ── S51 多工艺架构阶段 C 样板批 #1 — 延迟焦化带拓扑标准包全链路往返 ──────────
  // 验证「导出（含拓扑）→ 序列化/校验 → 清空图谱 → 导入 → 出图还原」闭环（打通样板批链路，
  // 定型工艺包创作模板）。⚠ 本段销毁性地清空 needle_coke 图谱后重建，须置于全部图谱用例之后。
  section('S51 阶段 C 样板批#1 — 延迟焦化带拓扑包往返');
  if(!packSvc || !graphRepo){ skip('S51 依赖未加载'); }
  else {
    let ncPack = null, ncParsed = null;
    let expNodes = 0, expEdges = 0, expMetrics = 0;

    await t('S51-1 exportPack(needle_coke) 携带完整拓扑 + 知识层 + 领域块', () => {
      ncPack = packSvc.exportPack(db, { pack_name:'延迟焦化标准包', industry:'needle_coke_delayed_coking' }, { processCode:'needle_coke' });
      assertNotNull(ncPack.payload.graph_nodes, '应含 graph_nodes');
      expNodes = ncPack.payload.graph_nodes.length;
      expEdges = (ncPack.payload.graph_edges || []).length;
      expMetrics = (ncPack.payload.node_metrics || []).length;
      assertGt(expNodes, 0, '拓扑节点非空');
      assertGt(expEdges, 0, '拓扑边非空');
      assertGt(expMetrics, 0, '测点绑定非空');
      // 所有导出节点工艺归属正确
      assert(ncPack.payload.graph_nodes.every(n => n.process_code === 'needle_coke'), '导出节点 process_code 均为 needle_coke');
      // 知识层 + 领域块齐全
      assertGt((ncPack.payload.area_defs || []).length, 0, '区域定义非空');
      assertGt((ncPack.payload.field_dictionary || []).length, 0, '字段字典非空');
      assert((ncPack.payload.prompt_domain_block || '').indexOf('针状焦') >= 0, '领域块含针状焦');
      assertEq(ncPack.manifest.process_code, 'needle_coke', 'manifest 标注工艺');
    });

    await t('S51-2 序列化 → 解析往返 sha256 校验通过', () => {
      const text = packSvc.serializePack(ncPack);
      ncParsed = packSvc.parsePackFile(text); // sha256/结构校验失败会抛错
      assertNotNull(ncParsed.payload.graph_nodes);
      assertEq(ncParsed.payload.graph_nodes.length, expNodes, '解析后节点数一致');
    });

    await t('S51-3 清空 needle_coke 图谱（FK 安全顺序）后图谱为空', () => {
      const ncNodeIds = db.prepare("SELECT node_id FROM cp_graph_nodes WHERE process_code='needle_coke'").all().map(r => r.node_id);
      assertGt(ncNodeIds.length, 0, '清空前有 needle_coke 节点');
      const ph = ncNodeIds.map(()=>'?').join(',');
      db.prepare(`DELETE FROM cp_graph_node_metrics WHERE node_id IN (${ph})`).run(...ncNodeIds);
      db.prepare(`DELETE FROM cp_graph_edges WHERE from_node IN (${ph}) OR to_node IN (${ph})`).run(...ncNodeIds, ...ncNodeIds);
      db.prepare("DELETE FROM cp_graph_nodes WHERE process_code='needle_coke'").run();
      const after = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code='needle_coke'").get().n;
      assertEq(after, 0, '清空后无 needle_coke 节点');
    });

    await t('S51-4 importPack 还原拓扑 + 测点绑定（节点/边/测点数与导出一致）', () => {
      const r = packSvc.importPack(db, { manifest: ncParsed.manifest, payload: ncParsed.payload }, { strategy:'skip', packId:'needle-coke-std' });
      assert(r.ok, 'importPack 成功: '+(r.error||''));
      const nodeN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code='needle_coke' AND is_active=1").get().n;
      assertEq(nodeN, expNodes, '还原节点数与导出一致');
      // 边数：导入后 needle_coke 节点间的活动边
      const ncIds = db.prepare("SELECT node_id FROM cp_graph_nodes WHERE process_code='needle_coke'").all().map(r => r.node_id);
      const idset = new Set(ncIds);
      const edgeN = db.prepare("SELECT from_node,to_node FROM cp_graph_edges WHERE is_active=1").all()
        .filter(e => idset.has(e.from_node) && idset.has(e.to_node)).length;
      assertEq(edgeN, expEdges, '还原边数与导出一致');
      const metricN = db.prepare(`SELECT COUNT(*) AS n FROM cp_graph_node_metrics WHERE node_id IN (${ncIds.map(()=>'?').join(',')})`).get(...ncIds).n;
      assertEq(metricN, expMetrics, '还原测点绑定数与导出一致');
    });

    await t('S51-5 C 类强制屏蔽测点 is_external_send=0 随包正确还原', () => {
      const r = db.prepare("SELECT is_external_send FROM cp_graph_node_metrics WHERE field_code='prod_needle_coke_true_density'").get();
      assertNotNull(r, 'C 类测点已还原');
      assertEq(r.is_external_send, 0, 'C 类商业机密测点强制屏蔽态保留');
    });

    await t('S51-6 listAllNodes(needle_coke) 还原后可正常按工艺出图', () => {
      const nodes = graphRepo.listAllNodes('needle_coke');
      assertEq(nodes.length, expNodes, '按工艺过滤出图节点数与导出一致');
      assert(nodes.every(n => n.process_code === 'needle_coke'), '出图节点均属 needle_coke');
    });
  }

  // ── S52 阶段 C 样板批 #2/#3 — 预制工艺包（FCC / 乙烯裂解）导入 + 前缀隔离 ──────
  section('S52 阶段 C 样板批 #2/#3 — 预制工艺包导入');
  if(!packSvc || !graphRepo){ skip('S52 依赖未加载'); }
  else {
    const PACK_DIR = path.join(R, 'resources/industry-packs');
    // 通用：自动发现全部预制包（新增工艺包零改测试即被覆盖）
    const PACK_FILES = fs.existsSync(PACK_DIR) ? fs.readdirSync(PACK_DIR).filter(f => f.endsWith('.cgpack')).sort() : [];
    const parsePack = (f) => packSvc.parsePackFile(fs.readFileSync(path.join(PACK_DIR, f), 'utf-8'));

    await t('S52-1 全部预制 .cgpack（≥2）存在且 sha256/结构/拓扑/字段齐全', () => {
      assertGt(PACK_FILES.length, 1, '至少 2 个预制包');
      for (const f of PACK_FILES) {
        const parsed = parsePack(f); // sha256/结构校验失败抛错
        assert(parsed.manifest.process_code, `${f} manifest 须带 process_code`);
        assertGt((parsed.payload.graph_nodes || []).length, 0, `${f} 含拓扑节点`);
        assertGt((parsed.payload.field_dictionary || []).length, 0, `${f} 含字段字典`);
        assert((parsed.payload.prompt_domain_block || '').length > 10, `${f} 含领域块`);
      }
    });

    await t('S52-2 字段前缀隔离：每包统一前缀 + 跨工艺 field_code 全局唯一', () => {
      const seen = new Map();        // field_code → process_code（全局唯一性）
      const prefixOwner = new Map(); // prefix → process_code（前缀工艺专属）
      for (const f of PACK_FILES) {
        const parsed = parsePack(f);
        const proc = parsed.manifest.process_code;
        const fields = parsed.payload.field_dictionary || [];
        if (fields.length === 0) continue;
        // O6：内置针状焦演示包（needle_coke，出厂工艺）是导出的“工厂内置工艺”而非模板样板包，
        // 其字段码为出厂原生异构命名（calcination_temp / h101_outlet_temp …），不遵循 <前缀>_ 约定，
        // 故豁免统一前缀检查（模板样板包仍强制校验）。
        if (proc === 'needle_coke') continue;
        const prefix = fields[0].field_code.split('_')[0] + '_';
        assert(!prefixOwner.has(prefix) || prefixOwner.get(prefix) === proc, `前缀 ${prefix} 被多个工艺共用`);
        prefixOwner.set(prefix, proc);
        for (const fd of fields) {
          assert(fd.field_code.startsWith(prefix), `${fd.field_code} 应以本包统一前缀 ${prefix} 开头`);
          assert(!seen.has(fd.field_code), `${fd.field_code} 跨工艺重复（应全局唯一）`);
          seen.set(fd.field_code, proc);
        }
      }
    });

    await t('S52-3 全部预制包 importPack 落库：process_defs + 拓扑 + 字段字典（含领域块）', () => {
      for (const f of PACK_FILES) {
        const parsed = parsePack(f);
        const proc = parsed.manifest.process_code;
        const r = packSvc.importPack(db, { manifest: parsed.manifest, payload: parsed.payload }, { strategy: 'skip', packId: parsed.manifest.pack_id });
        assert(r.ok, `${f} 导入成功: ` + (r.error || ''));
        const pd = db.prepare('SELECT prompt_domain_block FROM process_defs WHERE process_code = ?').get(proc);
        assertNotNull(pd, `${proc} process_defs 已写入`);
        assert(pd.prompt_domain_block && pd.prompt_domain_block.length > 10, `${proc} 领域块已写入`);
        const nodeN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code = ? AND is_active = 1").get(proc).n;
        assertEq(nodeN, (parsed.payload.graph_nodes || []).length, `${proc} 拓扑节点数一致`);
        // 边端点完整性：每条边的 from/to 均在本包节点集合内
        const nodeIds = new Set((parsed.payload.graph_nodes || []).map(n => n.node_id));
        for (const e of (parsed.payload.graph_edges || [])) {
          assert(nodeIds.has(e.from_node) && nodeIds.has(e.to_node), `${proc} 边 ${e.edge_id} 端点缺失（拓扑断裂）`);
        }
        // 测点绑定的 field_code 均在本包字段字典内
        const fieldSet = new Set((parsed.payload.field_dictionary || []).map(fd => fd.field_code));
        for (const m of (parsed.payload.node_metrics || [])) {
          assert(fieldSet.has(m.field_code), `${proc} 测点 ${m.field_code} 不在字段字典内`);
        }
      }
    });

    await t('S52-4 listAllNodes 按工艺过滤：fcc / ethylene / needle_coke 互不混淆', () => {
      const fccNodes = graphRepo.listAllNodes('fcc');
      const ecNodes = graphRepo.listAllNodes('ethylene');
      assertGt(fccNodes.length, 0, 'fcc 节点非空');
      assertGt(ecNodes.length, 0, 'ethylene 节点非空');
      assert(fccNodes.every(n => n.process_code === 'fcc'), 'fcc 过滤纯净');
      assert(ecNodes.every(n => n.process_code === 'ethylene'), 'ethylene 过滤纯净');
      // 三工艺出现在 listProcesses
      const procs = graphRepo.listProcesses().map(p => p.process_code);
      assert(procs.includes('fcc') && procs.includes('ethylene') && procs.includes('needle_coke'), '三工艺均在 process_defs');
    });

    await t('S52-5 领域块按工艺隔离（FCC 任务注入 FCC 领域块，不串入针状焦）', () => {
      const promptSvc = (()=>{ try { return require(path.join(R,'dist/services/prompt-rendering-service')).promptRenderingService; } catch { return null; } })();
      if(!promptSvc){ skip('promptSvc 未加载'); return; }
      const tf = taskRepo.createTask({ task_name:'FCC_task', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'c', target_summary:'t' });
      db.prepare("UPDATE analysis_tasks SET process_code='fcc' WHERE id=?").run(tf.id);
      const ver = { template_code:'TEST', version_no:1, role_prompt:'R', task_prompt:'T', data_prompt:'D', reasoning_prompt:'RE', output_prompt:'O', extra_prompt:null };
      const detail = processRepo.getTaskDetail(tf.id);
      const rt = promptSvc.renderTemplate(ver, detail);
      assert(rt.rendered_text.indexOf('催化裂化') >= 0, 'FCC 任务注入 FCC 领域块');
      assert(rt.rendered_text.indexOf('针状焦延迟焦化生产线') < 0, '不串入针状焦领域块');
    });

    await t('S52-6 #26 按工艺导出隔离：分级/极值/规则仅含本工艺条目（不串他工艺）', () => {
      // db 已含 ≥10 工艺的 字段字典/分级/极值/规则；导出 fcc 单工艺包须仅含 fcc 的三段
      const fccPack = packSvc.exportPack(db, {}, { processCode: 'fcc' });
      const fdCodes = new Set((fccPack.payload.field_dictionary || []).map(f => f.field_code));
      assertGt(fdCodes.size, 0, 'fcc 字段字典非空');
      const cls = fccPack.payload.field_classification || [];
      const lim = fccPack.payload.industrial_limits || [];
      const rules = fccPack.payload.constraint_rules || [];
      assertGt(cls.length, 0, 'fcc 分级非空（导出携带分级）');
      // 每条分级/极值的 field_code/param_code 必属 fcc 字段字典（= 工艺隔离不变量）
      assert(cls.every(c => fdCodes.has(c.field_code)), '分级仅含 fcc 字段，未串他工艺');
      assert(lim.every(l => fdCodes.has(l.param_code)), '极值仅含 fcc 字段，未串他工艺');
      assert(rules.filter(r => r.target_scope_type === 'metric').every(r => fdCodes.has(r.target_scope_code)), 'metric 规则仅指向 fcc 字段');
      // 反向：针状焦专属字段/分级不得出现在 fcc 包
      assert(!fdCodes.has('calcination_temp'), 'fcc 字段字典不含针状焦字段 calcination_temp');
      assert(!cls.some(c => c.field_code === 'prod_needle_coke_cte'), 'fcc 包不含针状焦 C 类机密 prod_needle_coke_cte');
      // 无工艺过滤的全库导出仍含全部（向后兼容：不传 pc 不裁剪）
      const allPack = packSvc.exportPack(db, {});
      assert((allPack.payload.field_classification || []).length >= cls.length, '全库导出分级数 ≥ 单工艺');
      assert((allPack.payload.field_classification || []).some(c => c.field_code === 'prod_needle_coke_cte'), '全库导出含针状焦 C 类字段');
    });
  }

  // ── S53 重置内置图谱 → 应用补充的针状焦拓扑 + process_code 回填 ──────────────
  section('S53 重置内置图谱（应用补充拓扑 + 工艺回填）');
  if(!dbMod || !dbMod.resetBuiltinGraphTopology || !graphRepo){ skip('S53 依赖未加载'); }
  else {
    await t('S53-1 重置按工艺范围隔离：重播内置针状焦 + 保留其它已导入工艺包(FCC等)', () => {
      // S52 已导入 fcc 等工艺包。重置只清内置针状焦，FCC 与未分类用户节点均须存活。
      const fccBefore = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code = 'fcc'").get().n;
      assertGt(fccBefore, 0, '重置前 fcc 工艺包已有节点（前置条件）');
      db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,x,y,process_code)
        VALUES ('S53-user-null-a','unit','未分类用户节点A',0,0,NULL),
               ('S53-user-null-b','unit','未分类用户节点B',1,1,NULL)`).run();
      db.prepare(`INSERT INTO cp_graph_edges (edge_id,from_node,to_node,edge_type)
        VALUES ('S53-user-null-edge','S53-user-null-a','S53-user-null-b','material')`).run();
      const r = dbMod.resetBuiltinGraphTopology(db);
      assertGt(r.nodeCount, 0, '重置后节点非空');
      const ncN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_id LIKE 'nc-%'").get().n;
      assertGt(ncN, 10, '内置针状焦拓扑重新播种（节点数 >10）');
      // #1 核心不变量：其它已导入工艺包不被摧毁
      const fccAfter = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code = 'fcc'").get().n;
      assertEq(fccAfter, fccBefore, '重置不影响已导入 fcc 工艺包节点（按工艺范围隔离）');
      assertEq(db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_id LIKE 'S53-user-null-%'").get().n, 2,
        '重置不得把 process_code=NULL 的用户节点误判为内置节点');
      assertNotNull(db.prepare("SELECT edge_id FROM cp_graph_edges WHERE edge_id='S53-user-null-edge'").get(),
        '未分类用户节点之间的边必须保留');
    });

    await t('S53-2 重置后 nc-* 节点 process_code 立即回填 needle_coke（无需重启）', () => {
      const nullN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_id LIKE 'nc-%' AND (process_code IS NULL OR process_code <> 'needle_coke')").get().n;
      assertEq(nullN, 0, '所有 nc-* 节点 process_code 已回填 needle_coke');
      // 按工艺过滤立即可出图（修复前此处为 0）
      const nodes = graphRepo.listAllNodes('needle_coke');
      assertGt(nodes.length, 10, '按 needle_coke 过滤可出图');
      assert(nodes.every(n => n.process_code === 'needle_coke'), '过滤结果纯净');
    });

    await t('S53-3 重置后测点绑定与边随拓扑一并重建', () => {
      const edgeN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_edges WHERE is_active = 1").get().n;
      const metricN = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_node_metrics").get().n;
      assertGt(edgeN, 10, '边随拓扑重建');
      assertGt(metricN, 10, '测点绑定随拓扑重建');
    });
  }

}

module.exports = { run };

