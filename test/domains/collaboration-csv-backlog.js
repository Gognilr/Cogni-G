'use strict';

/** S98 协作包、S99 试验表/候选入口与 S100 待测试追踪离线收口领域测试。 */
async function run(ctx) {
  const { R, path, fs, testDir, crypto, dbMod, taskRepo, packSvc, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  section('S98 协作包（导出结构 / 敏感排除 / 防篡改 / hmac / 冲突覆盖 / 事务回滚）');
  {
    const cdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let collabSvc = null;
    try { ({ collabPackService: collabSvc } = require(path.join(R, 'dist/services/collab-pack-service'))); } catch (e) { /* skip */ }
    if (!cdb || !collabSvc) {
      for (let _i = 0; _i < 6; _i++) skip('S98 协作包依赖缺失');
    } else {
      const st98 = Date.now();
      const f1 = 's98_temp_' + st98;          // 正常字段
      const f2 = 's98_cost_secret_' + st98;   // C 级：external_send_allowed=0，永不入包
      const rc98 = 's98_rule_' + st98;
      const packA = path.join(testDir, 's98_a.cgxpack');
      const packTampered = path.join(testDir, 's98_tampered.cgxpack');
      const packGraph = path.join(testDir, 's98_graph.cgxpack');

      cdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit) VALUES (?,?,?)').run(f1, 'S98温度', '℃');
      cdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit) VALUES (?,?,?)').run(f2, 'S98吨成本系数', '元/t');
      cdb.prepare('INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, enabled) VALUES (?,?,?,0,0,1)').run(f2, 'process_metric', 'C');
      cdb.prepare('INSERT OR REPLACE INTO desens_uuid_map (uuid_anchor, raw_value, fpe_cipher) VALUES (?,?,?)').run('X-S98-ANCHOR', 'S98-RAW-SECRET-DEVICE', 'X-S98-ANCHOR');
      cdb.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, enabled)
                   VALUES (?,?,?,?,?,?,1)`).run(rc98, 'S98规则', 'range', 'field', f1, 'x>1');

      await t('S98-1 导出结构：manifest/payload/sha256/hmac 四段齐全', () => {
        const res = collabSvc.exportPack({ kinds: ['dictionary', 'rules'], machineLabel: 'S98机', passphrase: 'S98pw', outPath: packA });
        assert(/^[0-9a-f]{64}$/.test(res.sha256), 'sha256 应为 64 位十六进制');
        const file = JSON.parse(fs.readFileSync(packA, 'utf-8'));
        assertEq(file.manifest.kind, 'cgxpack', 'manifest.kind');
        assertEq(file.manifest.machine_label, 'S98机', '本机标识入 manifest');
        assert(Array.isArray(file.payload.dictionary) && file.payload.dictionary.some(d => d.field_code === f1), 'dictionary 段含正常字段');
        assert(Array.isArray(file.payload.rules) && file.payload.rules.some(r => r.rule_code === rc98), 'rules 段含规则');
        assertEq(file.sha256, res.sha256, '文件 sha256 与返回一致');
        assert(/^[0-9a-f]{64}$/.test(file.hmac || ''), '带口令导出应含 hmac');
        // 台账应有导出记录
        const log = cdb.prepare("SELECT * FROM collab_exchange_log WHERE direction='export' AND sha256=?").get(res.sha256);
        assertNotNull(log, '导出应写台账');
      });

      await t('S98-2 敏感排除：C 类字段 / desens_uuid_map / 价格永不入包', () => {
        const text = fs.readFileSync(packA, 'utf-8');
        assert(text.indexOf(f2) < 0, 'external_send_allowed=0 字段整行不得入包');
        assert(text.indexOf('S98-RAW-SECRET-DEVICE') < 0, 'desens_uuid_map 原始值不得入包');
        assert(text.indexOf('desens_uuid_map') < 0 && text.indexOf('uuid_anchor') < 0, '脱敏映射表结构不得入包');
        const file = JSON.parse(text);
        const allowed = ['graph', 'rules', 'cases', 'golden', 'dictionary'];
        Object.keys(file.payload).forEach(k => assert(allowed.indexOf(k) >= 0, 'payload 只允许五段白名单：' + k));
        assert(text.indexOf('econ_prices') < 0 && text.indexOf('unit_price') < 0, '价格数据不得入包');
      });

      await t('S98-3 篡改 payload 一字节 → sha256 校验阻断', () => {
        const file = JSON.parse(fs.readFileSync(packA, 'utf-8'));
        file.payload.rules[0].rule_name = 'S98规则被篡改';
        fs.writeFileSync(packTampered, JSON.stringify(file), 'utf-8');
        let threw = false, code = null;
        try { collabSvc.parsePack(packTampered); } catch (e) { threw = true; code = e.code; }
        assert(threw, '篡改后 parse 必须抛错');
        assertEq(code, 'SHA256_MISMATCH', '错误码应为 SHA256_MISMATCH');
      });

      await t('S98-4 口令 HMAC：对=true / 错=false / 未提供=null', () => {
        assertEq(collabSvc.parsePack(packA, 'S98pw').hmacVerified, true, '正确口令');
        assertEq(collabSvc.parsePack(packA, 'wrong-pw').hmacVerified, false, '错误口令');
        assertEq(collabSvc.parsePack(packA).hmacVerified, null, '未提供口令=未验证来源');
      });

      await t('S98-5 dictionary 冲突默认跳过 + 勾选覆盖生效（绝不自动改码）', () => {
        // 本机改名制造内容冲突
        cdb.prepare('UPDATE field_dictionary SET field_name=? WHERE field_code=?').run('S98温度·本机改', f1);
        const pv = collabSvc.previewImport(packA);
        assert(pv.dictionary.conflicts.some(c => c.field_code === f1), '预览应列出 field_code 冲突');
        // 默认（不勾选）：跳过，本机内容不动
        const r1 = collabSvc.commitImport(packA, {});
        assert(r1.sections.dictionary.overwritten === 0, '默认不得覆盖');
        assertEq(cdb.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(f1).field_name, 'S98温度·本机改', '默认跳过后本机值不变');
        // 勾选覆盖：用包内版本覆盖，field_code 不变（绝不改码）
        const r2 = collabSvc.commitImport(packA, { dictionaryOverwrite: [f1] });
        assertEq(r2.sections.dictionary.overwritten, 1, '勾选后应覆盖 1 条');
        assertEq(cdb.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?').get(f1).field_name, 'S98温度', '覆盖后为包内值');
        assertNotNull(cdb.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(f1), 'field_code 未被改码');
      });

      await t('S98-6 导入单事务：graph 绑定撞已绑定字段 → 阻断且零残留', () => {
        // 本机先把 f1 绑定到一个节点（field_code 全局唯一 → 包内再绑必须阻断）
        const n0 = 'S98N0_' + st98;
        cdb.prepare('INSERT INTO cp_graph_nodes (node_id, node_type, display_name, is_active) VALUES (?,?,?,1)').run(n0, 'reactor', 'S98本机节点');
        cdb.prepare('INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order) VALUES (?,?,0)').run(n0, f1);
        // 手工构造 graph 包：新工艺 + 新字段 f3 + 撞码绑定 f1
        const f3 = 's98_new_field_' + st98;
        const gpc = 's98_pc_' + st98;
        const payload = {
          dictionary: [{ field_code: f3, field_name: 'S98新字段', unit: null, data_type: 'number', field_category: null, standard_field_type: null, sensitivity_level: 'medium', masking_required: 0, safe_range_min: null, safe_range_max: null, constraint_type: 'soft', description: null, is_steady_key: 0, precision_abs: null, test_method: null, aliases_json: null, monotonic_json: null, lag_minutes: 0, process_code: null }],
          graph: {
            process_code: gpc, process_name: 'S98外来工艺',
            nodes: [{ node_id: 'S98GN1_' + st98, node_type: 'reactor', display_name: 'S98外来节点', node_code: 'R-981', parent_area_code: null, parent_stage_code: null, x: 0, y: 0, z: 0, physical_constraints_json: null, unit: null, linked_field_code: null, equipment_class: null, class_attrs_json: null }],
            edges: [],
            metrics: [{ node_id: 'S98GN1_' + st98, field_code: f1, sort_order: 0, is_external_send: 1 }],
          },
        };
        const sha = crypto.createHash('sha256').update(JSON.stringify(payload), 'utf-8').digest('hex');
        fs.writeFileSync(packGraph, JSON.stringify({
          manifest: { kind: 'cgxpack', version: '1.0', pack_uuid: 'S98-UUID-' + st98, machine_label: 'S98外机', created_at: new Date().toISOString(), content_kinds: ['dictionary', 'graph'] },
          payload, sha256: sha,
        }), 'utf-8');
        let threw = false, code = null;
        try { collabSvc.commitImport(packGraph, {}); } catch (e) { threw = true; code = e.code; }
        assert(threw, '撞已绑定字段必须阻断');
        assertEq(code, 'FIELD_BOUND', '错误码应为 FIELD_BOUND');
        // 零残留断言：同事务内先写的 dictionary/process/nodes 全部回滚
        assertEq(cdb.prepare('SELECT COUNT(*) AS n FROM field_dictionary WHERE field_code=?').get(f3).n, 0, 'f3 不得残留');
        assertEq(cdb.prepare('SELECT COUNT(*) AS n FROM process_defs WHERE process_code=?').get(gpc).n, 0, '新工艺不得残留');
        assertEq(cdb.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE display_name='S98外来节点'").get().n, 0, '外来节点不得残留');
        assertEq(cdb.prepare("SELECT COUNT(*) AS n FROM collab_exchange_log WHERE pack_uuid=?").get('S98-UUID-' + st98).n, 0, '失败导入不得写台账');
        // 清理本机绑定
        cdb.prepare('DELETE FROM cp_graph_node_metrics WHERE field_code=?').run(f1);
        cdb.prepare('DELETE FROM cp_graph_nodes WHERE node_id=?').run(n0);
      });

      await t('协作包另存新工艺：字典 / 区域工段 / 图谱绑定 / 结构化规则一起改码', () => {
        const source = 'cgx_source_' + st98;
        const target = 'cgx_copy_' + st98;
        const area = 'cgx_a_' + st98;
        const stage = 'cgx_s_' + st98;
        const node = 'cgx_n_' + st98;
        const binding = JSON.stringify({ form: 'forbidden', fields: [f1], max_change: null, direction: 'both' });
        cdb.prepare('INSERT INTO process_defs (process_code, process_name) VALUES (?,?)').run(source, '测试工艺');
        cdb.prepare('INSERT INTO cp_graph_area_defs (area_code, area_name, process_code) VALUES (?,?,?)').run(area, '测试区域', source);
        cdb.prepare('INSERT INTO cp_graph_stage_defs (stage_code, stage_name, area_code, process_code) VALUES (?,?,?,?)').run(stage, '测试工段', area, source);
        cdb.prepare('UPDATE field_dictionary SET process_code=?, variable_role=?, repeatability_r=? WHERE field_code=?').run(source, 'MV', 0.125, f1);
        cdb.prepare("UPDATE constraint_rules SET binding_form='forbidden', binding_json=? WHERE rule_code=?").run(binding, rc98);
        cdb.prepare(`INSERT INTO cp_graph_nodes (node_id,node_type,display_name,parent_area_code,parent_stage_code,process_code,linked_field_code)
          VALUES (?,'reactor','测试节点',?,?,?,?)`).run(node, area, stage, source, f1);
        cdb.prepare('INSERT INTO cp_graph_node_metrics (node_id,field_code) VALUES (?,?)').run(node, f1);
        try {
          collabSvc.exportPack({ kinds: ['dictionary', 'rules', 'graph'], processCode: source,
            machineLabel: 'S98机', outPath: packGraph });
          assertEq(collabSvc.parsePack(packGraph).signatureVerified, true, '原机签名校验');
          const result = collabSvc.commitImport(packGraph, { graph: 'new_process', newProcessCode: target });
          assertEq(result.graphProcessCode, target, '新工艺');
          const copied = target + '__' + f1;
          const field = cdb.prepare('SELECT process_code,variable_role,repeatability_r FROM field_dictionary WHERE field_code=?').get(copied);
          assertEq(field.process_code, target, '字典工艺');
          assertEq(field.variable_role, 'MV', '变量角色保真');
          assertEq(field.repeatability_r, 0.125, '测量重复性保真');
          const graph = cdb.prepare('SELECT linked_field_code,parent_area_code,parent_stage_code FROM cp_graph_nodes WHERE process_code=?').get(target);
          assertEq(graph.linked_field_code, copied, '图谱指向新字段');
          assertEq(graph.parent_area_code, target + '__' + area, '区域改码');
          assertEq(graph.parent_stage_code, target + '__' + stage, '工段改码');
          const rule = cdb.prepare('SELECT target_scope_code,binding_form,binding_json FROM constraint_rules WHERE rule_code=?').get(target + '__' + rc98);
          assertEq(rule.target_scope_code, copied, '规则作用域改码');
          assertEq(rule.binding_form, 'forbidden', '禁调类型保真');
          assertEq(JSON.parse(rule.binding_json).fields[0], copied, '结构绑定改码');
          assertEq(cdb.prepare('SELECT process_code FROM field_dictionary WHERE field_code=?').get(f1).process_code, source, '原字典未挪走');
        } finally {
          cdb.prepare('DELETE FROM constraint_rules WHERE rule_code=?').run(target + '__' + rc98);
          cdb.prepare('DELETE FROM cp_graph_node_metrics WHERE node_id IN (SELECT node_id FROM cp_graph_nodes WHERE process_code IN (?,?))').run(source, target);
          cdb.prepare('DELETE FROM cp_graph_nodes WHERE process_code IN (?,?)').run(source, target);
          cdb.prepare('DELETE FROM cp_graph_stage_defs WHERE process_code IN (?,?)').run(source, target);
          cdb.prepare('DELETE FROM cp_graph_area_defs WHERE process_code IN (?,?)').run(source, target);
          cdb.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(target + '__' + f1);
          cdb.prepare('DELETE FROM process_defs WHERE process_code IN (?,?)').run(source, target);
        }
      });

      // 清理
      cdb.prepare('DELETE FROM constraint_rules WHERE rule_code=?').run(rc98);
      cdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?)').run(f1, f2);
      cdb.prepare('DELETE FROM field_classification WHERE field_code=?').run(f2);
      cdb.prepare("DELETE FROM desens_uuid_map WHERE uuid_anchor='X-S98-ANCHOR'").run();
      cdb.prepare("DELETE FROM collab_exchange_log WHERE machine_label IN ('S98机','S98外机')").run();
    }
  }

  // ══ S99 收尾补项：主动采样试验表 + 机理发现候选处置 ═════════════════════
  section('S99 收尾补项（试验表 CSV / 机理发现候选处置入口）');
  {
    let mlIpc99 = null;
    try { mlIpc99 = require(path.join(R, 'dist/main/ipc/ml')); } catch (e) { /* skip */ }
    if (!mlIpc99 || !mlIpc99.buildExperimentPlanCsvForTest) {
      for (let _i = 0; _i < 4; _i++) skip('S99 ml ipc helper 缺失');
    } else {
      await t('S99-1 2 参数 3 水平 → 全因子 9 行 CSV', () => {
        const r = mlIpc99.buildExperimentPlanCsvForTest({
          fields: [{ field_code: 's99_temp', levels: 3 }, { field_code: 's99_feed', levels: 3 }],
        }, {
          s99_temp: { safe_range_min: 100, safe_range_max: 120 },
          s99_feed: { safe_range_min: 1, safe_range_max: 3 },
        });
        assertEq(r.mode, 'full_factorial', '小规模应全因子');
        assertEq(r.rowCount, 9, '3×3=9 行');
        assert(r.csv.split('\n')[0].includes('run_no,s99_temp,s99_feed,status,note'), 'CSV 表头');
        assert(r.csv.includes('planned'), '默认状态 planned');
      });
      await t('S99-2 4 参数 5 水平且 maxRows=20 → LHS 限流 20 行', () => {
        const r = mlIpc99.buildExperimentPlanCsvForTest({
          maxRows: 20,
          fields: [
            { field_code: 'a', levels: 5 },
            { field_code: 'b', levels: 5 },
            { field_code: 'c', levels: 5 },
            { field_code: 'd', levels: 5 },
          ],
        }, {
          a: { safe_range_min: 0, safe_range_max: 1 },
          b: { safe_range_min: 0, safe_range_max: 1 },
          c: { safe_range_min: 0, safe_range_max: 1 },
          d: { safe_range_min: 0, safe_range_max: 1 },
        });
        assertEq(r.mode, 'lhs', '超 maxRows 应降为 LHS');
        assertEq(r.rowCount, 20, '按 maxRows 限流');
      });
      await t('S99-3 参数数量/安全区间校验阻断', () => {
        let threw = false;
        try { mlIpc99.buildExperimentPlanCsvForTest({ fields: [{ field_code: 'only', levels: 3 }] }, { only: { safe_range_min: 0, safe_range_max: 1 } }); } catch { threw = true; }
        assert(threw, '少于 2 个字段应阻断');
        threw = false;
        try { mlIpc99.buildExperimentPlanCsvForTest({ fields: [{ field_code: 'x', levels: 3 }, { field_code: 'y', levels: 3 }] }, { x: { safe_range_min: 0, safe_range_max: 1 } }); } catch { threw = true; }
        assert(threw, '缺 safe_range 应阻断');
      });
      await t('S99-4 补项后端保留、前端入口按 R18 移除（V6.8 S2-3，2026-09-30）', () => {
        // 原断言守「preload 暴露 + 页面有入口」。R18 起研究类功能不设前端入口：试验表导出、机理候选处置的
        // 页面入口与 preload 出口已撤，主进程 handler 保留给 S3 数据引擎后台化调用。
        const preload = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf-8');
        const page = fs.readFileSync(path.join(R, 'src/renderer/pages/page-ml-monitor.js'), 'utf-8');
        const mlIpc = fs.readFileSync(path.join(R, 'src/main/ipc/ml.ts'), 'utf-8');
        assert(mlIpc.includes("ipcMain.handle('ml:exportExperimentPlanCsv'"), '后端 ml:exportExperimentPlanCsv 必须保留');
        assert(mlIpc.includes("ipcMain.handle('ml:handleDiscoveredFormula'"), '后端 ml:handleDiscoveredFormula 必须保留');
        assert(!preload.includes('exportExperimentPlanCsv') && !preload.includes('handleDiscoveredFormula'), 'R18：preload 不再暴露研究出口');
        assert(!page.includes('mlSamplingExportPlan') && !page.includes('mlDiscoverHandle'), 'R18：页面不再有研究入口');
      });
    }
  }

  // ══ S100 待测试追踪表离线收口批次 #1 ════════════════════════════════════
  section('S100 待测试追踪表离线收口 #1（#8 / #13 / P6-1 / P0-A4）');
  {
    await t('S100-1 #8 cloneWithProcessPrefix 深拷贝改名并闭合引用', () => {
      assert(packSvc && packSvc.cloneWithProcessPrefix, 'cloneWithProcessPrefix 未导出');
      const pack = {
        manifest: { pack_id: 'src-pack', pack_name: '源包', process_code: 'src', schema_version: 1 },
        payload: {
          area_defs: [{ area_code: 'A1', area_name: '区', process_code: 'src' }],
          stage_defs: [{ stage_code: 'S1', area_code: 'A1', stage_name: '段', process_code: 'src' }],
          field_dictionary: [{ field_code: 'temp', field_name: '温度', process_code: 'src' }],
          field_classification: [{ field_code: 'temp', classification: 'A' }],
          industrial_limits: [{ param_code: 'temp', min_value: 0, max_value: 100 }],
          constraint_rules: [
            { rule_code: 'R1', target_scope_type: 'metric', target_scope_code: 'temp' },
            { rule_code: 'R2', target_scope_type: 'equipment_class', target_scope_code: 'furnace' },
          ],
          product_defs: [{ product_code: 'P1', metrics: [{ field_code: 'prod_q' }] }],
          raw_material_catalog: [{ material_code: 'M1', metrics: [{ field_code: 'raw_q' }] }],
          graph_nodes: [{ node_id: 'N1', node_code: 'U101', parent_area_code: 'A1', parent_stage_code: 'S1', linked_field_code: 'temp', equipment_class: 'furnace', process_code: 'src' }],
          graph_edges: [{ edge_id: 'E1', from_node: 'N1', to_node: 'N2', linked_flow_field_code: 'flow' }],
          node_metrics: [{ node_id: 'N1', field_code: 'temp' }],
          cycle_types: [{ cycle_type_code: 'shared_cycle' }],
        },
      };
      const cloned = packSvc.cloneWithProcessPrefix(pack, 'fcc2', 'FCC 副本');
      assertEq(cloned.manifest.process_code, 'fcc2');
      assertEq(cloned.payload.area_defs[0].area_code, 'fcc2__A1');
      assertEq(cloned.payload.stage_defs[0].area_code, 'fcc2__A1');
      assertEq(cloned.payload.field_dictionary[0].field_code, 'fcc2__temp');
      assertEq(cloned.payload.graph_nodes[0].parent_stage_code, 'fcc2__S1');
      assertEq(cloned.payload.graph_nodes[0].linked_field_code, 'fcc2__temp');
      assertEq(cloned.payload.graph_nodes[0].equipment_class, 'furnace', '共享 equipment_class 不前缀');
      assertEq(cloned.payload.graph_edges[0].from_node, 'fcc2__N1');
      assertEq(cloned.payload.node_metrics[0].node_id, 'fcc2__N1');
      assertEq(cloned.payload.node_metrics[0].field_code, 'fcc2__temp');
      assertEq(cloned.payload.constraint_rules[0].target_scope_code, 'fcc2__temp');
      assertEq(cloned.payload.constraint_rules[1].target_scope_code, 'furnace', '非私有码 scope 不前缀');
      assertEq(cloned.payload.cycle_types[0].cycle_type_code, 'shared_cycle', '共享周期类型不前缀');
      assertEq(pack.payload.area_defs[0].area_code, 'A1', '原包不应被污染');
    });

    await t('S100-2 #13 keyProcess 支持 __std 且不误伤 pc__field 命名空间', () => {
      const hist = require(path.join(R, 'dist/services/historian-import-service'));
      assert(hist.keyProcessForTest && hist.splitSampleByProcessForTest, 'historian helper 未导出');
      const fp = new Map([
        ['temp', 'needle_coke'],
        ['fcc2__reactor_temp', 'fcc2'],
        ['shared_pressure', null],
      ]);
      assertEq(hist.keyProcessForTest('temp', fp), 'needle_coke');
      assertEq(hist.keyProcessForTest('temp__std', fp), 'needle_coke');
      assertEq(hist.keyProcessForTest('fcc2__reactor_temp__std', fp), 'fcc2');
      assertEq(hist.keyProcessForTest('unknown__std', fp), null);
    });

    await t('S100-3 #13 splitSampleByProcess 跨工艺分桶保留元字段与共享字段', () => {
      const hist = require(path.join(R, 'dist/services/historian-import-service'));
      const fp = new Map([
        ['temp', 'needle_coke'],
        ['temp__std', 'needle_coke'],
        ['fcc2__reactor_temp', 'fcc2'],
        ['shared_pressure', null],
      ]);
      const buckets = hist.splitSampleByProcessForTest({
        _sample_weight: 2,
        _source: 'unit',
        temp: 10,
        temp__std: 0.2,
        fcc2__reactor_temp: 500,
        shared_pressure: 1.5,
      }, fp);
      assertEq(buckets.size, 2);
      const nc = buckets.get('needle_coke');
      const fcc = buckets.get('fcc2');
      assert(nc && fcc, '应生成两个工艺桶');
      assertEq(nc._sample_weight, 2);
      assertEq(nc.temp, 10);
      assertEq(nc.shared_pressure, 1.5);
      assert(!Object.prototype.hasOwnProperty.call(nc, 'fcc2__reactor_temp'), 'needle_coke 桶不应含 fcc 字段');
      assertEq(fcc.fcc2__reactor_temp, 500);
      assertEq(fcc.shared_pressure, 1.5);
      assert(!Object.prototype.hasOwnProperty.call(fcc, 'temp'), 'fcc 桶不应含 needle 字段');
      const single = hist.splitSampleByProcessForTest({ _source: 'single', temp: 1, shared_pressure: 2 }, fp);
      assertEq(single.size, 1);
      assert(single.has('needle_coke'), '单工艺样本保持单桶');
      const none = hist.splitSampleByProcessForTest({ _source: 'none', shared_pressure: 2 }, fp);
      assert(none.has(undefined), '全共享字段样本走默认桶');
    });

    await t('S100-4 P6-1 computeProcessDerivativeFeatures 数值与边界契约', () => {
      const taskMod = require(path.join(R, 'dist/repositories/task-repository'));
      assert(taskMod.computeProcessDerivativeFeatures, 'computeProcessDerivativeFeatures 未导出');
      const out = taskMod.computeProcessDerivativeFeatures({
        field_code: 'temp',
        actual_value: 101,
        current_value: 106,
        value_t_minus_1: 100,
        value_t_minus_2: 94,
        setpoint_value: 110,
        sample_interval_mins: 3,
      });
      assertEq(out.temp__rate, 2);
      assertEq(out.temp__accel, 0);
      assertEq(out.temp__dev, 9);
      const fallback = taskMod.computeProcessDerivativeFeatures({
        field_code: 'p',
        actual_value: 12,
        current_value: null,
        value_t_minus_1: 0,
        value_t_minus_2: null,
        setpoint_value: null,
        sample_interval_mins: 0,
      });
      assertEq(fallback.p__rate, 0.1, 'dt<=0 应回退 120');
      assert(!Object.prototype.hasOwnProperty.call(fallback, 'p__accel'), '缺 t2 不产 accel');
      assert(!Object.prototype.hasOwnProperty.call(fallback, 'p__dev'), '缺 setpoint 不产 dev');
      const bad = taskMod.computeProcessDerivativeFeatures({
        field_code: 'bad',
        actual_value: Number.NaN,
        current_value: Infinity,
        value_t_minus_1: 1,
        value_t_minus_2: 1,
        setpoint_value: 2,
        sample_interval_mins: 1,
      });
      assertEq(Object.keys(bad).length, 0, 'NaN/Infinity 不产出导数列');
    });

    await t('S100-5 P0-A4 EventRepository task/device/time 过滤与 update/delete', () => {
      const { eventRepository } = require(path.join(R, 'dist/repositories/event-repository'));
      const task = taskRepo.createTask({
        task_name: 'S100 事件任务',
        task_type: 'current_optimization',
        task_source: 'manual',
        confidentiality_level: 'normal',
        creator_name: '自动测试',
        target_summary: '事件测试',
      });
      const evTask = eventRepository.create({
        task_id: task.id,
        event_type: 'feed_change',
        severity: 'warning',
        started_at: '2026-01-01T01:00:00',
        ended_at: null,
        affected_node_ids_json: JSON.stringify(['N1']),
        description: '任务事件',
        source: 'test',
        created_by: 'tester',
      });
      const evDev = eventRepository.create({
        task_id: null,
        event_type: 'power_dip',
        severity: 'critical',
        started_at: '2026-01-01T01:30:00',
        ended_at: null,
        affected_node_ids_json: null,
        description: '装置级事件',
        source: 'test',
        created_by: 'tester',
      });
      const ownOnly = eventRepository.list({ taskId: task.id, includeDeviceLevel: false });
      assert(ownOnly.some(e => e.event_id === evTask.event_id), '应含任务事件');
      assert(!ownOnly.some(e => e.event_id === evDev.event_id), '不含装置级事件');
      const withDevice = eventRepository.list({ taskId: task.id, includeDeviceLevel: true, fromTime: '2026-01-01T00:30:00', toTime: '2026-01-01T02:00:00' });
      assert(withDevice.some(e => e.event_id === evTask.event_id), 'includeDeviceLevel 含任务事件');
      assert(withDevice.some(e => e.event_id === evDev.event_id), 'includeDeviceLevel 含装置级事件');
      const updated = eventRepository.update(evTask.event_id, { severity: 'critical', description: '已更新' });
      assertEq(updated.severity, 'critical');
      assertEq(eventRepository.getTaskIdForEvent(evTask.event_id), task.id);
      eventRepository.delete(evTask.event_id);
      assertEq(eventRepository.getById(evTask.event_id), null);
    });
  }


}

module.exports = { run };

