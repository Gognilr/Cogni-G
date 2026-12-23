#!/usr/bin/env node
'use strict';

/**
 * Batch 4D 专项测试：
 *  1) 工艺知识库三合一路由与保密审计重排
 *  2) 系统设置「AI 模型与路由」合一与运维折叠
 *  3) 字典 Excel/CSV 解析智能别名映射、P0-B 安全边界与校验告警
 *  4) 按台账 Kahn 拓扑分层 / 标准工艺流回退与严格无重叠坐标算法
 *  5) graph:autoGenerateFromLedger 的 graph.edit 能力令牌鉴权与零内联事件检查
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

const ROOT = path.resolve(__dirname, '..', '..');

function assertNoNodeOverlap(nodes, nodeW, nodeH) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      const separated = dx >= nodeW || dy >= nodeH;
      assert.strictEqual(
        separated,
        true,
        `节点重叠：${a.equipment_tag}(${a.x},${a.y}) 与 ${b.equipment_tag}(${b.x},${b.y})`,
      );
    }
  }
}

async function run() {
  // ── 1. 三合一工艺知识库 + 保密审计瘦身结构检查 ─────────────────────────
  const knowledgeHubSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'knowledge-hub.js'), 'utf8');
  assert(knowledgeHubSrc.includes('expert') || knowledgeHubSrc.includes('专家经验'), 'knowledge-hub 应包含专家经验 Tab');
  assert(knowledgeHubSrc.includes('case') || knowledgeHubSrc.includes('案例复盘'), 'knowledge-hub 应包含案例复盘与 SOP Tab');
  assert(knowledgeHubSrc.includes('local') || knowledgeHubSrc.includes('本地知识库'), 'knowledge-hub 应包含本地知识库 Tab');

  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app.js'), 'utf8');
  assert(appSrc.includes('page-case-review'), 'app.js 应保留 page-case-review 深链兼容路由');

  const auditSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'page-audit-center.js'), 'utf8');
  assert(auditSrc.includes('合规与追溯') && auditSrc.includes('外发防护') && auditSrc.includes('策略与提示词'),
    'page-audit-center.js 应具备 3 组重排结构');

  // ── 2. 系统设置「AI 模型与路由」合一检查 ────────────────────────────────
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'page-settings.js'), 'utf8');
  assert(settingsSrc.includes('AI 模型与路由'), 'page-settings.js 应包含合一后的「AI 模型与路由」视图');
  assert(settingsSrc.includes('高级与运维'), 'page-settings.js 应包含可折叠的「高级与运维」分组');
  assert(settingsSrc.includes('model_config') && settingsSrc.includes('ai_routing'),
    'page-settings.js 应保留 model_config 与 ai_routing 历史 tab key 兼容');

  // ── 3. 字典 Excel / CSV 解析与智能别名映射 ──────────────────────────────
  const dictImport = require(path.join(ROOT, 'dist', 'services', 'dict-excel-import-service.js'));
  const { parseDictLedgerRows, parseDictLedgerFile, matchDictHeaderAlias, normalizeNodeType } = dictImport;

  assert.strictEqual(matchDictHeaderAlias('位号Tag*'), 'field_code');
  assert.strictEqual(matchDictHeaderAlias('中文描述*'), 'field_name');
  assert.strictEqual(matchDictHeaderAlias('工程单位'), 'unit');
  assert.strictEqual(matchDictHeaderAlias('安全下限'), 'safe_range_min');
  assert.strictEqual(matchDictHeaderAlias('量程上限'), 'safe_range_max');
  assert.strictEqual(matchDictHeaderAlias('重复性限r'), 'repeatability_r');
  assert.strictEqual(matchDictHeaderAlias('检测标准'), 'test_method');
  assert.strictEqual(matchDictHeaderAlias('所属设备'), 'equipment_tag');
  assert.strictEqual(matchDictHeaderAlias('设备类型'), 'node_type');
  assert.strictEqual(matchDictHeaderAlias('上游设备'), 'upstream_tag');

  assert.strictEqual(normalizeNodeType('进料口'), 'source');
  assert.strictEqual(normalizeNodeType('焦炭塔'), 'reactor');
  assert.strictEqual(normalizeNodeType('分馏塔'), 'heat-exchanger');
  assert.strictEqual(normalizeNodeType('产品储罐'), 'tank');

  const preview = parseDictLedgerRows([
    ['工艺测点台账导出表（自动跳过标题行）'],
    ['位号Tag*', '中文描述', '单位', '安全下限', '安全上限', '重复性r', '检测方法', '所属设备', '设备类型', '上游设备'],
    ['FIC-101', '原料进料流量', 't/h', '10', '80', '0.5', 'DCS-01', 'F-101', '进料口', ''],
    ['TIC-201', '反应器出口温度', '℃', '450', '510', '0.8', 'GB/T 1001', 'R-201', '反应器', 'F-101'],
    ['BAD-001', '上下限倒置测试', 'MPa', '10', '2', '-0.1', '', 'R-201', '反应器', 'F-101'],
    ['TIC-201', '反应器出口温度(更新)', '℃', '460', '515', '0.6', 'GB/T 1001', 'R-201', '反应器', 'F-101'],
  ], { fileName: 'mock-ledger.csv' });

  assert.strictEqual(preview.header_row_index, 1, '应自动跳过首行标题定位到第 2 行表头');
  assert.strictEqual(preview.total_rows, 3, '重复 field_code 去重覆盖后应剩 3 行');
  assert.strictEqual(preview.valid_count, 2, '应有 2 行有效记录');
  assert.strictEqual(preview.invalid_count, 1, '上下限倒置行应标记为 invalid');
  const ticRow = preview.items.find(it => it.field_code === 'TIC-201');
  assert.strictEqual(ticRow.safe_range_min, 460);
  assert.strictEqual(ticRow.node_type, 'reactor');
  assert.strictEqual(ticRow.upstream_tag, 'F-101');
  assert(preview.warnings.some(w => w.includes('重复出现')), '重复编码应输出告警');
  assert(preview.warnings.some(w => w.includes('大于安全上限')), '上下限倒置应输出告警');

  // 真实 .xlsx 与 .csv 文件解析（经由 safeXlsxIngestionService）+ .xls 拒绝
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p4d-dict-'));
  try {
    const xlsxPath = path.join(tmpDir, 'ledger.xlsx');
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['field_code', 'field_name', 'unit', 'safe_range_min', 'safe_range_max', 'equipment_tag', 'node_type', 'upstream_tag'],
      ['F_IN', '原料流量', 't/h', 5, 50, 'FEED-1', 'source', ''],
      ['T_RX', '反应温度', '℃', 400, 520, 'RX-1', 'reactor', 'FEED-1'],
      ['P_OUT', '产品收率', '%', 60, 95, 'PROD-1', 'sink', 'RX-1'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Dict');
    XLSX.writeFile(wb, xlsxPath);

    const xlsxPreview = await parseDictLedgerFile(xlsxPath);
    assert.strictEqual(xlsxPreview.valid_count, 3, '.xlsx 真实文件解析应产出 3 条有效记录');
    assert.strictEqual(xlsxPreview.sheet_name, 'Dict');

    const csvPath = path.join(tmpDir, 'ledger.csv');
    fs.writeFileSync(csvPath, '\uFEFF字段编码,字段名称,单位,安全下限,安全上限\r\nC1,焦炭收率,%,30,70\r\n', 'utf8');
    const csvPreview = await parseDictLedgerFile(csvPath);
    assert.strictEqual(csvPreview.valid_count, 1, '.csv UTF-8 BOM 解析应产出 1 条有效记录');
    assert.strictEqual(csvPreview.items[0].field_code, 'C1');

    const xlsPath = path.join(tmpDir, 'legacy.xls');
    fs.copyFileSync(xlsxPath, xlsPath);
    let xlsRejected = false;
    try {
      await parseDictLedgerFile(xlsPath);
    } catch (e) {
      xlsRejected = /P0-B|\.xls/.test(String(e.message || ''));
    }
    assert.strictEqual(xlsRejected, true, '旧版 .xls 必须按 P0-B 安全基线拒绝');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // ── 4. 拓扑自动分层与严格无重叠算法验证 ────────────────────────────────
  const autoLayout = require(path.join(ROOT, 'dist', 'services', 'graph-auto-layout-service.js'));
  const { computeAutoLayoutPlan, AUTO_LAYOUT_GEOMETRY } = autoLayout;

  // 4a. 显式 upstream_tag 菱形 DAG 拓扑排序
  const dagPlan = computeAutoLayoutPlan([
    { field_code: 'M1', field_name: '进料量', equipment_tag: 'F-101', node_type: 'source', upstream_tag: '' },
    { field_code: 'M2', field_name: '反应温', equipment_tag: 'R-101', node_type: 'reactor', upstream_tag: 'F-101' },
    { field_code: 'M3', field_name: '换热温A', equipment_tag: 'E-101', node_type: 'heat-exchanger', upstream_tag: 'R-101' },
    { field_code: 'M4', field_name: '换热温B', equipment_tag: 'E-102', node_type: 'heat-exchanger', upstream_tag: 'R-101' },
    { field_code: 'M5', field_name: '成品罐位', equipment_tag: 'T-201', node_type: 'tank', upstream_tag: 'E-101, E-102' },
  ]);
  assert.strictEqual(dagPlan.used_topology_sort, true, '有 upstream_tag 时必须走 Kahn 拓扑分层');
  assert.strictEqual(dagPlan.nodes.length, 5);
  assert.strictEqual(dagPlan.edges.length, 5);
  const layerMap = new Map(dagPlan.nodes.map(n => [n.equipment_tag, n.layer]));
  assert(layerMap.get('F-101') < layerMap.get('R-101'));
  assert(layerMap.get('R-101') < layerMap.get('E-101'));
  assert(layerMap.get('R-101') < layerMap.get('E-102'));
  assert(layerMap.get('E-101') < layerMap.get('T-201'));
  assert(layerMap.get('E-102') < layerMap.get('T-201'));
  assertNoNodeOverlap(dagPlan.nodes, AUTO_LAYOUT_GEOMETRY.NODE_WIDTH, AUTO_LAYOUT_GEOMETRY.NODE_HEIGHT);

  // 4b. 环路安全回退（不死循环、无重叠、给告警）
  const cyclicPlan = computeAutoLayoutPlan([
    { field_code: 'C1', field_name: 'A温', equipment_tag: 'A', node_type: 'reactor', upstream_tag: 'B' },
    { field_code: 'C2', field_name: 'B温', equipment_tag: 'B', node_type: 'heat-exchanger', upstream_tag: 'A' },
  ]);
  assert.strictEqual(cyclicPlan.nodes.length, 2);
  assert(cyclicPlan.warnings.some(w => w.includes('环路')), '环路输入应产生明确告警');
  assertNoNodeOverlap(cyclicPlan.nodes, AUTO_LAYOUT_GEOMETRY.NODE_WIDTH, AUTO_LAYOUT_GEOMETRY.NODE_HEIGHT);

  // 4c. 无 upstream_tag 时按化工标准工艺流自动分层并推导连线
  const stdPlan = computeAutoLayoutPlan([
    { field_code: 'S1', field_name: '产品纯度', equipment_tag: 'SINK-1', node_type: 'sink' },
    { field_code: 'S2', field_name: '进料流量', equipment_tag: 'SRC-1', node_type: 'source' },
    { field_code: 'S3', field_name: '反应温度', equipment_tag: 'RX-1', node_type: 'reactor' },
    { field_code: 'S4', field_name: '换热出口', equipment_tag: 'HX-1', node_type: 'heat-exchanger' },
  ]);
  assert.strictEqual(stdPlan.used_topology_sort, false);
  const stdLayers = new Map(stdPlan.nodes.map(n => [n.equipment_tag, n.layer]));
  assert(stdLayers.get('SRC-1') < stdLayers.get('RX-1'));
  assert(stdLayers.get('RX-1') < stdLayers.get('HX-1'));
  assert(stdLayers.get('HX-1') < stdLayers.get('SINK-1'));
  assert(stdPlan.edges.length >= 3, '无显式上游时应在相邻工艺层自动生成主工艺流连线');
  assertNoNodeOverlap(stdPlan.nodes, AUTO_LAYOUT_GEOMETRY.NODE_WIDTH, AUTO_LAYOUT_GEOMETRY.NODE_HEIGHT);

  // ── 5. graph.edit 能力令牌拦截 & 零内联事件守卫 ─────────────────────────
  const graphIpcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc', 'graph.ts'), 'utf8');
  const autoGenIdx = graphIpcSrc.indexOf("ipcMain.handle('graph:autoGenerateFromLedger'");
  assert(autoGenIdx > 0, 'graph.ts 必须注册 graph:autoGenerateFromLedger');
  const autoGenSnippet = graphIpcSrc.slice(autoGenIdx, autoGenIdx + 500);
  assert(autoGenSnippet.includes('requireGraphEdit(capabilityToken)'),
    'graph:autoGenerateFromLedger 必须挂 graph.edit 能力令牌鉴权');
  assert(autoGenSnippet.includes('parseIpcInput('),
    'graph:autoGenerateFromLedger 必须通过 parseIpcInput 校验入参');

  const { capabilityManager } = require(path.join(ROOT, 'dist', 'main', 'ipc-capabilities.js'));
  assert.throws(
    () => capabilityManager.verify('', 'graph.edit', { reusable: true }),
    /token|令牌|capability/i,
    '空令牌必须被 graph.edit 能力拦截',
  );
  assert.throws(
    () => capabilityManager.verify('forged-invalid-token', 'graph.edit', { reusable: true }),
    /token|令牌|无效|expired|invalid|capability/i,
    '伪造令牌必须被 graph.edit 能力拦截',
  );
  capabilityManager.bindActorUserIdResolver(() => 1);
  const issued = capabilityManager.issue('graph.edit', 1);
  const validToken = typeof issued === 'string' ? issued : issued.token;
  assert(validToken, 'capabilityManager.issue 应签发有效 graph.edit 令牌');
  capabilityManager.verify(validToken, 'graph.edit', { reusable: true });
  const otherUserToken = capabilityManager.issue('graph.edit', 99999);
  assert.throws(
    () => capabilityManager.verify(otherUserToken, 'graph.edit', { reusable: true }),
    /不属于当前登录用户|CAPABILITY_ACTOR_MISMATCH/i,
    '跨用户签发的 graph.edit 令牌必须被拦截',
  );

  const dictWbSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'process-graph', 'dict-workbench.js'), 'utf8');
  assert(!/\son(?:click|change|input|submit|keydown|keyup)\s*=/i.test(dictWbSrc),
    'dict-workbench.js 禁止任何内联事件处理器');

  console.log('✓ p3-phase2-ux-and-autolayout 专项测试全部通过');
}

run().catch(err => {
  console.error('✗ p3-phase2-ux-and-autolayout 失败:', err);
  process.exit(1);
});
