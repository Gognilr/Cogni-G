'use strict';

/** S47 C ?????? S48-S50 ?????????????? */
async function run(ctx) {
  const {
    R, path, db, dbMod, packSvc, processRepo, taskRepo, graphRepo, corpusRepo, auditRepo,
    section, t, skip, assert, assertEq, assertGt, assertNotNull,
  } = ctx;

  {
    section('S47 C 类字段强制外发阻断（无规则也屏蔽 · 优先于一切策略）');
    let pl47;
    try { ({ desensitizationPipeline: pl47 } = require(path.join(R,'dist/services/desensitization-pipeline'))); } catch (_) { /* skip */ }
    if (!pl47) { skip('S47 desensitizationPipeline 不可用'); }
    else {
      const st47 = Date.now();
      const cfield = 'S47_CSECRET_' + st47;
      const nfield = 'S47_NORMAL_' + st47;
      let tid47;

      await t('S47-0 建 C 类分级 + 任务（external_send_allowed=0）', () => {
        auditRepo.upsertFieldClassification({ field_code: cfield, field_category: '产品', classification: 'C' });
        assertEq(auditRepo.getFieldClassification(cfield).external_send_allowed, 0, 'C 类 external_send_allowed=0');
        const tr = taskRepo.createTask({ task_name: 'S47', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 't', creator_name: 'S47' });
        tid47 = tr.id; assertNotNull(tid47);
      });

      await t('S47-1 layer5 C 类实测屏蔽，目标值剥离；普通字段仍有脱敏结果', () => {
        const pkg = { layer5_product_quality: [
          { field_code: cfield, field_name: '机密规格', current_value: 999, target_value: 1000, is_external_send: 1 },
          { field_code: nfield, field_name: '普通指标', current_value: 50, target_value: 55, is_external_send: 1 },
        ]};
        const out = pl47.desensitize(tid47, pkg, {}); // 无 templateId → 无规则
        const cp = out.layer5_product_quality.find(p => p.field_code === cfield);
        const np = out.layer5_product_quality.find(p => p.field_code === nfield);
        assertEq(cp.current_value, '[已屏蔽-核心机密]', 'C 类 current 应强制屏蔽');
        assert(!('target_value' in cp) && !('target_value' in np), '第 5 层白名单剥离目标值');
        assert(np.current_value !== '[已屏蔽-核心机密]', '普通字段不应被屏蔽');
      });

      await t('S47-2 layer3 C 类实测屏蔽，设定值与统计原值剥离', () => {
        const pkg = { layer3_process_dynamic: [{ area_code: 'A', stages: [{ stage_code: 'S', units: [{ unit_code: 'U', metrics: [
          { field_code: cfield, field_name: '机密', actual_value: 1, setpoint_value: 2, average_value: 3, max_value: 4, min_value: 5, is_external_send: 1 },
        ]}]}]}]};
        const out = pl47.desensitize(tid47, pkg, {});
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertEq(m.actual_value, '[已屏蔽-核心机密]', '实测值应屏蔽');
        ['setpoint_value','average_value','max_value','min_value'].forEach(k => assert(!(k in m), k + ' 应剥离'));
      });

      await t('S47-3 C 类映射落 P0_BLOCK 策略', () => {
        const row = db.prepare("SELECT strategy_type FROM task_field_mappings WHERE task_id=? AND original_field_code=? ORDER BY id DESC LIMIT 1").get(tid47, cfield);
        assertNotNull(row); assertEq(row.strategy_type, 'P0_BLOCK');
      });
    }
  }

  // ── S48 P0-#2 任务归属键迁移（creator_user_id）─────────────────────────────
  {
    section('S48 P0-#2 任务归属键迁移（写入/过滤/assertTaskAccess/克隆/归档/回填/改名不失主/子记录反查）');
    const userRepo = require(path.join(R,'dist/repositories/user-repository')).userRepository;
    const en48 = require(path.join(R,'dist/shared/enums'));
    const ipcCtxMod = require(path.join(R,'dist/main/ipc-context'));
    const ctx48 = ipcCtxMod.createIpcContext();

    const mkUser = (uname, dname, role='operator') => userRepo.create({ username: uname, display_name: dname, password_hash: 'x'.repeat(20), role });
    const mkTask = (name, uid) => taskRepo.createTask({
      task_name: name, task_type: en48.TaskType.CURRENT_OPTIMIZATION,
      task_source: en48.TaskSource.MANUAL_CREATE, confidentiality_level: en48.ConfidentialityLevel.NORMAL,
      target_summary: 't', creator_name: 'disp48', creator_user_id: uid,
    });
    const stamp = Date.now();
    let uA, uB, tA, tB, tNull;

    await t('S48-0 建测试用户/任务（A 拥有 tA、B 拥有 tB、tNull 无主）', ()=>{
      uA = mkUser('s48_a_'+stamp, 'S48OwnerA');
      uB = mkUser('s48_b_'+stamp, 'S48OwnerB');
      tA = mkTask('S48-taskA', uA.id);
      tB = mkTask('S48-taskB', uB.id);
      tNull = mkTask('S48-taskNull', null);
      assertNotNull(uA.id); assertNotNull(tA.id);
    });

    await t('S48-1 createTask 写入 creator_user_id；getTaskCreatorUserId 区分有主/无主/不存在', ()=>{
      const r = taskRepo.getTaskCreatorUserId(tA.id);
      assertEq(r.exists, true); assertEq(r.creatorUserId, uA.id);
      const rn = taskRepo.getTaskCreatorUserId(tNull.id);
      assertEq(rn.exists, true); assertEq(rn.creatorUserId, null, '无主任务 creatorUserId 应为 null');
      assertEq(taskRepo.getTaskCreatorUserId(99999999).exists, false, '不存在任务 exists=false');
    });

    await t('S48-2 listTasks 按 creator_user_id 过滤：仅本人任务，无主任务不出现', ()=>{
      const listA = taskRepo.listTasks({ creator_user_id: uA.id, limit: 500 });
      assert(listA.tasks.some(x=>x.id===tA.id), 'A 应见 tA');
      assert(!listA.tasks.some(x=>x.id===tB.id), 'A 不应见 tB');
      assert(!listA.tasks.some(x=>x.id===tNull.id), 'A 不应见无主任务');
    });

    await t('S48-3 assertTaskAccess：自己放行/他人拒绝/无主拒绝/不存在放行/admin 全放行', ()=>{
      ipcCtxMod.setCurrentUser({ id: uA.id, username: 'x', display_name: 'S48OwnerA', role: 'operator' });
      ctx48.assertTaskAccess(tA.id); // 自己 → 不抛
      let threw=false; try{ ctx48.assertTaskAccess(tB.id); }catch(_){ threw=true; } assert(threw, '他人任务应拒绝');
      threw=false; try{ ctx48.assertTaskAccess(tNull.id); }catch(_){ threw=true; } assert(threw, '无主任务 operator 应拒绝');
      ctx48.assertTaskAccess(99999999); // 不存在 → 放行
      ipcCtxMod.setCurrentUser({ id: uA.id, username: 'x', display_name: 'AdminX', role: 'admin' });
      ctx48.assertTaskAccess(tB.id); ctx48.assertTaskAccess(tNull.id); // admin 全放行
      ipcCtxMod.setCurrentUser(null);
    });

    await t('S48-4 cloneTask 新任务归属 = 克隆者 id', ()=>{
      const cloned = taskRepo.cloneTask(tA.id, 'CloneDisp', uB.id);
      assertNotNull(cloned); assertEq(taskRepo.getTaskCreatorUserId(cloned.id).creatorUserId, uB.id);
    });

    await t('S48-5 archiveTask 复制 creator_user_id 到归档表', ()=>{
      // archiveTask 要求 review_completed 状态，直接置位再归档
      db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(tB.id);
      const ar = taskRepo.archiveTask(tB.id, 'archiver');
      assert(ar.success, 'archiveTask 应成功: '+(ar.error||''));
      const row = db.prepare('SELECT creator_user_id FROM analysis_tasks_archive WHERE original_task_id = ?').get(tB.id);
      assertNotNull(row); assertEq(row.creator_user_id, uB.id);
    });

    await t('S48-6 回填：唯一 display_name 匹配→填充；多义→保持 NULL', ()=>{
      const uUniq = mkUser('s48_uniq_'+stamp, 'S48Uniq'+stamp);
      const rUniq = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',datetime('now'),datetime('now'))")
        .run('S48-BF-U-'+stamp,'bf-u','current_optimization','manual_create','normal','t','S48Uniq'+stamp);
      mkUser('s48_d1_'+stamp, 'S48Dup'+stamp); mkUser('s48_d2_'+stamp, 'S48Dup'+stamp);
      const rDup = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'draft',datetime('now'),datetime('now'))")
        .run('S48-BF-D-'+stamp,'bf-d','current_optimization','manual_create','normal','t','S48Dup'+stamp);
      dbMod.backfillTaskCreatorUserId(db);
      assertEq(db.prepare('SELECT creator_user_id FROM analysis_tasks WHERE id=?').get(rUniq.lastInsertRowid).creator_user_id, uUniq.id, '唯一匹配应回填');
      assertEq(db.prepare('SELECT creator_user_id FROM analysis_tasks WHERE id=?').get(rDup.lastInsertRowid).creator_user_id, null, '多义应保持 NULL');
    });

    await t('S48-7 改名不失主：改 display_name 后该用户仍能 listTasks 看到自己任务（归属用 id 非 display_name）', ()=>{
      userRepo.updateProfile(uA.id, { display_name: 'S48OwnerA_Renamed' });
      const listA = taskRepo.listTasks({ creator_user_id: uA.id, limit: 500 });
      assert(listA.tasks.some(x=>x.id===tA.id), '改名后仍应见 tA');
    });

    await t('S48-8 A-1 子记录归属反查：插入 tA 的原料子记录→反查得 tA；operator B 经其 id assertTaskAccess 被拒', ()=>{
      // process:* 按子记录 id 操作的 handler 用同样的"反查 task_id → assertTaskAccess"机制
      const r = db.prepare("INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)").run(tA.id, 'X', 'X');
      const looked = db.prepare("SELECT task_id FROM task_raw_materials WHERE id=?").get(r.lastInsertRowid);
      assertEq(looked.task_id, tA.id, '子记录反查 task_id 正确');
      ipcCtxMod.setCurrentUser({ id: uB.id, username: 'y', display_name: 'S48OwnerB', role: 'operator' });
      let threw=false; try{ ctx48.assertTaskAccess(looked.task_id); }catch(_){ threw=true; }
      assert(threw, 'B 经 A 的子记录反查到的 task 应被拒');
      ipcCtxMod.setCurrentUser(null);
    });
  }

  // ── S49 多工艺架构阶段 A ─────────────────────────────────────────────────
  section('S49 多工艺架构阶段 A — process_defs + 节点/字段 process_code 过滤');
  {
    await t('S49-1 process_defs 表存在且 needle_coke 行已种入', () => {
      const row = db.prepare("SELECT * FROM process_defs WHERE process_code = 'needle_coke'").get();
      assertNotNull(row, 'needle_coke 行应存在');
      assertEq(row.is_builtin, 1, 'is_builtin 应为 1');
      assertEq(row.pack_id, 'builtin-needle-coke', 'pack_id 应为 builtin-needle-coke');
    });

    await t('S49-2 nc-* 节点已回填 process_code=needle_coke', () => {
      const cnt = db.prepare(
        "SELECT COUNT(*) AS c FROM cp_graph_nodes WHERE node_id LIKE 'nc-%' AND process_code = 'needle_coke'"
      ).get().c;
      assertGt(cnt, 0, 'nc-* 节点应已回填 process_code');
    });

    await t('S49-3 listProcesses() 返回含 needle_coke 的列表', () => {
      const list = graphRepo.listProcesses();
      assert(Array.isArray(list), 'listProcesses 应返回数组');
      assertGt(list.length, 0, '列表不应为空');
      const nc = list.find(p => p.process_code === 'needle_coke');
      assertNotNull(nc, '应含 needle_coke 条目');
      assertNotNull(nc.process_name, 'process_name 不应为空');
    });

    await t('S49-4 listAllNodes(needle_coke) 仅返回 needle_coke 节点', () => {
      const all = graphRepo.listAllNodes();
      const filtered = graphRepo.listAllNodes('needle_coke');
      assert(Array.isArray(filtered), '过滤结果应为数组');
      assert(filtered.every(n => n.process_code === 'needle_coke'), '所有返回节点的 process_code 应为 needle_coke');
      // 如果存在 nc-* 节点，过滤结果数量应 ≤ 全量
      assert(filtered.length <= all.length, '过滤结果不应超过全量');
    });

    await t('S49-5 listAllNodes(空字符串) 返回全量节点（不过滤）', () => {
      const all  = graphRepo.listAllNodes();
      const none = graphRepo.listAllNodes('');
      assertEq(all.length, none.length, '空字符串应等同不过滤');
    });

    await t('S49-6 addNode 支持传入 processCode 并落库', () => {
      const stamp49 = 'S49_' + Date.now();
      const tok49 = require('crypto').randomUUID();
      const r = graphRepo.addNode({
        displayName: 'S49TestNode',
        nodeType: 'sensor',
        x: 0, y: 0,
        processCode: 'needle_coke',
      });
      assert(r && r.node_id, 'addNode 应返回 node_id');
      const row = db.prepare('SELECT process_code FROM cp_graph_nodes WHERE node_id = ?').get(r.node_id);
      assertEq(row.process_code, 'needle_coke', 'addNode 写入的 process_code 应为 needle_coke');
      // 清理
      db.prepare('UPDATE cp_graph_nodes SET is_active = 0 WHERE node_id = ?').run(r.node_id);
    });

    await t('S49-7 process_code 列在 cp_graph_area_defs / cp_graph_stage_defs / field_dictionary 均存在', () => {
      const areaCol  = db.prepare("PRAGMA table_info(cp_graph_area_defs)").all().some(c => c.name === 'process_code');
      const stageCol = db.prepare("PRAGMA table_info(cp_graph_stage_defs)").all().some(c => c.name === 'process_code');
      const fieldCol = db.prepare("PRAGMA table_info(field_dictionary)").all().some(c => c.name === 'process_code');
      const taskCol  = db.prepare("PRAGMA table_info(analysis_tasks)").all().some(c => c.name === 'process_code');
      assert(areaCol,  'cp_graph_area_defs 应有 process_code 列');
      assert(stageCol, 'cp_graph_stage_defs 应有 process_code 列');
      assert(fieldCol, 'field_dictionary 应有 process_code 列');
      assert(taskCol,  'analysis_tasks 应有 process_code 列');
    });
  }

  // ── S50 多工艺架构阶段 B4 — 提示词/CBR/Few-Shot 按工艺隔离 ─────────────────
  section('S50 多工艺阶段 B4 — 领域块/CBR/Few-Shot 工艺隔离');
  if(!packSvc || !processRepo || !taskRepo){ skip('S50 依赖未加载'); }
  else {
    const promptSvc = (()=>{ try { return require(path.join(R,'dist/services/prompt-rendering-service')).promptRenderingService; } catch { return null; } })();
    const DBA = 'DOMAIN_BLOCK_A_b4xyz', DBB = 'DOMAIN_BLOCK_B_b4xyz';

    await t('S50-1 importPack 把领域块写入 process_defs[工艺]，不写全局键', () => {
      const packA = { manifest:{ pack_id:'tp-a', pack_name:'TPA', industry:'ind_a', version:'1.0.0', created_by:'t', schema_version:1, process_code:'tp_a' }, payload:{ prompt_domain_block: DBA } };
      const r = packSvc.importPack(db, packA, { strategy:'skip', packId:'tp-a' });
      assert(r.ok, 'importPack A 成功: '+(r.error||''));
      const rowA = db.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='tp_a'").get();
      assertNotNull(rowA); assertEq(rowA.prompt_domain_block, DBA, 'tp_a 领域块已写入 process_defs');
      // 全局键不应被本次导入写成 DBA（已废弃，不再使用）
      const gk = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key='pack_prompt_domain_block'").get();
      assert(!gk || gk.setting_value !== DBA, '领域块不写全局键');
    });

    await t('S50-2 第二个工艺包导入不覆盖第一个工艺的领域块（无串味）', () => {
      const packB = { manifest:{ pack_id:'tp-b', pack_name:'TPB', industry:'ind_b', version:'1.0.0', created_by:'t', schema_version:1, process_code:'tp_b' }, payload:{ prompt_domain_block: DBB } };
      const r = packSvc.importPack(db, packB, { strategy:'skip', packId:'tp-b' });
      assert(r.ok, 'importPack B 成功: '+(r.error||''));
      const rowA = db.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='tp_a'").get();
      const rowB = db.prepare("SELECT prompt_domain_block FROM process_defs WHERE process_code='tp_b'").get();
      assertEq(rowA.prompt_domain_block, DBA, 'tp_a 领域块未被 B 覆盖');
      assertEq(rowB.prompt_domain_block, DBB, 'tp_b 领域块独立存储');
    });

    await t('S50-3 exportPack 按工艺读出对应领域块', () => {
      const packExpA = packSvc.exportPack(db, {}, { processCode:'tp_a' });
      const packExpB = packSvc.exportPack(db, {}, { processCode:'tp_b' });
      assertEq(packExpA.payload.prompt_domain_block, DBA, '导出 tp_a 领域块');
      assertEq(packExpB.payload.prompt_domain_block, DBB, '导出 tp_b 领域块');
      assertEq(packExpA.manifest.process_code, 'tp_a', '导出 manifest 带工艺');
    });

    // 渲染层：领域块按 task.process_code 解析（命中即用 / 无则空 / 无全局回退）
    let rtA, rtNull, rtB;
    await t('S50-4 prompt 渲染：领域块按工艺解析（命中 A）', () => {
      if(!promptSvc){ skip('promptSvc 未加载'); return; }
      const ta = taskRepo.createTask({ task_name:'B4_A', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      db.prepare("UPDATE analysis_tasks SET process_code='tp_a' WHERE id=?").run(ta.id);
      const ver = { template_code:'TEST', version_no:1, role_prompt:'ROLE', task_prompt:'TASK', data_prompt:'DATA', reasoning_prompt:'REASON', output_prompt:'OUT', extra_prompt:null };
      const detail = processRepo.getTaskDetail(ta.id);
      rtA = promptSvc.renderTemplate(ver, detail);
      assert(rtA.rendered_text.includes(DBA), '工艺 A 任务注入 A 领域块');
      assert(!rtA.rendered_text.includes(DBB), '不串入 B 领域块');
    });

    await t('S50-5 prompt 渲染：未分类任务无领域块（无全局回退）', () => {
      if(!promptSvc){ skip('promptSvc 未加载'); return; }
      const tn = taskRepo.createTask({ task_name:'B4_NULL', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      // process_code 保持 NULL
      const ver = { template_code:'TEST', version_no:1, role_prompt:'ROLE', task_prompt:'TASK', data_prompt:'DATA', reasoning_prompt:'REASON', output_prompt:'OUT', extra_prompt:null };
      const detail = processRepo.getTaskDetail(tn.id);
      rtNull = promptSvc.renderTemplate(ver, detail);
      assert(!rtNull.rendered_text.includes(DBA) && !rtNull.rendered_text.includes(DBB), '未分类任务不注入任何工艺领域块');
    });

    await t('S50-6 CBR 相似案例按工艺隔离（仅同工艺归档任务）', () => {
      // 查询任务（tp_a）+ 同工艺归档任务 Sa + 异工艺归档任务 Sb，特征相近
      const mkMetricTask = (name, proc, status, vals) => {
        const r = taskRepo.createTask({ task_name:name, task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
        db.prepare("UPDATE analysis_tasks SET process_code=?, task_status=? WHERE id=?").run(proc, status, r.id);
        // 满足 task_process_metric_values.task_process_stage_id NOT NULL + FK：建最小 area→stage
        const areaId = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, 'B4A', 'B4区', 0)").run(r.id).lastInsertRowid;
        const stageId = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, 'B4S', 'B4段', 0)").run(r.id, areaId).lastInsertRowid;
        const unitId = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index, is_key_unit) VALUES (?, ?, 'B4U', 'B4单元', 'unit', 0, 0)").run(r.id, stageId).lastInsertRowid;
        for (const [fc, v] of vals) {
          db.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, is_external_send) VALUES (?,?,?,?,?,?,1)").run(r.id, stageId, unitId, fc, fc, v);
        }
        return r.id;
      };
      const qId = mkMetricTask('B4_Q', 'tp_a', 'draft', [['b4_f1', 100],['b4_f2', 50]]);
      const saId = mkMetricTask('B4_Sa', 'tp_a', 'archived', [['b4_f1', 101],['b4_f2', 51]]);
      const sbId = mkMetricTask('B4_Sb', 'tp_b', 'archived', [['b4_f1', 102],['b4_f2', 49]]);
      const sims = taskRepo.findSimilarArchivedTasks(qId, 5);
      const ids = sims.map(s => s.task_id);
      assert(ids.includes(saId), '应召回同工艺(tp_a)归档任务');
      assert(!ids.includes(sbId), '不应召回异工艺(tp_b)归档任务');
    });

    await t('S50-7 Few-Shot 语料按工艺隔离（list + listFewShotWithVectors）', () => {
      if(!corpusRepo){ skip('corpusRepo 未加载'); return; }
      // 两条语料分别归属 tp_a / tp_b 源任务
      const srcA = taskRepo.createTask({ task_name:'B4_corpA', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      const srcB = taskRepo.createTask({ task_name:'B4_corpB', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'b4', target_summary:'t' });
      db.prepare("UPDATE analysis_tasks SET process_code='tp_a' WHERE id=?").run(srcA.id);
      db.prepare("UPDATE analysis_tasks SET process_code='tp_b' WHERE id=?").run(srcB.id);
      const { qualify } = require('../fixtures/q163-corpus');
      qualify(db, srcA.id); qualify(db, srcB.id);
      const ea = corpusRepo.create({ task_id:srcA.id, usable_for_fewshot:true, task_type:'current_optimization', fewshot_question:'QA', fewshot_answer:'AA', desensitized_prompt:'QA', cloud_response_full:'AA' });
      const eb = corpusRepo.create({ task_id:srcB.id, usable_for_fewshot:true, task_type:'current_optimization', fewshot_question:'QB', fewshot_answer:'AB', desensitized_prompt:'QB', cloud_response_full:'AB' });
      corpusRepo.validate(ea.corpus_uuid, 'b4'); corpusRepo.validate(eb.corpus_uuid, 'b4');
      corpusRepo.setFeatureVector(ea.corpus_uuid, JSON.stringify({ b4_f1: 1, b4_f2: 1 }));
      corpusRepo.setFeatureVector(eb.corpus_uuid, JSON.stringify({ b4_f1: 1, b4_f2: 1 }));
      // list 隔离
      const listA = corpusRepo.list({ usable_for_fewshot:true, validated_only:true, process_isolation:{ code:'tp_a' } });
      const uuA = listA.entries.map(e => e.corpus_uuid);
      assert(uuA.includes(ea.corpus_uuid), 'list 应含 tp_a 语料');
      assert(!uuA.includes(eb.corpus_uuid), 'list 不应含 tp_b 语料');
      // listFewShotWithVectors 隔离
      const vecA = corpusRepo.listFewShotWithVectors({ code:'tp_a' });
      const vUuA = vecA.map(e => e.corpus_uuid);
      assert(vUuA.includes(ea.corpus_uuid), 'vectors 应含 tp_a 语料');
      assert(!vUuA.includes(eb.corpus_uuid), 'vectors 不应含 tp_b 语料');
      // 无隔离参数时全量（兼容旧调用）
      const allVec = corpusRepo.listFewShotWithVectors();
      const allUu = allVec.map(e => e.corpus_uuid);
      assert(allUu.includes(ea.corpus_uuid) && allUu.includes(eb.corpus_uuid), '不传隔离参数返回全量');
    });
  }

}

module.exports = { run };

