'use strict';

/*
 * V5.7 T1：权限攻击矩阵总入口。
 *
 * 这不是 Repository 单测：矩阵中的每个子项均启动 Electron、注册真实 ipcMain
 * handler，并通过隔离会话执行攻击请求。本文件只负责编排已有域测试，并补齐
 * capability 在会话切换后的失效证明。
 */
const assert = require('assert');
const childProcess = require('child_process');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MATRIX = Object.freeze([
  {
    id: 'P-01',
    dimension: 'operator / 本人和他人任务根 ID',
    evidence: 'test/v57-s2a-rule-access.js',
    detail: '规则、建议、反馈和闭环 handler 对他人 task_id 拒绝，并验证拒绝前未触发业务副作用。',
  },
  {
    id: 'P-02',
    dimension: 'operator / 跨根下级 ID 拼接',
    evidence: 'test/v57-s2a-rule-access.js',
    detail: '本人 task_id 与他人 recommendation_id 拼接仍拒绝；管理员也不能跨根写入。',
  },
  {
    id: 'P-03',
    dimension: 'operator / 训练会话和 case 下级 ID',
    evidence: 'test/v57-s2d2-training-access.js',
    detail: 'training session、caseRef、孤儿和畸形下级 ID 全部经真实 handler 拒绝或隔离。',
  },
  {
    id: 'P-04',
    dimension: 'operator / 实验候选、暂存和训练作业',
    evidence: 'test/v57-s2f-experiment-access.js',
    detail: 'sample、measurement、candidate、staging、job 均反查 experiment 根；分配用户语义保留。',
  },
  {
    id: 'P-05',
    dimension: 'admin / 跨任务读取与全局审计',
    evidence: 'test/v57-s4-audit-disclosure.js',
    detail: 'operator 最小披露，admin 全量可见；导出在文件写入前后二次校验会话。',
  },
  {
    id: 'P-06',
    dimension: '隐藏页面直接 IPC / 全局规则写',
    evidence: 'test/v57-s3-rule-admin.js',
    detail: '不经页面按钮直接调用 6 个全局写 handler，未登录/operator/无 token 均在 Repository 前拒绝。',
  },
  {
    id: 'P-07',
    dimension: '隐藏页面直接 IPC / 路由配置',
    evidence: 'test/v57-s3-routing-admin.js',
    detail: '真实 routing:setConfig handler 验证 admin、伪造 token、过期 token 与单次重放。',
  },
]);

function runDelegatedEvidence(root) {
  const electronBinary = typeof require('electron') === 'string' ? require('electron') : process.execPath;
  for (const row of MATRIX) {
    const result = childProcess.spawnSync(electronBinary, [path.join(root, row.evidence)], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120000,
    });
    assert.strictEqual(result.status, 0, `${row.id} failed:\n${result.stdout}\n${result.stderr}`);
    assert(/passed/i.test(`${result.stdout}\n${result.stderr}`), `${row.id} 未输出通过证据`);
  }
}

async function verifyCrossUserTokenIsolation(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-t1-token-'));
  const originalHandle = ipcMain.handle;
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 't1.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const { registerPhase8Handlers } = require(path.join(root, 'dist', 'main', 'ipc', 'phase8'));
    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const adminId = Number(addUser.run('t1-admin', 'T1 Admin', 'x', 'admin').lastInsertRowid);
    const operatorId = Number(addUser.run('t1-operator', 'T1 Operator', 'x', 'operator').lastInsertRowid);
    const actor = (id, username, display_name, role) => ({ id, username, display_name, role });
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    registerPhase8Handlers(context.createIpcContext());
    const setConfig = handlers.get('routing:setConfig');
    assert.strictEqual(typeof setConfig, 'function', 'routing:setConfig handler 未注册');

    context.setCurrentUser(actor(adminId, 't1-admin', 'T1 Admin', 'admin'));
    const token = capabilityManager.issue('setting.setMultiple', adminId);
    assert.strictEqual(capabilityManager.isValid(token, 'setting.setMultiple'), true);
    // 模拟同一隐藏 renderer 直接 IPC、但主进程会话已经换人：setCurrentUser 必须清空 token。
    context.setCurrentUser(actor(operatorId, 't1-operator', 'T1 Operator', 'operator'));
    const denied = await setConfig({}, { policy: 'hybrid' }, token);
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.errorCode, 'UNAUTHORIZED');
    assert.strictEqual(capabilityManager.isValid(token, 'setting.setMultiple'), false, '换用户后旧 token 不得存活');
    const row = db.prepare("SELECT policy FROM ai_routing_config WHERE config_key='active'").get();
    assert(!row || row.policy === 'cloud_only', '跨用户 token 不得改写路由配置');
  } finally {
    ipcMain.handle = originalHandle;
    try { require(path.join(root, 'dist', 'main', 'ipc-context')).setCurrentUser(null); } catch (_) { /* ignore */ }
    try { database?.closeDatabase(); } catch (_) { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  try {
    runDelegatedEvidence(root);
    await verifyCrossUserTokenIsolation(root);
    console.log(`V5.7 T1 permission attack matrix passed (${MATRIX.length + 1} evidence rows)`);
  } finally {
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
