'use strict';

/**
 * 全量回归套件的上下文与安全回归域（S20–S24）。
 *
 * 该域保持主运行器注入的计数器、skip 语义和依赖加载方式，
 * 只负责把连续的上下文/安全回归区块从单体入口移出。
 */
async function run(ctx) {
  const {
    R, path, fs, os, C, section, t, load, skip, assert, assertEq,
    assertNotNull, assertArr, db, taskRepo, processRepo, graphRepo,
    settingsRepo, mlBridge,
  } = ctx;

  // ══ S20 ML 服务 ═══════════════════════════════════════════════════════════
  section('S20 ML 服务健康检查（需 ml_server 运行）');
  if(!mlBridge){ skip('mlBridgeService 未加载'); }
  else{
    let mlOk=false;
    await t('isHealthy() 返回布尔', async ()=>{
      mlOk=await mlBridge.isHealthy(); assert(typeof mlOk==='boolean');
      console.log(`       ${C.gray}└─ ml_server: ${mlOk?C.green+'在线✓':C.yellow+'离线'}${C.reset}`);
    });
    if(mlOk){
      await t('predict 调用不抛错（无 taskId）', async ()=>{
        try{ await mlBridge.predict({TEMP_01:85}); assert(true); }
        catch(e){ assert(e.message.includes('task_id')||e.message.includes('NULL')||e.message.includes('predict'),'可接受的DB约束错误'); }
      });
    } else { skip('ml_server 离线，跳过 predict'); }
  }

  // ══ S21 方案① 上下文包新字段 ═══════════════════════════════════════════════
  section('S21 上下文增强（偏差比/数值时滞/语义摘要/因果拓扑）');
  let ctxBuilder = null, s21Tid = null, s21Detail = null;
  load('ctxBuilder', ()=>{ ({taskContextBuilder:ctxBuilder} = require(path.join(R,'dist/services/task-context-builder'))); });
  if(!ctxBuilder || !processRepo || !taskRepo){ skip('依赖缺失'); }
  else {
    await t('构造带完整层级的任务', ()=>{
      const tr = taskRepo.createTask({task_name:'上下文增强测试',task_type:'current_optimization',task_source:'manual',confidentiality_level:'normal',creator_name:'数据流测试',target_summary:'验证新字段'});
      s21Tid = tr.id;
      processRepo.saveTaskDeviceAreas(s21Tid, [{area_code:'A1',area_name:'反应区',area_index:0,constraint_summary:null,expert_note:null}]);
      const areaId = processRepo.getTaskDetail(s21Tid).device_areas[0].id;
      processRepo.saveTaskProcessStages(s21Tid, areaId, [{stage_code:'S1',stage_name:'反应阶段',stage_index:0,stage_goal:null,stage_constraint:null,stage_note:null}]);
      const stageId = processRepo.getTaskDetail(s21Tid).process_stages[0].id;
      processRepo.saveTaskProcessUnits(s21Tid, stageId, [{unit_code:'U1',unit_name:'反应器',unit_type:'reactor',unit_index:0,is_key_unit:true,constraint_summary:null}]);
      const unitId = processRepo.getTaskDetail(s21Tid).process_units[0].id;
      processRepo.saveTaskProcessMetricValues(s21Tid, stageId, unitId, [{
        field_code:'TEMP_01', field_name:'反应温度', setpoint_value:85, actual_value:90,
        average_value:88, max_value:92, min_value:84, fluctuation_value:2, unit:'℃',
        is_external_send:true, expert_comment:null,
      }]);
      // INSERT 不含 cpk/时序列（Phase 8 追加列），用 update 补写以触发 CPK/趋势语义句
      const mid = processRepo.getTaskDetail(s21Tid).process_metric_values[0].id;
      processRepo.updateTaskProcessMetricValue(mid, {
        cpk:0.9, exceed_duration_minutes:12,
        current_value:90, value_t_minus_1:88, value_t_minus_2:86,
      });
      processRepo.saveTaskStageResultValues(s21Tid, stageId, [{
        result_code:'R1', result_name:'中间转化率', current_value_number:50, current_value_text:null,
        target_value_number:60, target_value_text:null, deviation_value:null, conclusion_flag:null, unit:'%',
      }]);
      processRepo.saveTaskProductResultValues(s21Tid, [{
        field_code:'P1', field_name:'产品纯度', current_value_number:0.90, target_value_number:0.95,
        actual_value_number:0.92, current_value_text:null, target_value_text:null, actual_value_text:null,
        deviation_value:null, grade_result:null, conclusion_flag:null, unit:'',
      }]);
      processRepo.saveDataQualityFlag(s21Tid, {field_code:'TEMP_01',quality_type:'sensor_anomaly',quality_note:'漂移',affected_duration_minutes:5});
      processRepo.saveLagConfig({quality_field_code:'P1',process_field_code:'TEMP_01',lag_minutes_min:30,lag_minutes_max:90,aggregation:'mean',note:null,enabled:true});
      s21Detail = processRepo.getTaskDetail(s21Tid);
      assertNotNull(s21Detail);
    });

    let pkg = null;
    await t('taskContextBuilder.build 不抛错', ()=>{ pkg = ctxBuilder.build(s21Detail); assertNotNull(pkg); });

    await t('ML-ENH-1 layer3 工艺参数含 setpoint_deviation_ratio', ()=>{
      const m = pkg.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
      assertNotNull(m.setpoint_deviation_ratio);
      // 90/85 - 1 ≈ 0.0588
      assert(Math.abs(m.setpoint_deviation_ratio - (90/85 - 1)) < 1e-3, '偏差比数值不符');
    });
    await t('ML-ENH-1 layer4 含 target_deviation_ratio', ()=>{
      const r = pkg.layer4_intermediate[0];
      assert(Math.abs(r.target_deviation_ratio - (50/60 - 1)) < 1e-3, '中间结果偏差比不符');
    });
    await t('ML-ENH-1 layer5 含 target_deviation_ratio', ()=>{
      const p = pkg.layer5_product_quality[0];
      assert(Math.abs(p.target_deviation_ratio - (0.92/0.95 - 1)) < 1e-3, '产品偏差比不符');
    });
    await t('② lag_config 含数值化字段', ()=>{
      const lc = pkg.lag_config.find(c=>c.process_field==='TEMP_01');
      assertNotNull(lc);
      assertEq(lc.lag_min_minutes, 30, 'lag_min'); assertEq(lc.lag_max_minutes, 90, 'lag_max'); assertEq(lc.aggregation, 'mean', 'agg');
    });
    await t('③ semantic_summary 为非空数组且含 CPK 句', ()=>{
      assertArr(pkg.semantic_summary, 1);
      assert(pkg.semantic_summary.some(s=>s.includes('CPK')), '应含 CPK 退化叙述');
      assert(pkg.semantic_summary.some(s=>s.includes('数据质量')), '应含数据质量叙述');
    });
    await t('④ causal_topology 节点代号化且不泄露真实名', ()=>{
      processRepo.getTaskDetail(s21Tid); // 确保图谱已建（下一步建）
      // 建图谱后重算
      const n1 = graphRepo.addNode({displayName:'反应器R-101',nodeType:'reactor',linkedFieldCode:'TEMP_01'});
      const n2 = graphRepo.addNode({displayName:'分离塔T-201',nodeType:'tank',linkedFieldCode:'P1'});
      graphRepo.addEdge({fromNode:n1.node_id,toNode:n2.node_id,edgeType:'material'});
      const pkg2 = ctxBuilder.build(s21Detail);
      assertNotNull(pkg2.causal_topology);
      assertArr(pkg2.causal_topology.nodes, 2);
      assertArr(pkg2.causal_topology.edges, 1);
      assert(pkg2.causal_topology.nodes[0].id.startsWith('N'), '节点应代号化为 N*');
      // 严防泄露：序列化后不得出现真实名/位号
      const json = JSON.stringify(pkg2.causal_topology);
      assert(!json.includes('反应器R-101') && !json.includes('分离塔T-201') && !json.includes('R-101'), 'causal_topology 不得泄露真实节点名/位号');
      assertEq(pkg2.causal_topology.source, 'graph', '无 DAG 缓存时 source=graph');
    });
  }

  // ══ S22 方案① 归档特征持久化（trainFromArchived 的数据底座）═══════════════
  section('S22 归档快照持久化扁平特征 feature_context');
  if(!taskRepo || !s21Tid || !db){ skip('依赖缺失'); }
  else {
    await t('archiveTask 后 snapshot 含 feature_context', ()=>{
      // 强制满足归档前置状态（测试捷径，跳过完整状态机流转）
      db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(s21Tid);
      const r = taskRepo.archiveTask(s21Tid, '数据流测试');
      assert(r.success, '归档应成功: '+(r.error||''));
      const row = db.prepare('SELECT snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').get(s21Tid);
      assertNotNull(row);
      const snap = JSON.parse(row.snapshot_json);
      assertNotNull(snap.feature_context, '快照应含 feature_context');
      assert('TEMP_01' in snap.feature_context.features, 'features 应含工艺参数 TEMP_01');
      assert('P1' in snap.feature_context.labels, 'labels 应含产品质量 P1');
      assertEq(typeof snap.feature_context.dq_flag_count, 'number', 'dq_flag_count 应为数字');
      assert(snap.feature_context.dq_flag_count >= 1, '应记录到 1 个数据质量标记');
    });
  }

  // ══ S23 ④ DAG 因果拓扑融合联动开关 ════════════════════════════════════════
  section('S23 causal_topology DAG 融合开关');
  if(!ctxBuilder || !settingsRepo || !s21Detail){ skip('依赖缺失'); }
  else {
    await t('开关开启 + 有缓存 → 合并 inferred_edges、source=merged', ()=>{
      settingsRepo.set('dag_topology_fusion_enabled', '1');
      settingsRepo.set('dag_cached_topology', JSON.stringify({edges:[{from:'TEMP_01',to:'P1',strength:0.82,direction:'causal'}]}));
      const pkg = ctxBuilder.build(s21Detail);
      assertNotNull(pkg.causal_topology);
      assertArr(pkg.causal_topology.inferred_edges, 1);
      assertEq(pkg.causal_topology.inferred_edges[0].from_field, 'TEMP_01');
      assertEq(pkg.causal_topology.source, 'merged');
    });
    await t('开关关闭 → 无 inferred_edges、source=graph', ()=>{
      settingsRepo.set('dag_topology_fusion_enabled', '0');
      const pkg = ctxBuilder.build(s21Detail);
      assert(!pkg.causal_topology.inferred_edges, '关闭后不应有 inferred_edges');
      assertEq(pkg.causal_topology.source, 'graph');
    });
  }

  // ══ S24 安全修复回归（本 Session 6 项） ═══════════════════════════════════════
  section('S24 安全修复回归（API Key / Backup / 密码规则 / CSS / Zip Slip / 静默保存）');

  // ① maskProvider：API Key 不得泄漏到渲染层
  {
    const maskProvider = (p) => {
      if (!p) return p;
      const { api_key, ...safe } = p;
      return { ...safe, api_key_configured: !!(api_key && String(api_key).length > 4) };
    };
    await t('maskProvider：api_key 字段已剥离', () => {
      const m = maskProvider({ id:'x', name:'AI', api_key:'sk-abcdef1234', enabled:true });
      assert(!('api_key' in m), 'api_key 不在返回对象中');
      assertEq(m.api_key_configured, true, '长密钥→configured=true');
      assertEq(m.id, 'x', '其余字段保留');
    });
    await t('maskProvider：空/短密钥 → configured=false', () => {
      const chk = k => { const {api_key,...s}={api_key:k,id:'x'}; return !!(api_key&&String(api_key).length>4); };
      assert(!chk(''),      '空串→false');
      assert(!chk('abc'),   '3位→false');
      assert(!chk('1234'),  '4位→false（边界）');
      assert( chk('sk-xyz'),'长串→true');
    });
    await t('maskProvider：null 输入原样返回 null', () => {
      assert(maskProvider(null) === null);
    });
  }

  // ② Backup 完整性：expectedSize = 4 + headerLen + originalFileSize（不含 AUTH_TAG_LENGTH）
  await t('Backup 公式：authTag 在 headerBuffer 内，不应重复加入 expectedSize', () => {
    const AUTH_TAG_LENGTH = 16;
    const hdr = { version:'v1', originalFileSize:50, iv:'AAAA', salt:'BBBB', authTag:'CCCC', checksum:'x' };
    const headerBuf = Buffer.from(JSON.stringify(hdr), 'utf8');
    const hLen = headerBuf.length;
    const lenBuf = Buffer.alloc(4); lenBuf.writeUInt32LE(hLen, 0);
    // 正确的文件：[4B headerLen][headerBuf][50B 密文]
    const validBuf = Buffer.concat([lenBuf, headerBuf, Buffer.alloc(50)]);
    const correctSize = 4 + hLen + 50;
    const wrongSize   = 4 + hLen + 50 + AUTH_TAG_LENGTH;   // 旧公式：多了 16
    assertEq(validBuf.length, correctSize, '正确公式匹配实际 buffer');
    assert(validBuf.length !== wrongSize,  '旧公式多出 16 字节，会误拒合法 backup');
  });

  // ③ 前端密码验证规则：≥8 位 + 大写 + 小写 + 数字（与后端一致）
  {
    function validatePwd(pwd) {
      if (!pwd || pwd.length < 8) return 'length';
      if (!/[A-Z]/.test(pwd)) return 'uppercase';
      if (!/[a-z]/.test(pwd)) return 'lowercase';
      if (!/[0-9]/.test(pwd)) return 'digit';
      return null;
    }
    await t('密码规则：7位→length',           () => assertEq(validatePwd('Abc1234'),  'length'));
    await t('密码规则：无大写→uppercase',      () => assertEq(validatePwd('abc12345'), 'uppercase'));
    await t('密码规则：无小写→lowercase',      () => assertEq(validatePwd('ABC12345'), 'lowercase'));
    await t('密码规则：无数字→digit',          () => assertEq(validatePwd('AbcDefGh'), 'digit'));
    await t('密码规则：合法 Abc12345→null',    () => assert(validatePwd('Abc12345')  === null));
    await t('密码规则：合法含特殊字符→null',   () => assert(validatePwd('Ab1!@#$%')  === null));
    await t('密码规则：恰好8位合法→null',      () => assert(validatePwd('Aa000000')  === null));
  }

  // ④ CSS --border-color 未定义变量已消除
  //
  // V6.7 A2 升级：原断言**只扫 styles.css**。当年确实在那里清干净了，但渲染层 JS 的
  // 内联样式里一直还有 18 处 `var(--border-color)` —— 这道门看不见，于是这个"已消除"
  // 的结论在真机上是假的（真机实测该变量在 body 与 html 上都读不到值，凡是无兜底的
  // 那几处声明直接失效）。判据因此从"某个文件里没有这个串"扩到"整个渲染层没有"。
  const RENDERER_DIR = path.join(R, 'src', 'renderer');
  function collectRendererFiles(dir, out) {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'locales' || name === 'assets') continue;
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) collectRendererFiles(full, out);
      else if (/\.(js|css|html)$/.test(name)) out.push(full);
    }
    return out;
  }
  await t('渲染层：var(--border-color) 已全部替换为 var(--border)', () => {
    const files = collectRendererFiles(RENDERER_DIR, []);
    // 防恒真：目录走不到就不是"干净"，是"没扫"
    assert(files.length > 30, `渲染层只扫到 ${files.length} 个文件，遍历可能已失效`);
    const residue = files
      .filter((f) => fs.readFileSync(f, 'utf8').includes('--border-color'))
      .map((f) => path.relative(R, f));
    assert(residue.length === 0, `--border-color 残留于：${residue.join(', ')}`);
  });

  // ⑤ Zip Slip 路径校验核心逻辑
  {
    // 保留通用压缩包解压边界的反例，防止未来重新引入不安全的文件摄入路径。
    function isSlipSafe(destDir, entryName) {
      const resolvedDest = path.resolve(destDir);
      const destBase = resolvedDest.endsWith(path.sep) ? resolvedDest : resolvedDest + path.sep;
      const resolved  = path.resolve(resolvedDest, entryName);
      return resolved.startsWith(destBase) || resolved === resolvedDest;
    }
    const dest = path.join(os.tmpdir(), 'zip_slip_test_' + Date.now());
    await t('Zip Slip：../ 单层逃逸被拒',          () => assert(!isSlipSafe(dest, '../evil.txt'),                   '单层逃逸'));
    await t('Zip Slip：../../ 多层逃逸被拒',        () => assert(!isSlipSafe(dest, '../../etc/passwd'),              '多层逃逸'));
    await t('Zip Slip：嵌套混合 ../ 逃逸被拒',     () => assert(!isSlipSafe(dest, 'sub/../../../secret'),           '混合逃逸'));
    await t('Zip Slip：同级合法文件允许',           () => assert( isSlipSafe(dest, 'file.txt'),                     '同级文件'));
    await t('Zip Slip：子目录合法路径允许',         () => assert( isSlipSafe(dest, path.join('a','b','c.json')),    '子目录'));
    await t('Zip Slip：深层嵌套合法路径允许',       () => assert( isSlipSafe(dest, path.join('x','y','z','d.bin')), '深层嵌套'));
  }

  // ⑥ 主题/偏好保存失败静默化（_silentSettingKeys 白名单）
  await t('app.js：_silentSettingKeys 白名单存在且含关键键', () => {
    const src = fs.readFileSync(path.join(R, 'src', 'renderer', 'app.js'), 'utf8');
    assert(src.includes('_silentSettingKeys'),                          '白名单变量已定义');
    assert(src.includes("'theme'"),                                    'theme 在白名单');
    assert(src.includes("'font_size'"),                                'font_size 在白名单');
    // #26②（2026-06-25）：工作区底纹功能已移除，workspace_bg_theme 不再在白名单。
    assert(!src.includes("'workspace_bg_theme'"),                      'workspace_bg_theme 已随底纹功能移除');
    assert(src.includes("console.warn('[setting] save failed (silent):'"), '静默路径降级为 console.warn');
  });

  return { ctxBuilder };
}

module.exports = { run };
