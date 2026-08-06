'use strict';

/** S55 ML ???????S56 ??????? S57 capability ?????? */
async function run(ctx) {
  const { R, path, db, mlBridge, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  // ══ S55 ML 隔离 P6 — 多工艺池隔离端到端（需 ml_server 在线）══════════════════
  // 用两个合成工艺码（p6iso_a / p6iso_b），不触碰真实 needle_coke / fcc 池。
  // 验收（施工设计 P6）：FCC 样本不进 needle_coke 模型 → 即「各工艺独立引擎束，
  // 池/模型/Schema 互不串味，预测维度各自正确，清空一个不影响另一个」。
  section('S55 ML 隔离 P6 多工艺池隔离端到端（需 ml_server 在线）');
  if(!mlBridge){ skip('mlBridgeService 未加载'); }
  else if(!(await mlBridge.isHealthy().catch(()=>false))){ skip('ml_server 离线，跳过 P6 端到端'); }
  else {
    // ⚠ 必须用带时间戳的隔离码：ml_server 的 clear_data() 不删 version_snapshots/ 子目录，
    //   用固定码会让每次在线跑测试都改写仓库里**已提交**的 ml/models/<码>/version_snapshots/1.json，
    //   工作区被刷脏、真实 diff 被淹没。时间戳码落在 .gitignore 的 `*_<13位>/ ` 规则内。
    const STAMP6 = Date.now();
    const PA='p6iso_a_'+STAMP6, PB='p6iso_b_'+STAMP6;
    const sleep = ms => new Promise(r=>setTimeout(r,ms));
    // 训练完成轮询：status ∈ {done, idle} 且 model_loaded
    const waitTrained = async (pc, timeoutMs=60000) => {
      const t0=Date.now(); let st=null;
      while(Date.now()-t0 < timeoutMs){
        st = await mlBridge.getTrainStatus(pc);
        if(st && st.status!=='training' && st.model_loaded) return st;
        if(st && st.status==='failed') return st;
        await sleep(1000);
      }
      return st;
    };
    // 合成样本：A 两特征一目标 y=2x1+x2；B 三特征两目标 y1=x1+x2, y2=x2-x3+10
    // H5 区间校准要求校准/评估折各至少 10 个有效 OOF 样本；40 条旧 fixture 无法
    // 形成有效区间，只能正确拒答。80 条仍是小型合成池，但足以验证路由后的可用预测。
    const N=80;
    const samplesA=[], samplesB=[];
    for(let i=0;i<N;i++){
      const x1=(i%10), x2=(i%5), x3=(i%7);
      samplesA.push({ p6a_x1:x1, p6a_x2:x2, p6a_y: 2*x1 + x2 + (i%3)*0.1 });
      samplesB.push({ p6b_x1:x1, p6b_x2:x2, p6b_x3:x3, p6b_y1: x1 + x2 + (i%2)*0.1, p6b_y2: x2 - x3 + 10 });
    }

    // 干净起点（忽略不存在工艺的清空报错）
    await mlBridge.clearMLData(PA).catch(()=>{});
    await mlBridge.clearMLData(PB).catch(()=>{});

    await t('S55-1 setSchema 按工艺路由（A=2特征1目标 / B=3特征2目标，维度各自正确）', async ()=>{
      const ra = await mlBridge.setSchema(['p6a_x1','p6a_x2'], ['p6a_y'], undefined, undefined, undefined, undefined, PA);
      const rb = await mlBridge.setSchema(['p6b_x1','p6b_x2','p6b_x3'], ['p6b_y1','p6b_y2'], undefined, undefined, undefined, undefined, PB);
      assert(ra.ok, 'A setSchema ok'); assertEq(ra.feature_count,2,'A 特征数'); assertEq(ra.label_count,1,'A 目标数');
      assert(rb.ok, 'B setSchema ok'); assertEq(rb.feature_count,3,'B 特征数'); assertEq(rb.label_count,2,'B 目标数');
    });

    let stA=null, stB=null;
    await t('S55-2 两工艺各自训练成功，池样本数互不混入（各 80 条）', async ()=>{
      const ra = await mlBridge.trainFromSamples(samplesA, PA);
      const rb = await mlBridge.trainFromSamples(samplesB, PB);
      assert(ra.ok, 'A train 入池 ok'); assert(rb.ok, 'B train 入池 ok');
      stA = await waitTrained(PA); stB = await waitTrained(PB);
      assertNotNull(stA,'A 训练状态'); assertNotNull(stB,'B 训练状态');
      assert(stA.status!=='failed', 'A 训练未失败: '+(stA.message||''));
      assert(stB.status!=='failed', 'B 训练未失败: '+(stB.message||''));
      assertEq(stA.sample_count, N, 'A 池仅含本工艺 80 样本（B 的 80 未混入）');
      assertEq(stB.sample_count, N, 'B 池仅含本工艺 80 样本（A 的 80 未混入）');
    });

    await t('S55-3 训练后各引擎目标/特征维度各自正确（不串味）', async ()=>{
      assert(stA.model_loaded && stB.model_loaded, '两引擎均已加载模型');
      assertEq([...(stA.targets||[])].sort().join(','), 'p6a_y', 'A 目标=自身');
      assertEq([...(stB.targets||[])].sort().join(','), 'p6b_y1,p6b_y2', 'B 目标=自身');
      assertEq(stA.feature_count, 2, 'A 特征维=2');
      assertEq(stB.feature_count, 3, 'B 特征维=3');
    });

    await t('S55-4 按任务工艺路由预测，各自返回本工艺目标（维度正确）', async ()=>{
      // 建两个任务并打上各自 process_code（predict 经 analysis_tasks.process_code 路由）
      const ta = taskRepo.createTask({ task_name:'P6_A', task_type:'target_achievement', task_source:'manual', confidentiality_level:'normal', creator_name:'自动测试', target_summary:'P6A' });
      const tb = taskRepo.createTask({ task_name:'P6_B', task_type:'target_achievement', task_source:'manual', confidentiality_level:'normal', creator_name:'自动测试', target_summary:'P6B' });
      db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PA, ta.id);
      db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PB, tb.id);
      const mkCtx = metrics => ({ layer3_process_dynamic: [{ stages: [{ units: [{ metrics }] }] }] });
      const oa = await mlBridge.predict({ task_id: ta.id, context_json: mkCtx([
        { field_code:'p6a_x1', actual_value:5 }, { field_code:'p6a_x2', actual_value:3 },
      ]) });
      const ob = await mlBridge.predict({ task_id: tb.id, context_json: mkCtx([
        { field_code:'p6b_x1', actual_value:5 }, { field_code:'p6b_x2', actual_value:3 }, { field_code:'p6b_x3', actual_value:2 },
      ]) });
      // XGBoost 路径 predictions 是 [{field_code,...}] 列表（非以目标为键的字典）
      const codesA = (JSON.parse(oa.prediction_json).predictions || []).map(p => p.field_code);
      const codesB = (JSON.parse(ob.prediction_json).predictions || []).map(p => p.field_code);
      assert(codesA.includes('p6a_y'), 'A 预测含本工艺目标 p6a_y');
      assert(!codesA.includes('p6b_y1') && !codesA.includes('p6b_y2'), 'A 预测不含 B 目标（无串味）');
      assert(codesB.includes('p6b_y1') && codesB.includes('p6b_y2'), 'B 预测含本工艺两目标');
      assert(!codesB.includes('p6a_y'), 'B 预测不含 A 目标（无串味）');
    });

    await t('S55-5 清空一个工艺池不影响另一个（FCC 样本不进 needle_coke 同构验证）', async ()=>{
      const cr = await mlBridge.clearMLData(PA); assert(cr.ok, 'A clearData ok');
      const sA = await mlBridge.getTrainStatus(PA);
      const sB = await mlBridge.getTrainStatus(PB);
      assertEq(sA.sample_count, 0, 'A 池已清空');
      assert(!sA.model_loaded, 'A 模型已卸载');
      assertEq(sB.sample_count, N, 'B 池不受 A 清空影响（仍 80）');
      assert(sB.model_loaded, 'B 模型仍在线');
    });

    // 清理：移除合成工艺池，避免污染开发机 models/ 目录
    await mlBridge.clearMLData(PA).catch(()=>{});
    await mlBridge.clearMLData(PB).catch(()=>{});
  }

  // ══ S56 #38-A Layer 2 — field_code 工艺内命名空间隔离（方案 B 反劫持不变量）══════
  // 核心安全不变量：两个具体工艺各建"同名"字段时，后者落 ${pc}__ 命名空间码，
  //   绝不静默劫持/覆盖前者；field_code 仍全局唯一（规则 #8 不破）。纯仓储层，离线可测。
  section('S56 #38-A Layer 2 字段工艺内命名空间隔离（反劫持不变量）');
  if(!graphRepo){ skip('graphRepo 未加载'); }
  else {
    const PA = 'ns_iso_a', PB = 'ns_iso_b', RAW = 'ns_shared_temp', NS = PB + '__' + RAW;
    // 前置清理（防上一轮残留）
    try{ graphRepo.deleteField(RAW); graphRepo.deleteField(NS); }catch(_){}

    await t('S56-1 首个工艺建字段：raw 码原样落库（无撞码不前缀）', () => {
      const e = graphRepo.upsertField({ field_code: RAW, field_name: '温度A', field_category: 'process_metric', process_code: PA });
      assertNotNull(e, '返回条目非空');
      assertEq(e.field_code, RAW, 'raw 码原样保留');
      assertEq(graphRepo.getField(RAW).process_code, PA, '归属工艺 A');
    });

    await t('S56-2 另一工艺同名建字段：命名空间化 + 前者绝不被劫持（核心）', () => {
      const e = graphRepo.upsertField({ field_code: RAW, field_name: '温度B', field_category: 'process_metric', process_code: PB });
      assertEq(e.field_code, NS, '后者落 ${pc}__ 命名空间码');
      assertEq(e.process_code, PB, '新字段归属工艺 B');
      // 反劫持：A 的原字段 process_code / field_name 均未被触碰
      const a = graphRepo.getField(RAW);
      assertNotNull(a, 'A 原字段仍在');
      assertEq(a.process_code, PA, 'A 字段归属未被改写（未劫持）');
      assertEq(a.field_name, '温度A', 'A 字段名未被覆盖');
    });

    await t('S56-3 field_code 全局唯一保持 + listFields 按工艺纯净分流', () => {
      const rows = db.prepare("SELECT field_code FROM field_dictionary WHERE field_code IN (?, ?)").all(RAW, NS);
      assertEq(rows.length, 2, '两条独立字段共存（各自全局唯一码）');
      const aList = graphRepo.listFields(undefined, PA).map(f => f.field_code);
      const bList = graphRepo.listFields(undefined, PB).map(f => f.field_code);
      assert(aList.includes(RAW) && !aList.includes(NS), 'A 工艺只见 raw 码');
      assert(bList.includes(NS) && !bList.includes(RAW), 'B 工艺只见命名空间码');
    });

    await t('S56-4 同工艺再 upsert 命名空间码：原地更新，绝无双前缀', () => {
      const e1 = graphRepo.upsertField({ field_code: NS, field_name: '温度B改', process_code: PB });
      assertEq(e1.field_code, NS, '已是 ${pc}__ 码 → 不再叠前缀');
      assertEq(graphRepo.getField(NS).field_name, '温度B改', '原地更新生效');
      // 用 raw 码 + B 工艺再次 upsert：折叠到同一命名空间码，不新增行
      const e2 = graphRepo.upsertField({ field_code: RAW, field_name: '温度B二次', process_code: PB });
      assertEq(e2.field_code, NS, '撞码再建 → 折叠到同一命名空间码');
      const cnt = db.prepare("SELECT COUNT(*) AS n FROM field_dictionary WHERE field_code IN (?, ?)").get(RAW, NS).n;
      assertEq(cnt, 2, '仍只有 2 条（未新增、未双前缀）');
    });

    await t('S56-5 不带工艺的 upsert（quick-create/属性编辑）不命名空间化', () => {
      const e = graphRepo.upsertField({ field_code: RAW, field_name: '温度A编辑' });
      assertEq(e.field_code, RAW, '无 process_code → 原地更新 raw 行，不前缀');
      assertEq(graphRepo.getField(RAW).process_code, PA, '未传工艺 → 归属不被清零（Layer 1 隔离语义）');
    });

    // 清理合成字段
    try{ graphRepo.deleteField(RAW); graphRepo.deleteField(NS); }catch(_){}
  }

  // ══ S57 #3 破坏性流程的 Capability op 必须注册（防退化为「未知的高危操作」）══════
  // 根因回放：graph:resetToBuiltin 消费 op='graph.reset'，auth:requestCapability 发令牌前
  //   先 HIGH_RISK_OPS.has(op) 校验——若 op 漏注册，「重置为内置图谱」点击即报
  //   「未知的高危操作: graph.reset」（#3 原始症状）。本段锁住破坏性流程依赖的 op 注册。
  section('S57 #3 破坏性 Capability op 注册回归');
  {
    let HRO = null;
    try { ({ HIGH_RISK_OPS: HRO } = require(path.join(R, 'dist/main/ipc-capabilities'))); } catch(_){}
    if (!HRO) { skip('ipc-capabilities 未加载'); }
    else {
      await t('S57-1 HIGH_RISK_OPS 为 Set', () => assert(HRO instanceof Set, '应为 Set'));
      await t('S57-2 graph.reset 已注册（#3 反退化核心）', () => assert(HRO.has('graph.reset'), 'graph.reset 必须在白名单，否则重置按钮报「未知的高危操作」'));
      await t('S57-3 破坏性流程依赖的其余 op 均注册', () => {
        ['graph.edit', 'pack.import', 'event.edit'].forEach(op =>
          assert(HRO.has(op), op + ' 必须在 HIGH_RISK_OPS'));
      });
    }
  }

}

module.exports = { run };

