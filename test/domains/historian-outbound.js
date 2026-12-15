'use strict';

/**
 * 全量回归套件的历史导入与外发标识安全域（S33、S35、S54）。
 *
 * 历史导入、外发金丝雀和结构标识脱敏均只依赖主运行器注入的
 * 临时目录、数据库模块、图谱/任务 repository 与断言辅助函数。
 */
async function run(ctx) {
  const {
    R, path, fs, testDir, dbMod, graphRepo, taskRepo,
    section, t, skip, assert, assertEq, assertNotNull,
  } = ctx;

  // ══ S33 P0-B1 历史数据离线文件导入网关 ══════════════════════════════════
    section('S33 P0-B1 历史导入网关（解析/防重/重叠读数去重/稳态窗/确认/回填）');

  let histSvc = null;
  try { ({ historianImportService: histSvc } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* 加载失败下方 skip */ }

  if (!histSvc || !dbMod || !graphRepo) { skip('historian-import-service 或依赖缺失'); }
  else {
    const hdb = dbMod.getDatabase();
    let histBatchId = null;
    let overlapBatchId = null;
    const historianReader = processCode => require(path.join(R, 'dist/services/authorized-historian-reader'))
      .createProcessHistorianReader(hdb, { processCode, purpose: 'display' });
    const readH33Temp = (start, end) => historianReader('needle_coke').readFieldSeries({
      fieldCode: 'H33_TEMP', start, end, pageSize: 100,
    }).points;

    await t('S33-1 导入表与规范来源表 + field_dictionary.is_steady_key 列存在', () => {
      for (const tb of ['historian_tag_mappings', 'historian_import_batches', 'historian_observations', 'historian_observation_sources', 'historian_unmapped_rows', 'steady_state_windows']) {
        const row = hdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tb);
        assertNotNull(row, `表 ${tb} 应存在`);
      }
      const cols = hdb.prepare("PRAGMA table_info(field_dictionary)").all().map(c => c.name);
      assert(cols.includes('is_steady_key'), 'field_dictionary 应含 is_steady_key 列');
    });

    await t('S33-2 映射 upsert：field_code 不存在于字典 → 阻断报错', () => {
      let threw = false;
      try { histSvc.upsertMapping({ tag_name: 'TIC-9999.PV', field_code: 'NOT_EXIST_FIELD' }); } catch (e) { threw = true; }
      assert(threw, '不存在的 field_code 应阻断');
    });

    await t('S33-3 CSV 宽表导入（含未映射位号 + 坏行 → 计数不静默丢弃）', async () => {
      graphRepo.upsertField({ field_code: 'H33_TEMP', field_name: '历史温度', unit: '℃', field_category: 'process', process_code:'needle_coke' });
      graphRepo.upsertField({ field_code: 'H33_PRES', field_name: '历史压力', unit: 'MPa', field_category: 'process', process_code: 'needle_coke' });
      histSvc.upsertMapping({ tag_name: 'TI-3301.PV', field_code: 'H33_TEMP' });
      histSvc.upsertMapping({ tag_name: 'PI-3302.PV', field_code: 'H33_PRES', scale_factor: 0.001 }); // kPa→MPa
      const csvPath = path.join(testDir, 'h33_wide.csv');
      const lines = ['time,TI-3301.PV,PI-3302.PV,FI-3399.PV'];
      for (let i = 0; i < 10; i++) {
        const mm = String(i * 5).padStart(2, '0');
        lines.push(`2026-01-01 08:${mm}:00,${100 + i},${2000 + i},${50 + i}`);
      }
      lines.push('BAD_TIMESTAMP,1,2,3'); // 坏行
      fs.writeFileSync(csvPath, '﻿' + lines.join('\r\n'), 'utf8'); // 带 BOM + CRLF
      const rep = await histSvc.importFile({ filePath: csvPath, layout: 'wide', operatorName: '测试',processCode:'needle_coke' });
      histBatchId = rep.batchId;
      assertEq(rep.insertedSamples, 20, '2 个已映射位号 × 10 行 = 20 样本点');
      assertEq(rep.unmappedRowsStored, 10, 'FI-3399.PV 未映射 10 行暂存');
      assertEq(rep.badRows, 1, '1 条坏行被计数');
      // 单位换算验证：PI 原始 2000 × 0.001 = 2.0
      const v = historianReader('needle_coke').readReceiptContribution({ batchId: histBatchId, pageSize: 100 })
        .points.find(point => point.fieldCode === 'H33_PRES' && point.sampledAt === '2026-01-01T08:00:00');
      assert(v && Math.abs(v.value - 2.0) < 1e-9, `scale 换算应得 2.0，实际 ${v && v.value}`);
    });

    await t('S33-4 同文件二次导入被 SHA256 阻断', async () => {
      let threw = false;
      try { await histSvc.importFile({ filePath: path.join(testDir, 'h33_wide.csv'), layout: 'wide', operatorName: '测试' }); }
      catch (e) { threw = /已于.*导入/.test(e.message); }
      assert(threw, '同 SHA 文件应阻断并提示已导入时间');
    });

    await t('S33-5 部分重叠文件保留两回执，同值读数去重且来源不丢（V6.9 R33）', async () => {
      const csvPath = path.join(testDir, 'h33_overlap.csv');
      const lines = ['time,TI-3301.PV'];
      for (let i = 5; i < 15; i++) { // 前 5 行与 S33-3 重叠（注意分钟进位，i≥12 跨到 09 时）
        const totalMin = i * 5;
        const hh = String(8 + Math.floor(totalMin / 60)).padStart(2, '0');
        const mm = String(totalMin % 60).padStart(2, '0');
        lines.push(`2026-01-01 ${hh}:${mm}:00,${100 + i}`);
      }
      fs.writeFileSync(csvPath, lines.join('\n'), 'utf8');
      const before = {
        batches: hdb.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n,
        canonicalTempPoints: readH33Temp('2026-01-01T08:00:00', '2026-01-01T09:10:00').length,
      };
      const report = await histSvc.importFile({ filePath:csvPath, layout:'wide', operatorName:'测试' });
      overlapBatchId = report.batchId;
      assertEq(report.duplicateSamples,5,'重叠的五个同值读数必须记为复用');
      assertEq(hdb.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n,before.batches+1,'合法重叠文件必须保留独立回执');
      assertEq(readH33Temp('2026-01-01T08:00:00', '2026-01-01T09:10:00').length,before.canonicalTempPoints+5,'仅五个新时刻增加规范读数');
      const overlapPoint = historianReader('needle_coke').readReceiptContribution({
        batchId: histBatchId, start: '2026-01-01T08:25:00', end: '2026-01-01T08:25:00', pageSize: 20,
      }).points.find(point => point.fieldCode === 'H33_TEMP' && point.sampledAt === '2026-01-01T08:25:00');
      const sources = overlapPoint?.sources.map(source => source.receiptId).sort((a,b) => a-b) || [];
      assertEq(JSON.stringify(sources),JSON.stringify([histBatchId,report.batchId]),'同值读数必须保留两份真实来源');
    });

    await t('S33-6 补录映射后按回执原值层统一推导入库', () => {
      graphRepo.upsertField({ field_code: 'H33_FLOW', field_name: '历史流量', unit: 'm³/h', field_category: 'process', process_code: 'needle_coke' });
      histSvc.upsertMapping({ tag_name: 'FI-3399.PV', field_code: 'H33_FLOW' });
      const rawLayer = require(path.join(R, 'dist/services/historian-raw-layer'));
      const mappingRows = hdb.prepare(`SELECT tag_name,field_code,scale_factor,offset_value
        FROM historian_tag_mappings WHERE enabled=1`).all();
      const mapping = new Map(mappingRows.map(row => [rawLayer.normalizeRawTag(row.tag_name), {
        field_code: row.field_code, scale: Number(row.scale_factor), offset: Number(row.offset_value),
      }]));
      const derived = rawLayer.deriveReceiptFields(hdb, histBatchId, rawLayer.bindingFromLegacyMap(mapping));
      assertEq(derived.unmappedStored, 0, '补齐对应后统一推导不应再留下未映射原值');
      assertEq(hdb.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id=?').get(histBatchId).n, 0, '原暂存清零');
      const flowPoints = historianReader('needle_coke').readReceiptContribution({ batchId: histBatchId, pageSize: 100 })
        .points.filter(point => point.fieldCode === 'H33_FLOW');
      assertEq(flowPoints.length, 10, '10行原值应经统一推导形成10个规范时序点');
    });

    await t('S33-7 关键字段为空时稳态识别阻断提示', () => {
      hdb.prepare('UPDATE field_dictionary SET is_steady_key = 0').run();
      let threw = false;
      try { histSvc.detectSteadyWindows(histBatchId); } catch (e) { threw = /关键字段/.test(e.message); }
      assert(threw, '无关键字段应阻断并引导去字典勾选');
    });

    let steadyBatchId = null;
    await t('S33-8 构造数据稳态识别：平稳4h+斜坡2h+平稳4h → 恰好 2 个窗', () => {
      graphRepo.upsertField({ field_code: 'H33_KEY', field_name: '稳态关键参数', unit: '℃', field_category: 'process', process_code: 'needle_coke', is_steady_key: 1 });
      // 直接构造批次 + 样本（5min 间隔，10h：0-4h=100 平稳，4-6h 线性爬升到 300，6-10h=300 平稳）
      const bRow = hdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('synthetic.csv', 'sha_synthetic_33', 121)").run();
      steadyBatchId = bRow.lastInsertRowid;
      const readings=[];
      for (let i = 0; i <= 120; i++) { // 121 点，每 5min
        const totalMin = i * 5;
        const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
        const mm = String(totalMin % 60).padStart(2, '0');
        const tIso = `2026-02-01T${hh}:${mm}:00`;
        const hours = totalMin / 60;
        let v;
        if (hours <= 4) v = 100 + 0.1 * Math.sin(i);            // 平稳段 1（微噪声）
        else if (hours <= 6) v = 100 + (hours - 4) * 100;        // 斜坡 100→300（100/h）
        else v = 300 + 0.1 * Math.sin(i);                        // 平稳段 2
        readings.push({sampledAt:tIso,value:v});
      }
      require('../helpers/canonical-historian-fixture')(hdb,{batchId:steadyBatchId,processCode:'needle_coke',fieldCode:'H33_KEY',readings});
      const res = histSvc.detectSteadyWindows(steadyBatchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.1, stdTol: 0.3 });
      assertEq(res.windows.length, 2, `应识别出恰好 2 个合并稳态窗，实际 ${res.windows.length}`);
      const stats0 = JSON.parse(res.windows[0].stats_json);
      assertNotNull(stats0.H33_KEY, 'stats_json 应含关键字段统计');
      assert(Math.abs(stats0.H33_KEY.mean - 100) < 2 || Math.abs(stats0.H33_KEY.mean - 300) < 2, '窗均值应接近平稳段值');
    });

    await t('S33-9 重跑识别幂等（candidate 不累积翻倍）', () => {
      const res = histSvc.detectSteadyWindows(steadyBatchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.1, stdTol: 0.3 });
      assertEq(res.windows.length, 2, '重跑仍是 2 个窗');
      const n = hdb.prepare("SELECT COUNT(*) AS n FROM steady_state_windows WHERE batch_id = ? AND status='candidate'").get(steadyBatchId).n;
      assertEq(n, 2, 'DB 中 candidate 不应累积');
    });

    await t('S33-10 确认窗 mode=task：生成 draft 任务且 actual_value=窗均值', async () => {
      const wins = histSvc.listWindows(steadyBatchId, 'candidate');
      assert(wins.length >= 1, '有候选窗');
      const res = await histSvc.confirmWindows([wins[0].window_id], 'task', { operatorName: '测试' });
      assertEq(res.confirmed, 1);
      assert(Array.isArray(res.taskIds) && res.taskIds.length === 1, '生成 1 个任务');
      const newTask = taskRepo.getTaskById(res.taskIds[0]);
      assertNotNull(newTask, '任务存在');
      assertEq(newTask.task_status, 'draft', '应为 draft 状态');
      const mv = hdb.prepare('SELECT actual_value, fluctuation_value FROM task_process_metric_values WHERE task_id = ? AND field_code = ?').get(res.taskIds[0], 'H33_KEY');
      assertNotNull(mv, 'metric_values 应含 H33_KEY');
      const stats = JSON.parse(wins[0].stats_json);
      assert(Math.abs(mv.actual_value - stats.H33_KEY.mean) < 1e-9, 'actual_value 应等于窗均值');
      // 回链
      const wRow = hdb.prepare('SELECT status, task_id FROM steady_state_windows WHERE window_id = ?').get(wins[0].window_id);
      assertEq(wRow.status, 'confirmed');
      assertEq(wRow.task_id, res.taskIds[0], '窗应回链任务 ID');
    });

    await t('S33-11 queryTemporal 最近邻回填（±15min 容差）', () => {
      const res = histSvc.queryTemporal('needle_coke', ['H33_KEY', 'NO_DATA_FIELD'], '2026-02-01T08:00:00', 120);
      assertNotNull(res.H33_KEY, '有数据字段返回结构');
      assert(Math.abs(res.H33_KEY.t0 - 300) < 2, 'T₀(08:00) 应取平稳段2 值 ≈300');
      assert(Math.abs(res.H33_KEY.t_minus_2 - (100 + 0)) < 105, 'T-2(04:00) 在斜坡起点附近');
      assertEq(res.NO_DATA_FIELD.t0, null, '无数据字段三列均 null');
    });

    await t('S33-12 deleteBatch 清回执暂存且保留其他回执的规范来源', () => {
      histSvc.deleteBatch(histBatchId);
      const unmapped = hdb.prepare('SELECT COUNT(*) AS n FROM historian_unmapped_rows WHERE batch_id = ?').get(histBatchId).n;
      const receipt = hdb.prepare('SELECT COUNT(*) AS n FROM historian_import_batches WHERE batch_id = ?').get(histBatchId).n;
      const remained = historianReader('needle_coke').readReceiptContribution({
        batchId: overlapBatchId, start: '2026-01-01T08:25:00', end: '2026-01-01T08:25:00', pageSize: 20,
      }).points.find(point => point.fieldCode === 'H33_TEMP' && point.sampledAt === '2026-01-01T08:25:00');
      assertEq(unmapped + receipt, 0, '回执及其未映射暂存全部清除');
      assert(remained && remained.sources.some(source => source.receiptId === overlapBatchId)
        && !remained.sources.some(source => source.receiptId === histBatchId), '删除旧回执后共享规范事实由保留回执继续背书');
    });

    await t('S33-13 性能验收：10 万行长表 CSV 导入 < 30s', async () => {
      const csvPath = path.join(testDir, 'h33_perf.csv');
      const buf = ['time,tag,value'];
      // 100,000 行 = 2 个位号 × 50,000 时刻（1min 间隔，约 35 天）
      const base = new Date('2026-03-01T00:00:00').getTime();
      for (let i = 0; i < 50000; i++) {
        const d = new Date(base + i * 60000);
        const p2 = (n) => String(n).padStart(2, '0');
        const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:00`;
        buf.push(`${ts},TI-3301.PV,${100 + (i % 50)}`);
        buf.push(`${ts},PI-3302.PV,${2000 + (i % 30)}`);
      }
      fs.writeFileSync(csvPath, buf.join('\n'), 'utf8');
      const t0 = Date.now();
      const rep = await histSvc.importFile({ filePath: csvPath, layout: 'long', operatorName: '测试' });
      const elapsed = Date.now() - t0;
      assertEq(rep.insertedSamples, 100000, '10 万样本点全部入库');
      assert(elapsed < 30000, `导入耗时 ${elapsed}ms 应 < 30s`);
      histSvc.deleteBatch(rep.batchId); // 清理避免影响后续
    });
  }

  // ══ S35 H1 出境泄漏金丝雀扫描 ═══════════════════════════════════════════
  section('S35 H1 出境泄漏金丝雀（拦截/误报/性能）');
  {
    let canarySvc = null;
    try { canarySvc = require(path.join(R, 'dist/services/outbound-canary-service')); } catch(e) { /* skip if not compiled */ }
    if (!canarySvc) {
      for(let _i=0;_i<7;_i++) skip('outbound-canary-service 未编译');
    } else {
      // 使用纯函数 scanOutboundText 直接传入手工构造的 CanaryInventory（避免建表 FK 复杂度）
      const { numberSignature, scanOutboundText, extractTextNumberSignatures } = canarySvc;

      // 构造测试清单：C 类字段 TEST_C1 = 1234.5678，字段名"核心测试字段"，位号"P-101A"，原料名"FCC油浆"
      const sig1 = numberSignature(1234.5678);
      const testInv = {
        valueSignatures: new Map([[sig1, 'TEST_C1']]),
        fieldNames: new Map([['核心测试字段', 'TEST_C1']]),
        nodeCodes: new Set(['P-101A']),
        materialNames: new Set(['FCC油浆']),
      };

      await t('S35-1 C 类原始值出现在外发文本 → 金丝雀命中', () => {
        const text = '当前操作建议：将塔顶温度维持在 1234.5678 °C，以确保产品质量达标。';
        const result = scanOutboundText(text, testInv);
        assert(!result.clean, `扫描应发现泄漏（命中数=${result.hits.length}）`);
        assert(result.hits.some(h => h.kind === 'c_value'), '命中类型应为 c_value');
      });

      await t('S35-2 C 类字段真实名称出现在外发文本 → 命中', () => {
        const text = '根据核心测试字段的历史趋势，建议提高回流比。';
        const result = scanOutboundText(text, testInv);
        assert(!result.clean, '字段名精确子串应命中');
        assert(result.hits.some(h => h.kind === 'c_field_name'), '命中类型应为 c_field_name');
      });

      await t('S35-3 已脱敏文本（无原始值/字段名）→ 零误报', () => {
        const text = '建议将参数 ALIAS_X 的值调整到 980.3，预计可提升分离效率。';
        const result = scanOutboundText(text, testInv);
        assert(result.clean, `已脱敏文本应零命中（实际命中: ${result.hits.map(h=>h.field_code).join(',')}）`);
      });

      await t('S35-4 扫描性能：长文本 < 50ms（纯函数）', () => {
        const text = '这是一段较长的外发分析文本，包含多项建议和理由说明。'.repeat(500);
        const t0 = Date.now();
        scanOutboundText(text, testInv);
        const elapsed = Date.now() - t0;
        assert(elapsed < 50, `扫描耗时 ${elapsed}ms 应 < 50ms`);
      });

      await t('S35-5 数值签名：同一物理量不同书写变体归一为同一签名', () => {
        const variants = ['1234.5678', '1,234.5678', '1.2345678e3', '01234.5678'];
        const sigs = variants.map(v => numberSignature(v));
        assert(sigs.every(s => s === sigs[0]), `变体签名应一致: [${sigs.join(', ')}]`);
        assert(sigs[0] !== null, '签名不应为 null');
      });

      await t('S35-6 物理常数白名单：9.80665 / 3.14159 不在 C 类清单内→不命中', () => {
        // 清单中只有 1234.5678，不含物理常数——测试签名白名单效果
        const { CONSTANT_SIGNATURES: CS } = canarySvc;
        if (!CS) { skip('CONSTANT_SIGNATURES 未导出'); return; }
        const gravSig = numberSignature(9.80665, 3);
        const piSig   = numberSignature(3.14159265358979, 3);
        assert(CS.has(gravSig), `重力加速度签名 ${gravSig} 应在白名单`);
        assert(CS.has(piSig),   `π 签名 ${piSig} 应在白名单`);
      });

      await t('S35-7 getCanaryMode 返回合法值 block/warn（fail-closed）', () => {
        const mode = canarySvc.getCanaryMode();
        assert(mode === 'block' || mode === 'warn', `mode 应为 block/warn，实际: ${mode}`);
      });
    }
  }

  // ══ S54 #16 结构性身份标识脱敏（位号未脱敏修复 · 安全不变量）═══════════════
  section('S54 #16 结构性身份标识脱敏（位号/真实名/plant_code 不出境）');
  {
    let stripStructuralIdentifiers = null, canary54 = null;
    try { ({ stripStructuralIdentifiers } = require(path.join(R, 'dist/services/outbound/outbound-scrub'))); } catch (e) { /* skip */ }
    try { canary54 = require(path.join(R, 'dist/services/outbound-canary-service')); } catch (e) { /* skip */ }
    if (!stripStructuralIdentifiers) {
      for (let _i = 0; _i < 5; _i++) skip('stripStructuralIdentifiers 缺失');
    } else {
      const db = dbMod.getDatabase();
      const discard = Symbol('historian-outbound-fixture');
      const strip = pkg => {
        let projected;
        try {
          db.transaction(() => {
            const task = taskRepo.createTask({ task_name: 'S54 结构脱敏回归', task_type: 'target_achievement', task_source: 'manual',
              confidentiality_level: 'normal', target_summary: 'S54', creator_name: 'S54 fixture' });
            const area = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'AREA-焦化','延迟焦化区',1)`)
              .run(task.id).lastInsertRowid);
            const stage = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'STG-反应','反应工段',1)`)
              .run(task.id, area).lastInsertRowid);
            db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,'R-101','焦炭塔A','reactor',1)`)
              .run(task.id, stage);
            db.prepare(`INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name) VALUES (?,'RM-减压渣油','减压渣油')`).run(task.id);
            const insertNode = db.prepare(`INSERT INTO cp_graph_nodes (node_id,node_code,display_name) VALUES (?,?,?)`);
            insertNode.run('node-r101', 'S54-R101', '焦炭塔A');
            insertNode.run('node-src-1', 'S54-SRC', '减压渣油');
            insertNode.run('node-sink-1', 'S54-SINK', '产品罐B');
            projected = stripStructuralIdentifiers(task.id, pkg);
            throw discard;
          })();
        } catch (error) {
          if (error !== discard) throw error;
        }
        return projected;
      };
      // 含真实位号/名/plant_code/批次/供应商 的六层包（layer3/4 共用 node-r101 验证跨层一致）
      const makePkg = () => ({
        task_summary: { task_code: 'T-001', plant_code: 'PLANT-上海石化', target_summary: 'x' },
        layer1_static: [{ area_code: 'AREA-焦化', area_name: '延迟焦化区', constraint_summary: null }],
        layer2_raw_material: [{ material_type_code: 'RM-减压渣油', material_type_name: '减压渣油', material_batch_code: 'B20260101', supplier_code: 'SUP-中石化', node_id: 'node-src-1', metrics: [{ field_code: 'F_density', field_name: '密度', value: 0.99 }] }],
        layer3_process_dynamic: [{ area_code: 'AREA-焦化', area_name: '延迟焦化区', stages: [{ stage_code: 'STG-反应', stage_name: '反应工段', units: [{ unit_code: 'R-101', unit_name: '焦炭塔A', unit_type: 'reactor', equipment_class_desc: '焦炭塔（容积=800m³）', node_id: 'node-r101', metrics: [{ field_code: 'F_temp', field_name: '温度', actual_value: 495 }] }] }] }],
        layer4_intermediate: [{ result_code: 'F_conv', result_name: '转化率', node_id: 'node-r101', node_name: '焦炭塔A', current_value: 0.8 }],
        layer5_product_quality: [{ field_code: 'F_sulfur', field_name: '硫含量', node_id: 'node-sink-1', node_name: '产品罐B', current_value: 0.5 }],
      });

      await t('S54-1 真实位号/名/plant_code/批次/供应商 脱敏后不再出现', () => {
        const out = strip(makePkg());
        const json = JSON.stringify(out);
        ['PLANT-上海石化', 'AREA-焦化', '延迟焦化区', 'RM-减压渣油', '减压渣油', 'B20260101', 'SUP-中石化',
          'STG-反应', '反应工段', 'R-101', '焦炭塔A', 'node-r101', 'node-src-1', '产品罐B', 'node-sink-1']
          .forEach(s => assert(!json.includes(s), `不应残留真实标识: ${s}`));
        assert(out.task_summary.plant_code === null, 'plant_code 应置 null');
        assert(out.layer2_raw_material[0].material_batch_code === null && out.layer2_raw_material[0].supplier_code === null, '批次/供应商应置 null');
      });

      await t('S54-2 跨层一致性：同一 node_id 在 layer3/4 映射同一任务代号', () => {
        const out = strip(makePkg());
        const u3 = out.layer3_process_dynamic[0].stages[0].units[0];
        const l4 = out.layer4_intermediate[0];
        assert(/^UNIT_[A-F0-9]{20}$/.test(u3.unit_code), `unit_code 必须使用任务代号，实际 ${u3.unit_code}`);
        assert(u3.node_id === l4.node_id, `同一 node-r101 跨层别名应一致: ${u3.node_id} vs ${l4.node_id}`);
        assert(u3.unit_name === l4.node_name, `unit_name 与 node_name 应一致: ${u3.unit_name} vs ${l4.node_name}`);
      });

      await t('S54-3 字段码映射可回查，通用工艺类别保留', () => {
        const out = strip(makePkg());
        const u = out.layer3_process_dynamic[0].stages[0].units[0];
        assert(/^F_[A-F0-9]{20}$/.test(u.metrics[0].field_code), 'layer3 字段应使用 HMAC 代号');
        assert(u.unit_type === 'reactor', 'unit_type 应保留');
        assert(String(u.equipment_class_desc).includes('焦炭塔'), 'equipment_class_desc 应保留');
        assert(/^F_[A-F0-9]{20}$/.test(out.layer5_product_quality[0].field_code), 'layer5 字段应使用 HMAC 代号');
      });

      await t('S54-4 抽象别名前缀正确 + 同一区域跨层别名一致', () => {
        const out = strip(makePkg());
        assert(/^AREA_[A-F0-9]{20}$/.test(out.layer1_static[0].area_code), 'layer1 区域应使用任务代号');
        assert(out.layer1_static[0].area_code === out.layer3_process_dynamic[0].area_code, '同一区域跨层别名应一致');
        assert(/^STAGE_[A-F0-9]{20}$/.test(out.layer3_process_dynamic[0].stages[0].stage_code), '工段应使用任务代号');
        assert(/^MAT_[A-F0-9]{20}$/.test(out.layer2_raw_material[0].material_type_code), '物料应使用任务代号');
      });

      await t('S54-5 脱敏后包对金丝雀 scanOutboundText 应 clean', () => {
        if (!canary54) { skip('outbound-canary-service 未编译'); return; }
        const out = strip(makePkg());
        const inv = { valueSignatures: new Map(), fieldNames: new Map(), nodeCodes: new Set(['R-101']), materialNames: new Set(['减压渣油', '焦炭塔A']) };
        const res = canary54.scanOutboundText(JSON.stringify(out), inv);
        assert(res.clean, `脱敏后包应零命中，实际命中: ${res.hits.map(h => h.field_code).join(',')}`);
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
}

module.exports = { run };
