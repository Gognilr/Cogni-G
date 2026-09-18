'use strict';

/* V6.2 C3：过程作用域、问题锚定、预算选择与单 canonical graph block。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const ROOT = path.resolve(__dirname, '..');

function throwsCode(fn, code) {
  let error = null;
  try { fn(); } catch (caught) { error = caught; }
  assert(error, `expected ${code} to throw`);
  assert(String(error.code || error.message).includes(code), `expected ${code}, got ${error.code || error.message}`);
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-c3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'c3.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(ROOT, 'dist/main/db-migrations'));
    const { graphRepository } = require(path.join(ROOT, 'dist/repositories/graph-repository'));
    const { contextRetrievalService } = require(path.join(ROOT, 'dist/services/context-retrieval-service'));
    const { graphRagService } = require(path.join(ROOT, 'dist/services/graph-rag-service'));
    const { buildStructuredPrompt } = require(path.join(ROOT, 'dist/services/llm-gateway'));
    const { createObfuscationContext } = require(path.join(ROOT, 'dist/services/obfuscation-engine'));
    const { buildLocalContextPack } = require(path.join(ROOT, 'dist/services/local-context-builder'));

    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION);
    const processCode = 'C3-PC';
    const foreignProcessCode = 'C3-FOREIGN-PC';
    db.prepare('INSERT OR IGNORE INTO process_defs(process_code, process_name) VALUES (?, ?)').run(processCode, 'C3 工艺');
    db.prepare('INSERT OR IGNORE INTO process_defs(process_code, process_name) VALUES (?, ?)').run(foreignProcessCode, 'C3 外工艺');
    graphRepository.upsertField({ field_code: 'C3_TARGET_FIELD', field_name: 'C3 目标测点', unit: 'kg/h', process_code: processCode });
    const source = graphRepository.addNode({ nodeType: 'source', displayName: 'C3 Source', nodeCode: 'C3-SRC', processCode, linkedFieldCode: 'C3_TARGET_FIELD' });
    const unit = graphRepository.addNode({ nodeType: 'unit', displayName: 'C3 Unit', nodeCode: 'C3-UNIT', processCode });
    const sink = graphRepository.addNode({ nodeType: 'sink', displayName: 'C3 Sink', nodeCode: 'C3-SINK', processCode });
    graphRepository.addEdge({ fromNode: source.node_id, toNode: unit.node_id, edgeType: 'material', medium: 'C3 medium' });
    graphRepository.addEdge({ fromNode: unit.node_id, toNode: sink.node_id, edgeType: 'energy' });
    const foreign = graphRepository.addNode({ nodeType: 'unit', displayName: 'C3 Foreign', nodeCode: 'C3-FOREIGN', processCode: foreignProcessCode });
    graphRepository.bindMetric({ node_id: source.node_id, field_code: 'C3_TARGET_FIELD' });

    const scoped = contextRetrievalService.retrieve({ processCode });
    assert.strictEqual(scoped.scope_mode, 'PROCESS');
    assert.strictEqual(scoped.nodes.length, 3);
    assert(!scoped.nodes.some(node => node.node_id === foreign.node_id));
    assert(scoped.edges.every(edge => scoped.nodes.some(node => node.node_id === edge.from_node)
      && scoped.nodes.some(node => node.node_id === edge.to_node)));
    throwsCode(() => contextRetrievalService.retrieve({}), 'C3_PROCESS_SCOPE_REQUIRED');
    const preview = contextRetrievalService.retrieve({ allowConfigurationPreview: true });
    assert(preview.nodes.some(node => node.node_id === foreign.node_id), '全局图只允许在显式组态预览中使用');

    const anchored = contextRetrievalService.retrieve({
      processCode, anchorNodeId: unit.node_id, upDepth: 1, downDepth: 1,
      budget: { max_nodes: 2, max_edges: 1, max_bytes: 100_000, max_tokens: 25_000 },
    });
    assert(anchored.nodes.some(node => node.node_id === unit.node_id));
    assert(anchored.included.some(item => item.kind === 'node' && item.id === unit.node_id && item.reason === 'ANCHOR_NODE'));
    assert(anchored.excluded.some(item => item.reason === 'BUDGET_MAX_NODES'));
    assert.strictEqual(anchored.budget.used_tokens, Math.ceil(anchored.budget.used_bytes / 4));
    const edgeBudgeted = contextRetrievalService.retrieve({
      processCode, anchorNodeId: unit.node_id, upDepth: 1, downDepth: 1,
      budget: { max_nodes: 3, max_edges: 1, max_bytes: 100_000, max_tokens: 25_000 },
    });
    assert(edgeBudgeted.excluded.some(item => item.reason === 'BUDGET_MAX_EDGES'));
    const target = contextRetrievalService.retrieve({ processCode, targetFieldCodes: ['C3_TARGET_FIELD'] });
    assert(target.included.some(item => item.kind === 'node' && item.id === source.node_id && item.reason === 'TARGET_FIELD_MATCH'));
    throwsCode(() => contextRetrievalService.retrieve({ processCode, anchorNodeId: foreign.node_id }), 'C3_ANCHOR_NOT_IN_SCOPE');

    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,target_summary,process_code,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('C3-TASK', 'C3 task', 'current_optimization', 'C3', 'C3', processCode,
      '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z').lastInsertRowid);
    const localPack = buildLocalContextPack(taskId, null, [], []);
    assert(localPack.device_states.every(item => item.node_id !== foreign.node_id), 'local context 不得混入外工艺节点');

    const graphPrompt = buildStructuredPrompt({
      taskId,
      taskObjective: 'C3 retrieval',
      subgraph: { nodes: anchored.nodes, edges: anchored.edges, anchorNodeId: unit.node_id },
      temporalMetrics: [],
      obfuscationCtx: createObfuscationContext(taskId),
    });
    assert.strictEqual((graphPrompt.systemPrompt.match(/\[Section 2: Spatial Topology Network\]/g) || []).length, 1);
    assert.strictEqual((graphPrompt.systemPrompt.match(/canonical graph block/gi) || []).length, 0);
    assert(graphPrompt.graphMode);

    const promptSource = fs.readFileSync(path.join(ROOT, 'src/services/prompt-rendering-service.ts'), 'utf8');
    const externalSource = fs.readFileSync(path.join(ROOT, 'src/services/external-model-call-service.ts'), 'utf8');
    const localSource = fs.readFileSync(path.join(ROOT, 'src/services/local-context-builder.ts'), 'utf8');
    assert(!promptSource.includes('graphRagService.buildProcessGraphContext'), 'prompt renderer 不得再次调用 GraphRAG 序列化');
    assert(!localSource.includes('graphRepository.listAllNodes()'), 'local context 不得无作用域读取全图');
    // 2026-09-19：外发内容的组装从 external-model-call-service 抽到了共用的
    // outbound-request-builder（直连与离线导出共用一份实现）。这道门要守的是
    // 「图谱块只组装一次」这个**能力**，不是「它长在哪个文件里」，
    // 所以改成全仓库范围计数——搬家不误伤，重复组装照样红。
    const outboundDir = path.join(ROOT, 'src/services/outbound');
    const outboundSources = fs.readdirSync(outboundDir)
      .filter(f => f.endsWith('.ts'))
      .map(f => fs.readFileSync(path.join(outboundDir, f), 'utf8'));
    const assembleCount = [externalSource, ...outboundSources]
      .reduce((n, src) => n + ((src.match(/buildStructuredPrompt\(\{/g) || []).length), 0);
    assert.strictEqual(assembleCount, 1, '外发请求只应组装一次 gateway 图谱块（全仓库计数）');
    const retrieveCount = [externalSource, ...outboundSources]
      .filter(src => src.includes('contextRetrievalService.retrieve')).length;
    assert(retrieveCount >= 1, '外发路径必须经 C3 作用域检索器');

    const scopedHash = contextRetrievalService.retrieve({ processCode }).canonical_hash;
    const scopedHashAgain = contextRetrievalService.retrieve({ processCode }).canonical_hash;
    assert.strictEqual(scopedHash, scopedHashAgain, '相同当前图与作用域应产生稳定检索哈希');
    console.log('V6.2 C3 retrieval passed: process scope, anchor/target selection, exclusion reasons, budget recalc, local isolation, one gateway graph block');
  } finally {
    try { database?.closeDatabase(); } catch (_) { /* cleanup best effort */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
