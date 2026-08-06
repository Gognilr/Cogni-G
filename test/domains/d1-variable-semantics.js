'use strict';

/** V6.3 Q1：V6.0 D1 变量语义管理领域。 */
async function run({
  R, testDir, path, fs, db, dbMod, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SD1 · V6.0 D1 变量语义管理（字典 9 列读写往返 · 非法枚举拒绝 · 节点指标只读摘要无第二写口）');
  {
    // 前面 SB1/SH1/SH2/SC1 等段各自把 getDatabase() 单例指向自己的 fixture 库并在段尾 close()，
    // 未复原主库；本段走 graphRepo（内部用单例 getDatabase()）而非显式 db 句柄，必须先复原，
    // 否则 upsertField/getField 会打到已关闭的连接上（同 SQW1 复原口径）。
    try { db = dbMod.initDatabase(path.join(testDir, 'gongzhice.db')); }
    catch (e) { console.log(`${C.yellow}⚠ SD1 复原主库失败: ${e.message}${C.reset}`); }

    await t('SD1-1 upsertField 可写入变量语义 8 列并原样读回', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const entry = graphRepo.upsertField({
        field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量',
        unit: '℃', field_category: 'process',
        variable_type: 'Quantity', variable_role: 'MV',
        is_manipulable: 1, can_ml_input: 1, can_econ_input: 0,
        normal_range_min: 10, normal_range_max: 90, max_step_change: 5,
      });
      assertEq(entry.variable_type, 'Quantity', 'variable_type 应原样写入');
      assertEq(entry.variable_role, 'MV', 'variable_role 应原样写入');
      assertEq(entry.is_manipulable, 1, 'is_manipulable 应为 1');
      assertEq(entry.can_ml_input, 1, 'can_ml_input 应为 1');
      assertEq(entry.can_econ_input, 0, 'can_econ_input 应为 0');
      assertEq(entry.normal_range_min, 10, 'normal_range_min 应原样写入');
      assertEq(entry.normal_range_max, 90, 'normal_range_max 应原样写入');
      assertEq(entry.max_step_change, 5, 'max_step_change 应原样写入');
      const reread = graphRepo.getField('TEST_D1_MV01');
      assertEq(reread.variable_role, 'MV', 'getField 重读应一致');
    });

    await t('SD1-2 不传 D1 语义列的再次 upsert 不清零既有值（隔离更新，同 monotonic_json/fluid 口径）', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const updated = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量（改名）' });
      assertEq(updated.variable_type, 'Quantity', 'variable_type 不应被不带该参数的 upsert 清零');
      assertEq(updated.variable_role, 'MV', 'variable_role 不应被清零');
      assertEq(updated.is_manipulable, 1, 'is_manipulable 不应被清零');
      assertEq(updated.normal_range_max, 90, 'normal_range_max 不应被清零');
    });

    await t('SD1-3 metadata_version 在语义列被显式编辑时递增', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const before = graphRepo.getField('TEST_D1_MV01').metadata_version;
      const after1 = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量', max_step_change: 8 });
      assertEq(after1.metadata_version, before + 1, '语义列被显式传入应使 metadata_version +1');
      // 不带任何 D1 语义列的普通 upsert 不应推高版本号
      const after2 = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量2' });
      assertEq(after2.metadata_version, after1.metadata_version, '不涉及语义列的编辑不应推高 metadata_version');
    });

    await t('SD1-4 variable_type 非法枚举值应被阻断式拒绝（不允许仅警告，同 field_code 唯一性口径）', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      let threw = false, msg = '';
      try {
        graphRepo.upsertField({ field_code: 'TEST_D1_BADTYPE', field_name: 'D1非法类型测试', variable_type: 'NotARealType' });
      } catch (e) { threw = true; msg = e.message || ''; }
      assert(threw, 'variable_type 非法枚举应抛错');
      assert(/variable_type/.test(msg), '错误信息应指出 variable_type');
      const leaked = graphRepo.getField('TEST_D1_BADTYPE');
      assert(!leaked, '被拒绝的写入不应残留任何字段记录');
    });

    await t('SD1-5 variable_role 非法枚举值应被阻断式拒绝', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      let threw = false;
      try {
        graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量', variable_role: 'NOT_A_ROLE' });
      } catch (e) { threw = true; }
      assert(threw, 'variable_role 非法枚举应抛错');
      // 拒绝后既有合法值不应被半写入污染
      const stillOk = graphRepo.getField('TEST_D1_MV01');
      assertEq(stillOk.variable_role, 'MV', '拒绝的写入不应污染既有 variable_role');
    });

    await t('SD1-6 合法空串/未设置 variable_type|variable_role 允许清空（非"不传"而是显式清空）', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      const cleared = graphRepo.upsertField({ field_code: 'TEST_D1_MV01', field_name: 'D1测试可操纵变量', variable_type: '', variable_role: '' });
      assertEq(cleared.variable_type, null, '显式传空串应清空为 NULL');
      assertEq(cleared.variable_role, null, '显式传空串应清空为 NULL');
    });

    await t('SD1-7 listNodeMetrics 只读摘要：D1 八列从 field_dictionary JOIN 读出，绑定表本身不存副本', () => {
      if (!graphRepo) { skip('graphRepo 未加载'); return; }
      graphRepo.upsertField({
        field_code: 'TEST_D1_MV02', field_name: 'D1测试第二可操纵变量',
        variable_type: 'Flow', variable_role: 'CV', is_manipulable: 0, can_econ_input: 1,
        normal_range_min: 1, normal_range_max: 2, max_step_change: 0.5,
      });
      const node = graphRepo.addNode({ nodeType: 'reactor', displayName: 'D1测试节点', x: 0, y: 0 });
      graphRepo.bindMetric({ node_id: node.node_id, field_code: 'TEST_D1_MV02' });
      const metrics = graphRepo.listNodeMetrics(node.node_id);
      const m = metrics.find(x => x.field_code === 'TEST_D1_MV02');
      assertNotNull(m, '绑定的测点应出现在列表中');
      assertEq(m.variable_type, 'Flow', '只读摘要应含 variable_type');
      assertEq(m.variable_role, 'CV', '只读摘要应含 variable_role');
      assertEq(m.can_econ_input, 1, '只读摘要应含 can_econ_input');
      assertEq(m.normal_range_max, 2, '只读摘要应含 normal_range_max');
      // 绑定表 cp_graph_node_metrics 本身不应新增任何 D1 语义列（全局裁定 5：不建平行真相源）
      const bindCols = db.prepare("PRAGMA table_info(cp_graph_node_metrics)").all().map(c => c.name);
      ['variable_type', 'variable_role', 'is_manipulable', 'can_ml_input', 'can_econ_input',
        'normal_range_min', 'normal_range_max', 'max_step_change'].forEach(col => {
        assert(!bindCols.includes(col), `cp_graph_node_metrics 不应有平行列 ${col}（元数据只在 field_dictionary）`);
      });
    });

    await t('SD1-8 渲染层：节点指标只读摘要函数无第二处 dict 写调用（全局裁定 5：不建第二编辑入口）', () => {
      const src = fs.readFileSync(path.join(R, 'src/renderer/pages/page-process-graph.js'), 'utf8');
      // 节点指标检视区：从 _pgLoadInspectorMetrics 起，到下一段"操作周期维度"分隔注释止
      const start = src.indexOf('async function _pgLoadInspectorMetrics');
      const end = src.indexOf('P0-A3 — 操作周期维度', start);
      assert(start > -1 && end > start, '应能定位节点指标检视区源码范围');
      const region = src.slice(start, end);
      assert(!/dict\.upsertField|dict\.deleteField/.test(region), '节点指标检视/只读摘要区不应出现字典写调用（唯一编辑入口=字段字典编辑器）');
      // 全文只应有一处 upsertField / deleteField 调用点（统一字段编辑器 pgDictSaveFieldEditor / pgDictDeleteField）
      const upsertCalls = (src.match(/window\.api\.dict\.upsertField\(/g) || []).length;
      const deleteCalls = (src.match(/window\.api\.dict\.deleteField\(/g) || []).length;
      assertEq(upsertCalls, 1, '全文应仅有一处 dict.upsertField 调用（字段字典编辑器）');
      assertEq(deleteCalls, 1, '全文应仅有一处 dict.deleteField 调用（字段字典编辑器）');
    });

    await t('SD1-9 IPC dict:upsertField 写口仍走既有 graph.edit Capability Token 鉴权（未新开平行写口）', () => {
      const ipcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/graph.ts'), 'utf8');
      const upsertBlock = ipcSrc.slice(ipcSrc.indexOf("'dict:upsertField'"), ipcSrc.indexOf("'dict:getField'"));
      assert(/requireGraphEdit\(capabilityToken\)/.test(upsertBlock), 'dict:upsertField 应校验 graph.edit token');
    });
  }

  return { db };
}

module.exports = { run };

