'use strict';

/** V6.3 Q1：V6.0 C1 数据血缘服务领域。 */
async function run({
  R, testDir, path, fs, dbMod, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SC1 · V6.0 C1 数据血缘服务（粒度裁定 4 / recordOrigin·Transformation·Consumption / traceBack·traceForward）');
  {
    let prov = null;
    try { prov = require(path.join(R, 'dist/services/data-provenance-service')); } catch (e) { /* skip below */ }

    const sc1Path = path.join(testDir, 'sc1_provenance_fixture.db');
    try { fs.rmSync(sc1Path, { force: true }); } catch (_) {}
    let sc1db = null;
    if (prov) {
      try { sc1db = dbMod.initDatabase(sc1Path); }
      catch (e) { console.log(`${C.yellow}⚠ SC1 建库失败: ${e.message}${C.reset}`); }
    }

    if (!prov || !sc1db) { skip('SC1 依赖缺失（data-provenance-service 未编译或建库失败）'); }
    else {
      // 前置：字段字典（field_code 有 FK）+ 一个导入批次（FILE 来源与聚合级都要 import_batch_id）
      const fdIns = sc1db.prepare('INSERT OR IGNORE INTO field_dictionary (field_code, field_name) VALUES (?, ?)');
      ['sc1_temp', 'sc1_press', 'sc1_lab_ph', 'sc1_cost'].forEach(fc => fdIns.run(fc, `SC1 ${fc}`));
      const batchInfo = sc1db.prepare(
        "INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, imported_by, imported_at) VALUES ('sc1.csv', 'sha-sc1-0001', 1000, 'imported', '测试', '2026-07-25T00:00:00.000Z')"
      ).run();
      const SC1_BATCH = Number(batchInfo.lastInsertRowid);
      const countRows = () => sc1db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get().n;

      await t('SC1-1 全局裁定 4 粒度映射：时序=聚合级，人工修正/化验/经济输入=逐值级', () => {
        assertEq(prov.resolveGranularity('TIMESERIES'), 'AGGREGATE', '时序数据必须聚合级');
        ['MANUAL_CORRECTION', 'LAB_RESULT', 'ECONOMIC_INPUT'].forEach(dc => {
          assertEq(prov.resolveGranularity(dc), 'PER_VALUE', `${dc} 必须逐值级`);
        });
        assertEq(prov.GRANULARITY_BY_DATA_CLASS.TIMESERIES, 'AGGREGATE', '映射表即裁定，勿改');
        let threw = false;
        try { prov.resolveGranularity('WHATEVER'); }
        catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_DATA_CLASS'; }
        assert(threw, '非法数据类别必须抛错，不得默认兜底');
      });

      await t('SC1-2 聚合级：同 import_batch × field_code 多次登记只有一行（pointCount 累加），不同字段各一行', () => {
        const before = countRows();
        const mk = (fieldCode, ts) => prov.recordOrigin({
          dataClass: 'TIMESERIES', fieldCode, importBatchId: SC1_BATCH,
          valueKind: 'OBSERVED', acquisitionSource: 'FILE',
          verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
          sourceSystem: 'DCS_FILE_EXPORT', sourceFileSha256: 'sha-sc1-0001',
          sourceLocator: 'Sheet1!A2', sourceDeclaredBy: '张工', sourceDeclaredAt: '2026-07-25T00:00:00.000Z',
          unit: '℃', timestamp: ts,
        }, sc1db);
        const a = mk('sc1_temp', '2026-07-25T01:00:00.000Z');
        const b = mk('sc1_temp', '2026-07-25T01:00:30.000Z');
        const c = mk('sc1_temp', '2026-07-25T01:01:00.000Z');
        assertEq(b.id, a.id, '同批次同字段第二点必须复用同一行（禁逐点建行）');
        assertEq(c.id, a.id, '同批次同字段第三点必须复用同一行');
        assertEq(c.pointCount, 3, 'pointCount 应累加到 3');
        assertEq(c.granularity, 'AGGREGATE');
        assertEq(c.entityType, prov.AGGREGATE_ENTITY_TYPE, '聚合级实体类型固定为 import_batch');
        assertEq(c.entityId, String(SC1_BATCH), '聚合级 entityId = importBatchId');
        const d = mk('sc1_press', '2026-07-25T01:00:00.000Z');
        assert(d.id !== a.id, '不同字段必须各占一行');
        assertEq(countRows(), before + 2, '3 点 + 1 点两字段 → 只新增 2 行');
      });

      await t('SC1-3 聚合级缺聚合键（importBatchId / fieldCode）被阻断且不落库', () => {
        const before = countRows();
        const base = {
          dataClass: 'TIMESERIES', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL',
          verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
        };
        [{ ...base, fieldCode: 'sc1_temp' }, { ...base, importBatchId: SC1_BATCH }].forEach(bad => {
          let threw = false;
          try { prov.recordOrigin(bad, sc1db); }
          catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_SOURCE' && /聚合级/.test(e.message); }
          assert(threw, `缺聚合键应阻断：${JSON.stringify(bad)}`);
        });
        assertEq(countRows(), before, '被拒的来源不得落库');
      });

      await t('SC1-4 逐值级：人工修正/化验/经济输入每个值各一行（同实体重复登记不合并）', () => {
        const before = countRows();
        const manual1 = prov.recordOrigin({
          dataClass: 'MANUAL_CORRECTION', entityType: 'task_process_metric_value', entityId: 'v-1001',
          fieldCode: 'sc1_temp', valueKind: 'OBSERVED', acquisitionSource: 'MANUAL',
          verificationStatus: 'VERIFIED', qualityGrade: 'A',
          verifiedBy: '李工', verifiedAt: '2026-07-25T02:00:00.000Z', verificationNote: '现场表读数修正',
          value: 502.1, unit: '℃',
        }, sc1db);
        const manual2 = prov.recordOrigin({
          dataClass: 'MANUAL_CORRECTION', entityType: 'task_process_metric_value', entityId: 'v-1001',
          fieldCode: 'sc1_temp', valueKind: 'OBSERVED', acquisitionSource: 'MANUAL',
          verificationStatus: 'VERIFIED', qualityGrade: 'A',
          verifiedBy: '李工', verifiedAt: '2026-07-25T03:00:00.000Z', verificationNote: '二次修正',
          value: 503.4, unit: '℃', version: 2,
        }, sc1db);
        assert(manual1.id !== manual2.id, '逐值级同实体两次修正必须两行（可逐值追责）');
        assertEq(manual2.granularity, 'PER_VALUE');
        assertEq(manual2.pointCount, 1, '逐值级 pointCount 恒为 1');
        const lab = prov.recordOrigin({
          dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'lab-77', fieldCode: 'sc1_lab_ph',
          valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL',
          verificationStatus: 'VERIFIED', qualityGrade: 'A', value: 7.2,
        }, sc1db);
        const econ = prov.recordOrigin({
          dataClass: 'ECONOMIC_INPUT', entityType: 'econ_price', entityId: 'price-9', fieldCode: 'sc1_cost',
          valueKind: 'ASSUMED', acquisitionSource: 'MANUAL',
          verificationStatus: 'UNVERIFIED', qualityGrade: 'C',
          verifiedBy: '王工', verifiedAt: '2026-07-25T04:00:00.000Z', verificationNote: '账套报价快照',
          value: 3800,
        }, sc1db);
        assertEq(lab.granularity, 'PER_VALUE');
        assertEq(econ.granularity, 'PER_VALUE');
        assertEq(countRows(), before + 4, '逐值级四次登记 → 四行');
        assertEq(prov.listLineageByEntity('task_process_metric_value', 'v-1001', sc1db).length, 2, '按实体可读回两版修正');
      });

      await t('SC1-5 非法来源一律拒绝且不落库（枚举/FILE 证据不全/MANUAL 缺复核/来源含网络地址）', () => {
        const before = countRows();
        const bads = [
          // 四正交维度枚举非法
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x1', valueKind: 'GUESSED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x2', valueKind: 'OBSERVED', acquisitionSource: 'OPC_UA', verificationStatus: 'VERIFIED', qualityGrade: 'A' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x3', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'TRUSTED', qualityGrade: 'A' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x4', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'S' },
          // FILE 来源证据不全（缺 sha256/locator/declaredBy）
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x5', valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: 'VERIFIED', qualityGrade: 'A', sourceSystem: 'LIMS_FILE_EXPORT', importBatchId: SC1_BATCH },
          // MANUAL 缺复核信息
          { dataClass: 'MANUAL_CORRECTION', entityType: 'task_process_metric_value', entityId: 'x6', valueKind: 'OBSERVED', acquisitionSource: 'MANUAL', verificationStatus: 'VERIFIED', qualityGrade: 'A' },
          // 来源写成网络地址（离线取证红线）
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x7', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A', sourceSystem: 'opc.tcp://10.0.0.8:4840' },
          { dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'x8', valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A', sourceSystem: '192.168.1.20' },
        ];
        bads.forEach(bad => {
          let threw = false;
          try { prov.recordOrigin(bad, sc1db); }
          catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_SOURCE'; }
          assert(threw, `非法来源应被拒：${JSON.stringify(bad)}`);
        });
        assertEq(countRows(), before, '全部非法来源都不得落库');
      });

      // —— 构造完整链路：聚合原始（FILE）→ 单位换算 → 协调值 → 模型输入/建议 ——
      const rawAgg = prov.recordOrigin({
        dataClass: 'TIMESERIES', fieldCode: 'sc1_temp', importBatchId: SC1_BATCH,
        valueKind: 'OBSERVED', acquisitionSource: 'FILE',
        verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
        sourceSystem: 'DCS_FILE_EXPORT', sourceFileSha256: 'sha-sc1-0001',
        sourceLocator: 'Sheet1!A2', sourceDeclaredBy: '张工', sourceDeclaredAt: '2026-07-25T00:00:00.000Z',
      }, sc1db);
      const converted = prov.recordOrigin({
        dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'conv-1', fieldCode: 'sc1_temp',
        valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL',
        verificationStatus: 'UNVERIFIED', qualityGrade: 'B', value: 775.3, unit: 'K',
      }, sc1db);
      const reconciled = prov.recordOrigin({
        dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'recon-1', fieldCode: 'sc1_temp',
        valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL',
        verificationStatus: 'VERIFIED', qualityGrade: 'A', value: 775.1, unit: 'K',
      }, sc1db);

      await t('SC1-6 recordTransformation：合法建边（多入一出各一行）；未知血缘/自环被拒', () => {
        const e1 = prov.recordTransformation({
          inputLineageIds: rawAgg.id, outputLineageId: converted.id,
          transformationType: 'unit_convert', formulaId: 'degC2K', parameters: { offset: 273.15 },
          performedBy: '系统',
        }, sc1db);
        assertEq(e1.length, 1, '一入一出 → 一条边');
        const e2 = prov.recordTransformation({
          inputLineageIds: [converted.id],
          outputLineageId: reconciled.id, transformationType: 'reconcile', performedBy: '系统',
        }, sc1db);
        assertEq(e2.length, 1);
        let threwUnknown = false;
        try { prov.recordTransformation({ inputLineageIds: 'not-exist', outputLineageId: reconciled.id, transformationType: 'x' }, sc1db); }
        catch (e) { threwUnknown = e.errorCode === 'PROVENANCE_UNKNOWN_LINEAGE'; }
        assert(threwUnknown, '未知上游血缘必须阻断');
        let threwSelf = false;
        try { prov.recordTransformation({ inputLineageIds: reconciled.id, outputLineageId: reconciled.id, transformationType: 'x' }, sc1db); }
        catch (e) { threwSelf = e.errorCode === 'PROVENANCE_INVALID_TRANSFORMATION'; }
        assert(threwSelf, '自环必须阻断');
      });

      await t('SC1-7 recordConsumption：白名单外消费方被拒；同一消费重复登记幂等', () => {
        const u1 = prov.recordConsumption({ lineageIds: reconciled.id, consumerType: 'model_run', consumerId: 'run-1', purpose: '模型输入' }, sc1db);
        const u1b = prov.recordConsumption({ lineageIds: reconciled.id, consumerType: 'model_run', consumerId: 'run-1', purpose: '模型输入' }, sc1db);
        assertEq(u1[0].id, u1b[0].id, '重复消费登记应幂等复用同一行');
        const u2 = prov.recordConsumption({ lineageIds: [reconciled.id], consumerType: 'recommendation', consumerId: 'rec-9' }, sc1db);
        assertEq(u2.length, 1);
        let threw = false;
        try { prov.recordConsumption({ lineageIds: reconciled.id, consumerType: 'chatbot', consumerId: 'c-1' }, sc1db); }
        catch (e) { threw = e.errorCode === 'PROVENANCE_INVALID_CONSUMER'; }
        assert(threw, `消费方类型必须在白名单内（${prov.CONSUMER_TYPES.join('/')}）`);
        let threwUnknown = false;
        try { prov.recordConsumption({ lineageIds: 'ghost', consumerType: 'task', consumerId: 't-1' }, sc1db); }
        catch (e) { threwUnknown = e.errorCode === 'PROVENANCE_UNKNOWN_LINEAGE'; }
        assert(threwUnknown, '消费不存在的血缘必须阻断');
      });

      await t('SC1-8 traceBack：从协调值回到 FILE 原始来源（两级祖先 + 源头证据齐全）', () => {
        const back = prov.traceBack(reconciled.id, undefined, sc1db);
        assertEq(back.target.id, reconciled.id);
        assertEq(back.ancestors.length, 2, '应回溯出换算值 + 聚合原始两级');
        assertEq(back.transformations.length, 2, '链路上应有两条变换边');
        assertEq(back.roots.length, 1, '源头唯一');
        assertEq(back.roots[0].id, rawAgg.id, '源头应是 import_batch 聚合行');
        assertEq(back.roots[0].acquisitionSource, 'FILE');
        assertEq(back.roots[0].sourceFileSha256, 'sha-sc1-0001', '源头必须带文件哈希证据');
        assertEq(back.roots[0].granularity, 'AGGREGATE');
        assertEq(back.truncated, false);
        const types = back.transformations.map(x => x.transformationType).sort();
        assertEq(types.join(','), 'reconcile,unit_convert');
      });

      await t('SC1-9 traceForward：从原始来源前推到下游派生值与消费方（模型运行/建议）', () => {
        const fwd = prov.traceForward(rawAgg.id, undefined, sc1db);
        assertEq(fwd.target.id, rawAgg.id);
        assertEq(fwd.descendants.length, 2, '下游应含换算值与协调值');
        assert(fwd.descendants.some(x => x.id === reconciled.id), '协调值应在下游集合内');
        const consumerKeys = fwd.consumers.map(c => `${c.consumerType}:${c.consumerId}`).sort();
        assertEq(consumerKeys.join(','), 'model_run:run-1,recommendation:rec-9', '应聚出全部下游消费方');
        assertEq(fwd.truncated, false);
        // 无下游的孤立行前推为空集
        const lone = prov.recordOrigin({
          dataClass: 'LAB_RESULT', entityType: 'lab_result', entityId: 'lab-lonely', fieldCode: 'sc1_lab_ph',
          valueKind: 'OBSERVED', acquisitionSource: 'INTERNAL', verificationStatus: 'VERIFIED', qualityGrade: 'A',
        }, sc1db);
        const empty = prov.traceForward(lone.id, undefined, sc1db);
        assertEq(empty.descendants.length, 0);
        assertEq(empty.consumers.length, 0);
      });

      await t('SC1-10 环路与未知 id：traceBack 不死循环、maxDepth 截断、未知 id 抛错', () => {
        const a = prov.recordOrigin({ dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'cyc-a', valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL', verificationStatus: 'UNVERIFIED', qualityGrade: 'C' }, sc1db);
        const b = prov.recordOrigin({ dataClass: 'DERIVED', entityType: 'derived_value', entityId: 'cyc-b', valueKind: 'CALCULATED', acquisitionSource: 'INTERNAL', verificationStatus: 'UNVERIFIED', qualityGrade: 'C' }, sc1db);
        prov.recordTransformation({ inputLineageIds: a.id, outputLineageId: b.id, transformationType: 'loop1' }, sc1db);
        prov.recordTransformation({ inputLineageIds: b.id, outputLineageId: a.id, transformationType: 'loop2' }, sc1db);
        const back = prov.traceBack(b.id, undefined, sc1db);
        assertEq(back.ancestors.length, 1, '环路应被 visited 去重，只回溯一次');
        const shallow = prov.traceBack(reconciled.id, { maxDepth: 1 }, sc1db);
        assertEq(shallow.truncated, true, 'maxDepth 到顶应标 truncated 而非抛错');
        let threw = false;
        try { prov.traceBack('no-such-lineage', undefined, sc1db); }
        catch (e) { threw = e.errorCode === 'PROVENANCE_UNKNOWN_LINEAGE'; }
        assert(threw, '未知血缘 id 应抛 PROVENANCE_UNKNOWN_LINEAGE');
      });

      await t('SC1-11 IPC 契约：provenance:* 三个写口校验 Capability Token 且 op 已注册为高危', () => {
        const ipcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/provenance.ts'), 'utf8');
        const caps = require(path.join(R, 'dist/main/ipc-capabilities'));
        assert(caps.HIGH_RISK_OPS.has('provenance.edit'), 'provenance.edit 必须在高危操作白名单内');
        ['provenance:record', 'provenance:recordTransformation', 'provenance:recordConsumption'].forEach(ch => {
          assert(ipcSrc.includes(`'${ch}'`), `应注册 ${ch}`);
        });
        assert(ipcSrc.includes("capabilityManager.verify(token, 'provenance.edit'"), '写口必须校验 provenance.edit token');
        assert(ipcSrc.includes('ctx.actor().name'), '变换操作人必须取主进程会话，不接受渲染层传名');
        const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
        assert(/provenance:\s*\{/.test(preloadSrc), 'preload 应暴露 provenance 命名空间');
      });

      try { sc1db.close(); } catch (_) {}
    }
  }

  // ══ SD1 · V6.0 D1 变量语义管理（field_dictionary 9 列 · 字典编辑器扩展 · 节点指标只读摘要）══
}

module.exports = { run };

