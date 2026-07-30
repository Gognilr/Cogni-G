'use strict';

/* V6.1 X2 · DXF 单 payload/temp 映射/节点边审计同事务专项测试。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-x2-dxf-'));
let database;

function payload(suffix, shaChar = 'a') {
  return {
    process_code: 'X2-PC',
    file_handle: (`x2-handle-${suffix}-00000000000000000000`).slice(0, 60),
    confirmation_nonce: (`x2-nonce-${suffix}-00000000000000000000`).slice(0, 60),
    confirmation_version: 1,
    expected_file_sha256: shaChar.repeat(64),
    nodes: [
      {
        temp_id: `temp-${suffix}-a`,
        display_name: `反应器-${suffix}`,
        node_type: 'reactor',
        x: 10,
        y: 20,
        z: 0,
      },
      {
        temp_id: `temp-${suffix}-b`,
        display_name: `泵-${suffix}`,
        node_type: 'pump',
        x: 30,
        y: 40,
        z: 0,
      },
    ],
    edges: [
      {
        from_temp_id: `temp-${suffix}-a`,
        to_temp_id: `temp-${suffix}-b`,
        edge_type: 'material',
      },
    ],
  };
}

function counts(db) {
  return {
    nodes: db.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n,
    edges: db.prepare('SELECT COUNT(*) AS n FROM cp_graph_edges').get().n,
    audits: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='DXF_IMPORT_COMMITTED'").get().n,
  };
}

function expectCode(expected, fn) {
  assert.throws(fn, error => {
    assert.strictEqual(error && error.name, 'DxfImportCommitError');
    assert.strictEqual(error.errorCode, expected);
    return true;
  });
}

async function main() {
  app.setPath('userData', testDir);
  await app.whenReady();

  database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(testDir, 'x2-dxf.db'));
  const db = database.getDatabase();
  db.prepare("INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES ('X2-PC', 'X2 工艺')").run();
  const {
    DxfImportCommitService,
    dxfImportCommitService,
  } = require(path.join(root, 'dist', 'services', 'dxf-import-commit-service'));
  const { graphRepository } = require(path.join(root, 'dist', 'repositories', 'graph-repository'));

  const actor = {
    userId: 71,
    username: 'x2-admin',
    name: 'X2 管理员',
    role: 'admin',
    displayName: 'X2 管理员',
  };

  // TC61-DXF-005/006：一个 payload 提交节点和 temp 引用边，由服务端返回精确映射。
  const first = dxfImportCommitService.commit(payload('success'), actor);
  assert.strictEqual(first.inserted_nodes, 2);
  assert.strictEqual(first.inserted_edges, 1);
  assert.strictEqual(Object.keys(first.temp_id_to_node_id).length, 2);
  assert.strictEqual(first.expected_file_sha256, 'a'.repeat(64));
  assert(Number.isInteger(first.audit_id) && first.audit_id > 0);

  const storedEdge = db.prepare('SELECT * FROM cp_graph_edges WHERE edge_id=?').get(first.edge_ids[0]);
  assert.strictEqual(storedEdge.from_node, first.temp_id_to_node_id['temp-success-a']);
  assert.strictEqual(storedEdge.to_node, first.temp_id_to_node_id['temp-success-b']);
  console.log('✓ TC61-DXF-005/006 单 payload 与严格 temp ID 映射');

  // TC61-DXF-007：审计使用真实会话操作者，并记录 user_id/SHA/数量/结果 ID。
  const audit = db.prepare('SELECT * FROM audit_logs WHERE id=?').get(first.audit_id);
  const detail = JSON.parse(audit.detail_json);
  assert.strictEqual(audit.operator_name, actor.name);
  assert.strictEqual(detail.operator_user_id, actor.userId);
  assert.strictEqual(detail.operator_username, actor.username);
  assert.strictEqual(detail.expected_file_sha256, 'a'.repeat(64));
  assert.strictEqual(detail.node_count, 2);
  assert.strictEqual(detail.edge_count, 1);
  assert.deepStrictEqual(detail.node_ids, first.node_ids);
  assert.deepStrictEqual(detail.edge_ids, first.edge_ids);
  assert.deepStrictEqual(detail.temp_id_to_node_id, { ...first.temp_id_to_node_id });
  console.log('✓ TC61-DXF-007 真实操作者、文件 SHA、数量与结果 ID 审计');

  // X2 必需输入边界：重复/缺失 temp ID、非有限坐标、非法 SHA 均在写库前失败。
  const beforeInvalid = counts(db);
  const duplicate = payload('duplicate');
  duplicate.nodes[1].temp_id = duplicate.nodes[0].temp_id;
  expectCode('DXF_TEMP_ID_INVALID', () => dxfImportCommitService.commit(duplicate, actor));
  const missing = payload('missing');
  missing.edges[0].to_temp_id = 'not-in-nodes';
  expectCode('DXF_TEMP_ID_INVALID', () => dxfImportCommitService.commit(missing, actor));
  const nonFinite = payload('nan');
  nonFinite.nodes[0].x = Number.NaN;
  expectCode('DXF_INPUT_INVALID', () => dxfImportCommitService.commit(nonFinite, actor));
  const badSha = payload('sha');
  badSha.expected_file_sha256 = 'renderer-path-is-not-a-hash';
  expectCode('DXF_INPUT_INVALID', () => dxfImportCommitService.commit(badSha, actor));
  assert.deepStrictEqual(counts(db), beforeInvalid);
  console.log('✓ TC61-DXF-008 X2 必需输入边界在事务前拒绝');

  // TC61-DXF-009 / NEG-012：边写故障时节点和审计都回滚；移除故障后同 payload
  // 可安全重试且只落一份节点/边。
  db.exec(`CREATE TRIGGER x2_fail_edge BEFORE INSERT ON cp_graph_edges
    BEGIN SELECT RAISE(ABORT, 'X2_EDGE_FAILURE'); END`);
  const beforeEdgeFailure = counts(db);
  const retryPayload = payload('retry', 'b');
  assert.throws(() => dxfImportCommitService.commit(retryPayload, actor), /X2_EDGE_FAILURE/);
  assert.deepStrictEqual(counts(db), beforeEdgeFailure, '边失败不得残留节点、边或审计');
  db.exec('DROP TRIGGER x2_fail_edge');
  const retried = dxfImportCommitService.commit(retryPayload, actor);
  const afterRetry = counts(db);
  assert.strictEqual(afterRetry.nodes, beforeEdgeFailure.nodes + 2);
  assert.strictEqual(afterRetry.edges, beforeEdgeFailure.edges + 1);
  assert.strictEqual(afterRetry.audits, beforeEdgeFailure.audits + 1);
  assert.strictEqual(retried.inserted_nodes, 2);
  assert.strictEqual(retried.inserted_edges, 1);
  console.log('✓ TC61-DXF-009/NEG-012 边失败全回滚并可无残留重试');

  // 原子审计反例：审计写失败时已经执行的节点/边也必须回滚。
  const failingAuditService = new DxfImportCommitService(graphRepository, {
    writeAuditLog() {
      throw new Error('X2_AUDIT_FAILURE');
    },
  });
  const beforeAuditFailure = counts(db);
  assert.throws(
    () => failingAuditService.commit(payload('audit-failure', 'c'), actor),
    /X2_AUDIT_FAILURE/,
  );
  assert.deepStrictEqual(counts(db), beforeAuditFailure, '审计失败不得提交业务事实');
  console.log('✓ X2 原子审计失败同步回滚节点和边');

  const chain = require(path.join(root, 'dist', 'repositories', 'audit-repository'))
    .auditRepository.verifyChain();
  assert.strictEqual(chain.ok, true, '事务回滚后审计哈希链必须保持完整');

  const graphIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'graph.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
  assert(/ctx\.requireAdmin\(\)/.test(graphIpc), 'DXF 提交 IPC 必须要求管理员');
  assert(/requireFeature\('dxf\.import'\)/.test(graphIpc), 'DXF 提交 IPC 必须校验许可证');
  assert(/requireGraphEdit\(capabilityToken\)/.test(graphIpc), 'DXF 提交 IPC 必须校验 graph.edit token');
  assert(/dxfImportCommitService\.commit\(parsed\.data,\s*actor\)/.test(graphIpc), 'IPC 必须使用真实会话操作者调用单事务服务');
  assert(/expectedFileSha256[\s\S]*markParsed/.test(graphIpc), '解析结果必须把同文件字节 SHA-256 绑定到受控句柄');
  assert(/commitDxfImport:\s*\(payload:\s*unknown,\s*capabilityToken\?:\s*string\)[\s\S]*invoke\('blueprint:commitDxfImport',\s*payload,\s*capabilityToken\)/.test(preload), 'preload 必须透传 capability token');
  const confirmStart = renderer.indexOf('window.pgDxfConfirmImport = async function');
  const confirmEnd = renderer.indexOf('// ═', confirmStart);
  const confirmBody = renderer.slice(confirmStart, confirmEnd);
  assert.strictEqual((confirmBody.match(/blueprint\.commitDxfImport\(/g) || []).length, 1, 'renderer 必须单次提交节点和边');
  assert(/temp_id:\s*n\.temp_id/.test(confirmBody), 'renderer 节点必须保留 temp_id');
  assert(/expected_file_sha256:\s*_pgDxfFileSha256/.test(confirmBody), 'renderer 必须回传解析阶段文件 SHA');
  assert(/},\s*dxfEditToken\)/.test(confirmBody), 'renderer 必须把 graph.edit token 传给 preload');
  console.log('✓ X2 共享 IPC/preload/renderer 单次提交接线');
  console.log('V6.1 X2 DXF transaction regression passed');
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(testDir, { recursive: true, force: true }); } catch (_) {}
    app.exit(process.exitCode || 0);
  });
