'use strict';

/* V6.1 X3 · DXF 工艺归属、strict DTO、受控句柄与幂等回执专项。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-x3-dxf-'));
let database;

function expectCode(expected, fn) {
  assert.throws(fn, error => {
    assert.strictEqual(error && error.errorCode, expected);
    return true;
  });
}

async function main() {
  app.setPath('userData', testDir);
  await app.whenReady();
  database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(testDir, 'x3-dxf.db'));
  const db = database.getDatabase();
  db.prepare("INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES ('X3-PC', 'X3 工艺')").run();

  const {
    DxfImportCommitService,
    dxfImportCommitService,
    fingerprintDxfCommitPayload,
    DXF_MAX_NODES,
  } = require(path.join(root, 'dist', 'services', 'dxf-import-commit-service'));
  const {
    DxfImportHandleService,
  } = require(path.join(root, 'dist', 'services', 'dxf-import-handle-service'));

  const actor = {
    userId: 93,
    username: 'x3-admin',
    name: 'X3 管理员',
    displayName: 'X3 管理员',
    role: 'admin',
  };
  const sha = 'd'.repeat(64);
  let clock = Date.parse('2026-07-30T00:00:00.000Z');
  const handles = new DxfImportHandleService(() => clock, 60_000);
  const issued = handles.issue('C:\\private\\plant.dxf', actor.userId, 'X3-PC');
  assert(!Object.values(issued).some(value => String(value).includes('private')), 'picker 回执不得暴露本机路径');
  assert.strictEqual(handles.resolveForParse(issued.file_handle, actor.userId, 'X3-PC').file_path, 'C:\\private\\plant.dxf');
  const confirmation = handles.markParsed(issued.file_handle, actor.userId, 'X3-PC', sha);

  const payload = {
    process_code: 'X3-PC',
    file_handle: issued.file_handle,
    confirmation_nonce: confirmation.confirmation_nonce,
    confirmation_version: confirmation.confirmation_version,
    expected_file_sha256: sha,
    nodes: [
      { temp_id: 'x3-node-a', display_name: '反应器', node_type: 'reactor', x: 10, y: 20, z: 0 },
      { temp_id: 'x3-node-b', display_name: '泵', node_type: 'pump', x: 40, y: 20, z: 0 },
    ],
    edges: [
      { from_temp_id: 'x3-node-a', to_temp_id: 'x3-node-b', edge_type: 'material' },
    ],
  };
  const payloadSha = fingerprintDxfCommitPayload(payload);
  assert.strictEqual(handles.authorizeCommit({
    file_handle: issued.file_handle,
    actor_user_id: actor.userId,
    process_code: 'X3-PC',
    expected_file_sha256: sha,
    confirmation_nonce: confirmation.confirmation_nonce,
    confirmation_version: confirmation.confirmation_version,
    payload_sha256: payloadSha,
  }).replay_receipt, null);

  const receipt = dxfImportCommitService.commit(payload, actor);
  handles.completeCommit(issued.file_handle, actor.userId, 'X3-PC', payloadSha, receipt);
  assert.strictEqual(
    db.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE process_code=?').get('X3-PC').n,
    2,
    '所有 DXF 节点必须归入当前工艺',
  );
  assert.strictEqual(
    db.prepare(`SELECT COUNT(*) AS n FROM cp_graph_edges e
      JOIN cp_graph_nodes f ON f.node_id=e.from_node
      JOIN cp_graph_nodes t ON t.node_id=e.to_node
      WHERE f.process_code='X3-PC' AND t.process_code='X3-PC'`).get().n,
    1,
    'DXF 边两端必须同时归入当前工艺',
  );

  const replay = handles.authorizeCommit({
    file_handle: issued.file_handle,
    actor_user_id: actor.userId,
    process_code: 'X3-PC',
    expected_file_sha256: sha,
    confirmation_nonce: confirmation.confirmation_nonce,
    confirmation_version: confirmation.confirmation_version,
    payload_sha256: payloadSha,
  });
  assert.deepStrictEqual(replay.replay_receipt, receipt, '完全相同的超时重试必须返回原回执');
  const changed = structuredClone(payload);
  changed.nodes[0].x = 11;
  expectCode('DXF_ALREADY_COMMITTED', () => handles.authorizeCommit({
    file_handle: issued.file_handle,
    actor_user_id: actor.userId,
    process_code: 'X3-PC',
    expected_file_sha256: sha,
    confirmation_nonce: confirmation.confirmation_nonce,
    confirmation_version: confirmation.confirmation_version,
    payload_sha256: fingerprintDxfCommitPayload(changed),
  }));
  console.log('✓ TC61-DXF-010/015 工艺归属、句柄绑定与精确幂等回执');

  // 句柄必须同时绑定用户、工艺、文件哈希、nonce 与确认版本。
  const mismatchHandle = handles.issue('C:\\private\\other.dxf', actor.userId, 'X3-PC');
  const mismatchConfirmation = handles.markParsed(mismatchHandle.file_handle, actor.userId, 'X3-PC', 'e'.repeat(64));
  const authorizeBase = {
    file_handle: mismatchHandle.file_handle,
    actor_user_id: actor.userId,
    process_code: 'X3-PC',
    expected_file_sha256: 'e'.repeat(64),
    confirmation_nonce: mismatchConfirmation.confirmation_nonce,
    confirmation_version: mismatchConfirmation.confirmation_version,
    payload_sha256: 'f'.repeat(64),
  };
  expectCode('DXF_HANDLE_MISMATCH', () => handles.authorizeCommit({ ...authorizeBase, actor_user_id: actor.userId + 1 }));
  expectCode('DXF_HANDLE_MISMATCH', () => handles.authorizeCommit({ ...authorizeBase, process_code: 'OTHER-PC' }));
  expectCode('DXF_HANDLE_MISMATCH', () => handles.authorizeCommit({ ...authorizeBase, expected_file_sha256: 'a'.repeat(64) }));
  expectCode('DXF_HANDLE_MISMATCH', () => handles.authorizeCommit({ ...authorizeBase, confirmation_nonce: 'wrong_nonce_0000000000000000' }));
  expectCode('DXF_HANDLE_MISMATCH', () => handles.authorizeCommit({ ...authorizeBase, confirmation_version: 999 }));
  clock += 61_000;
  expectCode('DXF_HANDLE_EXPIRED', () => handles.resolveForParse(mismatchHandle.file_handle, actor.userId, 'X3-PC'));
  console.log('✓ TC61-DXF-011 句柄/用户/工艺/哈希/nonce/version 全绑定且过期失效');

  // strict schema、数量、字符串、枚举、坐标和端点反例。
  function invalid(mutator) {
    const candidate = structuredClone(payload);
    candidate.file_handle = 'fixture_handle_0000000000000000000000';
    candidate.confirmation_nonce = 'fixture_nonce_00000000000000000000000';
    candidate.confirmation_version = 2;
    mutator(candidate);
    expectCode('DXF_INPUT_INVALID', () => dxfImportCommitService.commit(candidate, actor));
  }
  invalid(value => { value.unexpected = true; });
  invalid(value => { value.nodes[0].unexpected = true; });
  invalid(value => { value.nodes[0].display_name = '名'.repeat(201); });
  invalid(value => { value.nodes[0].node_type = 'script'; });
  invalid(value => { value.nodes[0].x = Number.POSITIVE_INFINITY; });
  invalid(value => { value.nodes[0].y = 1_000_001; });
  invalid(value => { value.edges[0].edge_type = 'unknown'; });

  const tooMany = structuredClone(payload);
  tooMany.file_handle = 'fixture_handle_0000000000000000000000';
  tooMany.confirmation_nonce = 'fixture_nonce_00000000000000000000000';
  tooMany.nodes = Array.from({ length: DXF_MAX_NODES + 1 }, (_, index) => ({
    temp_id: `n-${index}`, display_name: `N${index}`, node_type: 'unit', x: 0, y: 0, z: 0,
  }));
  tooMany.edges = [];
  expectCode('DXF_INPUT_INVALID', () => dxfImportCommitService.commit(tooMany, actor));

  const badEndpoint = structuredClone(payload);
  badEndpoint.file_handle = 'fixture_handle_0000000000000000000000';
  badEndpoint.confirmation_nonce = 'fixture_nonce_00000000000000000000000';
  badEndpoint.edges[0].to_temp_id = 'missing-node';
  expectCode('DXF_TEMP_ID_INVALID', () => dxfImportCommitService.commit(badEndpoint, actor));
  const missingProcess = structuredClone(payload);
  missingProcess.file_handle = 'fixture_handle_0000000000000000000000';
  missingProcess.confirmation_nonce = 'fixture_nonce_00000000000000000000000';
  missingProcess.process_code = 'NOT-REGISTERED';
  expectCode('DXF_INPUT_INVALID', () => dxfImportCommitService.commit(missingProcess, actor));
  console.log('✓ TC61-DXF-012～014 strict schema、限额、有限坐标、枚举、工艺与端点反例');

  // 静态链路：renderer 不得接触路径，三个 IPC 都经 strict schema，提交带当前工艺。
  const graphIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'graph.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
  const parser = fs.readFileSync(path.join(root, 'src', 'services', 'dxf-parser.ts'), 'utf8');
  const importStart = renderer.indexOf('window.pgImportDxf = async function');
  const importEnd = renderer.indexOf('/**', importStart);
  const importBody = renderer.slice(importStart, importEnd);
  assert(!/filePath|file_path|raw_file_path/.test(importBody), 'renderer 导入流程不得接触任意本机路径');
  assert(!/raw_file_path/.test(parser), 'DXF parser 结果类型不得向 renderer 暴露路径');
  assert(/pickDxfFile:\s*\(input: \{ process_code: string \}/.test(preload));
  assert(/parseDxf:\s*\(input: \{ process_code: string; file_handle: string \}/.test(preload));
  assert(/dxfPickSchema[\s\S]*\.strict\(\)/.test(graphIpc));
  assert(/dxfParseSchema[\s\S]*\.strict\(\)/.test(graphIpc));
  assert(/parseIpcInput\(dxfImportCommitPayloadSchema,\s*payload\)/.test(graphIpc));
  assert(/process_code:\s*_pgDxfProcessCode/.test(renderer));
  assert(/confirmation_nonce:\s*_pgDxfConfirmationNonce/.test(renderer));
  assert(/file_handle:\s*_pgDxfFileHandle/.test(renderer));
  assert(/idempotent_replay:\s*true/.test(graphIpc));
  console.log('✓ X3 IPC/preload/renderer 路径隔离与 strict/工艺/nonce/幂等接线');

  // 依赖注入仍保持可测试，防止 strict DTO 绕开 X2 单事务服务。
  assert.strictEqual(typeof new DxfImportCommitService(), 'object');
  console.log('V6.1 X3 DXF boundary regression passed');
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
