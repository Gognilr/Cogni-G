'use strict';

/** V6.8 C1: task-local identifiers are projected and scanned on direct and CDP egress. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const ids = `c1_${Date.now()}`;
let failed = 0;
function test(name, run) {
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-c1-'));
  try {
    app.setPath('userData', userData);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(userData, 'c1.db'));
    const db = database.getDatabase();
    const actorId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role)
      VALUES (?, 'C1 回归操作员', 'x', 'operator')`).run(`${ids}_user`).lastInsertRowid);
    const processCode = `${ids}_process`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'C1 回归工艺', 1)`)
      .run(processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,creator_user_id,
       process_code,plant_code,target_summary)
      VALUES (?, ?, 'current_optimization','manual','draft','normal','C1 回归',?,?,?, 'C1 身份投影夹具')`)
      .run(`${ids}_task`, `${ids}分析任务`, actorId, processCode, `${ids}_plant`).lastInsertRowid);

    const areaId = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index)
      VALUES (?, ?, ?, 1)`).run(taskId, `${ids}_area`, `${ids}反应区`).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages
      (task_id,task_device_area_id,stage_code,stage_name,stage_index,stage_goal,stage_constraint)
      VALUES (?,?,?,?,1,?,?)`).run(taskId, areaId, `${ids}_stage`, `${ids}反应工段`, `${ids}目标`, `${ids}约束`).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units
      (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
      VALUES (?,?,?,?, 'reactor',1)`).run(taskId, stageId, `${ids}_unit`, `${ids}反应器`).lastInsertRowid);
    const materialId = Number(db.prepare(`INSERT INTO task_raw_materials
      (task_id,material_type_code,material_type_name,material_batch_code,supplier_code)
      VALUES (?,?,?,?,?)`).run(taskId, `${ids}_mat`, `${ids}催化原料`, `${ids}_batch`, `${ids}_supplier`).lastInsertRowid);
    const fieldCode = `${ids}_temperature`;
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value)
      VALUES (?,?,?,?,?, 321)`).run(taskId, stageId, unitId, fieldCode, `${ids}出口温度`);
    db.prepare(`INSERT INTO task_raw_material_metric_values
      (task_id,task_raw_material_id,field_code,field_name,value_number)
      VALUES (?,?,?,?, 1)`).run(taskId, materialId, `${ids}_material_metric`, `${ids}原料指标`);
    db.prepare(`INSERT INTO task_stage_result_values
      (task_id,task_process_stage_id,result_code,result_name,current_value_number)
      VALUES (?,?,?,?,1)`).run(taskId, stageId, `${ids}_stage_result`, `${ids}阶段结果`);
    db.prepare(`INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number)
      VALUES (?,?,?,1)`).run(taskId, `${ids}_product_metric`, `${ids}产品硫`);
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,aliases_json,process_code)
      VALUES (?,?,?,?)`).run(fieldCode, `${ids}出口温度字典名`, JSON.stringify([`${ids}-TIC-101.PV`]), processCode);
    db.prepare(`INSERT INTO field_classification (field_code,classification,external_send_allowed)
      VALUES (?,'B',1)`).run(fieldCode);
    db.prepare(`INSERT INTO historian_tag_mappings (tag_name,field_code) VALUES (?,?)`)
      .run(`${ids}-TIC-101.PV`, fieldCode);
    const graphNodeId = `${ids}-node-id`;
    const graphColumns = new Set(db.prepare("PRAGMA table_info(cp_graph_nodes)").all().map(row => row.name));
    const graphFields = ['node_id','node_type','display_name','node_code','parent_area_code','is_active'];
    const graphValues = [graphNodeId,'reactor',`${ids}设备名称`,`${ids}-RXN-101`,`${ids}_area`,1];
    if (graphColumns.has('process_code')) { graphFields.splice(3, 0, 'process_code'); graphValues.splice(3, 0, processCode); }
    db.prepare(`INSERT INTO cp_graph_nodes (${graphFields.join(',')}) VALUES (${graphFields.map(() => '?').join(',')})`)
      .run(...graphValues);
    const productId = Number(db.prepare(`INSERT INTO cp_graph_product_defs (product_code,product_name)
      VALUES (?,?)`).run(`${ids}_product`, `${ids}焦炭产品`).lastInsertRowid);
    db.prepare(`INSERT INTO cp_graph_product_metrics (product_id,field_code,field_name,unit)
      VALUES (?,?,?,'wt%')`).run(productId, `${ids}_product_sulfur`, `${ids}产品硫指标`);

    const projection = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-identity-projection'));
    const identities = [
      `${ids}_task`, `${ids}分析任务`, processCode, `${ids}_plant`, `${ids}_area`, `${ids}反应区`,
      `${ids}_stage`, `${ids}反应工段`, `${ids}_unit`, `${ids}反应器`, `${ids}_mat`, `${ids}催化原料`,
      `${ids}_batch`, `${ids}_supplier`, fieldCode, `${ids}出口温度字典名`, `${ids}-TIC-101.PV`,
      graphNodeId, `${ids}-RXN-101`, `${ids}设备名称`, `${ids}_product`, `${ids}焦炭产品`,
      `${ids}_product_sulfur`, `${ids}产品硫指标`,
    ];
    const rawPayload = {
      task: { task_code: `${ids}_task`, task_name: `${ids}分析任务`, process_code: processCode, plant_code: `${ids}_plant` },
      context: { area_code: `${ids}_area`, area_name: `${ids}反应区`, stage_code: `${ids}_stage`,
        stage_name: `${ids}反应工段`, units: [{ node_id: graphNodeId, node_code: `${ids}-RXN-101`,
          unit_code: `${ids}_unit`, unit_name: `${ids}反应器`, field_code: fieldCode }],
        material: { material_type_code: `${ids}_mat`, material_type_name: `${ids}催化原料`,
          material_batch_code: `${ids}_batch`, supplier_code: `${ids}_supplier` },
        product: { product_code: `${ids}_product`, product_name: `${ids}焦炭产品`,
          field_code: `${ids}_product_sulfur`, field_name: `${ids}产品硫指标` },
        local_note: identities.join(' / '),
      },
    };
    const projected = projection.projectOutboundIdentityPayload(taskId, rawPayload);
    const messages = [{ role: 'user', content: JSON.stringify(projected) }];
    const directBody = JSON.stringify({ model: 'fixture-model', messages, stream: true });
    const cdpPayload = projection.projectOutboundIdentityPayload(taskId, {
      header: { magic: 'CDP1', desensitized: true },
      task: rawPayload.task,
      request: { messages },
      allowed_action_targets: [{ field_code: fieldCode, unit: 'C' }],
    });

    test('任务、工艺、区域、工段、设备、物料、产品、字段码和位号均从结构与自由文本中投影', () => {
      for (const identity of identities) {
        assert(!JSON.stringify(projected).includes(identity), `结构化载荷仍含 ${identity}`);
        assert(!JSON.stringify(cdpPayload).includes(identity), `CDP 载荷仍含 ${identity}`);
      }
      assert(/^F_[A-F0-9]{20}$/.test(projected.context.units[0].field_code), '字段码必须输出稳定 F_ 代号');
    });

    test('直连最终序列化请求体和 CDP 最终载荷扫描均零命中', () => {
      assert.deepStrictEqual(projection.scanOutboundIdentityLeaks(taskId, directBody), []);
      projection.assertNoOutboundIdentityLeaks(taskId, directBody, 'direct');
      assert.deepStrictEqual(projection.scanOutboundIdentityLeaks(taskId, cdpPayload), []);
      projection.assertNoOutboundIdentityLeaks(taskId, cdpPayload, 'cdp');
      const mapping = db.prepare(`SELECT original_field_code,desensitized_value FROM task_field_mappings
        WHERE task_id=? AND original_field_code=? AND strategy_type='FIELD_ALIAS'`).get(taskId, fieldCode);
      assert(mapping && /^F_[A-F0-9]{20}$/.test(mapping.desensitized_value), '字段别名反查必须保留在本机映射表');
    });

    test('恢复任一明文后阻断并准确指出该本地身份', () => {
      const corrupted = `${directBody} ${identities[18]}`;
      const hits = projection.scanOutboundIdentityLeaks(taskId, corrupted);
      assert(hits.some(hit => hit.value === identities[18]), '扫描必须命中被恢复的设备位号');
      assert.throws(() => projection.assertNoOutboundIdentityLeaks(taskId, corrupted, 'direct'),
        error => error instanceof projection.OutboundIdentityProjectionError && error.message.includes(identities[18]));
    });

    test('所有直连 HTTP 发送点通过同一个最终请求体扫描包装器，CDP 扫描先于校验和', () => {
      const direct = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
      const cdp = fs.readFileSync(path.join(root, 'src/services/cdp-export-service.ts'), 'utf8');
      assert.strictEqual((direct.match(/executeHttpAttempt\(/g) || []).length, 1,
        '底层 HTTP 传输只允许出现在带最终扫描的集中包装器中');
      assert((direct.match(/executeGuardedOutboundAttempt\(/g) || []).length >= 5,
        '首次、诊断、工具轮与修正请求都必须使用最终扫描包装器');
      const projectedAt = cdp.indexOf('projectOutboundIdentityPayload(taskId, payload)');
      const serializedAt = cdp.indexOf('JSON.stringify(projectedPayload, null, 2)');
      const approvedAt = cdp.indexOf('await this.confirmExport(');
      const checksumAt = cdp.indexOf("crypto.createHash('sha256').update(utf8).digest()");
      assert(projectedAt >= 0 && projectedAt < serializedAt && serializedAt < approvedAt && approvedAt < checksumAt);
      assert(cdp.includes("inspectAuthorizedOutboundBody(taskId, body, 'cdp')"), 'CDP 必须扫描实际待写入正文');
    });

    test('T3_ALL_NARRATIVE_FIELDS_RESTORE_AND_EXPERIENCE_DRAFT_ZERO_ALIASES', () => {
      const {assertNoOutboundAliases}=require('../dist/services/outbound/legacy-material-aliases');
      const material = projection.projectOutboundIdentityText(taskId, `${ids}催化原料`);
      assert.match(material, /^物料_[A-F0-9]{20}$/);
      const fieldAlias=projection.projectOutboundIdentityPayload(taskId,{field_code:fieldCode}).field_code;
      const text=`降低${material}硫含量，核对${fieldAlias}`;
      const restored=projection.restoreOutboundIdentityPayload(taskId,{goal:{goal_text:text},objective:text,risk_notes:text,constraint_notes:text,evidence:{summary:text},explanations:[text]});
      assert.ok(restored.goal.goal_text.includes(`${ids}催化原料`),'T3_GOAL_TEXT_RESTORED');
      assertNoOutboundAliases(restored);
      db.prepare(`INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status,final_execution_value)
        VALUES(?,'T3-R','adjustment','quality',?,'field',?,'温度','increase','accepted',321)`).run(taskId,text,fieldCode);
      const drafts=require('../dist/services/experience-draft-service').experienceDraftService;
      const pending=drafts.persistForTask(taskId);
      assert.ok(pending.length>0);
      pending.forEach(draft=>assert.doesNotThrow(()=>assertNoOutboundAliases(draft),'T3_EXPERIENCE_DRAFT_ZERO_ALIASES'));
      const saved=drafts.confirm(pending[0].draft_id,'C1 回归操作员');
      assertNoOutboundAliases(db.prepare('SELECT experience_title,experience_body FROM expert_experiences WHERE id=?').get(saved.experience_id));
      assert.throws(()=>assertNoOutboundAliases({goal:'MAT_9999'}),/仍含未还原/,'T3_UNKNOWN_ALIAS_REFUSES_SAVE');
      for (const alias of ['F_0001', 'UNIT_21', '区域3', '工段7', '单元_8', '物料9', 'ACTOR_AB123456CD789012EFAA']) {
        assert.throws(() => assertNoOutboundAliases({ goal: alias }), /仍含未还原/, alias);
      }
    });
    console.log(failed === 0 ? 'TC68-C1-OUTBOUND-IDENTITY 全部通过' : `TC68-C1-OUTBOUND-IDENTITY 失败 ${failed} 项`);
  } catch (error) {
    failed++;
    console.error((error && error.stack) || error);
  } finally {
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* isolated fixture cleanup */ }
  }
  app.exit(failed === 0 ? 0 : 1);
});
