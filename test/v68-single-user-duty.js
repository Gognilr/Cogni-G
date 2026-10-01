'use strict';

/**
 * V6.8 单机单人（负责人 2026-09-29 裁定「全部改成单机版单人模式，不再使用多人审核机制」）。
 *
 * R12/R13/R14 已撤掉外发、模型链、配置变更、正式衡算的第二审批人，但逐资源的业务职责授权仍在：
 * 唯一的管理员要为每个模型、每个批次手工给自己授「训练/验证/批准/激活/执行」职责，
 * 还要手打 `training:<收据号>`——这是一个人给自己点确认的仪式。
 *
 * 本门锁定：
 *   ① 单机档（single_user，默认）：管理员无授权也放行，grant_id 为固定的单机隐式标记；
 *   ② 管理员有显式授权时仍用显式授权（保留作用域与 grant id）；
 *   仍须挡住的（契约：凡「不再要求」的改动必须同时证明该挡的还挡着）：
 *   ③ 操作员无授权 → 拒；
 *   ④ 身份取库里真实角色：操作员冒称 admin → 拒；
 *   ⑤ 停用的管理员 → 拒；
 *   ⑥ 资源不允许的动作 → 仍拒（隐式职责不越过策略表）；
 *   ⑦ 受控档（controlled）：管理员无授权 → 拒；
 *   ⑧ 档位读取失败（第三轮复核 RV-2）：按受控档处理，管理员无授权 → 拒（授权侧 fail-closed）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const codeIs = (code) => (error) => error && (error.code === code || error.errorCode === code);

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-sud-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'sud.db'));
    const db = database.getDatabase();
    const capabilities = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const { governanceService, SINGLE_USER_IMPLICIT_GRANT_ID } = require(path.join(root, 'dist', 'services', 'governance-service'));
    capabilities.bindSecurityProfileResolver(() => 'single_user');

    const NOW = new Date().toISOString();
    const addUser = (username, role, active = 1) => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,?,?)`)
      .run(username, username, 'test-hash', role, active, NOW).lastInsertRowid);
    const adminId = addUser('sud-admin', 'admin');
    const operatorId = addUser('sud-operator', 'operator');
    const retiredAdminId = addUser('sud-retired', 'admin', 0);
    const actor = (userId, role) => ({ userId, name: `u${userId}`, role });
    const request = (overrides = {}) => ({
      action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'sud-batch-1', scope: { process_code: 'sud' }, ...overrides,
    });

    test('① 单机档管理员无授权放行，标记为单机隐式职责', () => {
      const result = governanceService.assertAccess(actor(adminId, 'admin'), request());
      assert.strictEqual(result.allowed, true);
      assert.strictEqual(result.grant_id, SINGLE_USER_IMPLICIT_GRANT_ID);
      assert.strictEqual(result.duty, 'PROCESS_ENGINEER');
      const model = governanceService.assertAccess(actor(adminId, 'admin'),
        request({ action: 'ACTIVATE', resource_type: 'MODEL_VALIDATION', resource_id: '7' }));
      assert.strictEqual(model.grant_id, SINGLE_USER_IMPLICIT_GRANT_ID, '模型激活仍要求逐项授权');
    });

    test('② 管理员有显式授权时仍用显式授权', () => {
      const grantId = governanceService.grantAccess(actor(adminId, 'admin'), adminId, 'PROCESS_ENGINEER',
        request({ resource_id: 'sud-batch-2' }));
      const result = governanceService.assertAccess(actor(adminId, 'admin'), request({ resource_id: 'sud-batch-2' }));
      assert.strictEqual(result.grant_id, grantId);
    });

    test('③ 操作员无授权 → 拒', () => {
      assert.throws(() => governanceService.assertAccess(actor(operatorId, 'operator'), request()), codeIs('GOV_ACCESS_DENIED'));
    });

    test('④ 身份取库里真实角色：操作员冒称 admin → 拒', () => {
      assert.throws(() => governanceService.assertAccess(actor(operatorId, 'admin'), request()), codeIs('GOV_ACCESS_DENIED'));
    });

    test('⑤ 停用的管理员 → 拒', () => {
      assert.throws(() => governanceService.assertAccess(actor(retiredAdminId, 'admin'), request()), codeIs('GOV_ACCESS_DENIED'));
    });

    test('⑥ 资源不允许的动作仍拒（隐式职责不越过策略表）', () => {
      assert.throws(() => governanceService.assertAccess(actor(adminId, 'admin'),
        request({ action: 'ACTIVATE', resource_type: 'PRODUCTION_BATCH' })), codeIs('GOV_ACTION_NOT_ALLOWED'));
    });

    test('⑦ 受控档管理员无授权 → 拒', () => {
      capabilities.bindSecurityProfileResolver(() => 'controlled');
      try {
        assert.throws(() => governanceService.assertAccess(actor(adminId, 'admin'), request({ resource_id: 'sud-batch-3' })),
          codeIs('GOV_ACCESS_DENIED'));
      } finally {
        capabilities.bindSecurityProfileResolver(() => 'single_user');
      }
    });

    test('⑧ 档位读取失败按受控档：管理员无授权 → 拒；二次验证口径不变', () => {
      capabilities.bindSecurityProfileResolver(() => { throw new Error('app_settings 读取失败'); });
      try {
        assert.throws(() => governanceService.assertAccess(actor(adminId, 'admin'), request({ resource_id: 'sud-batch-4' })),
          codeIs('GOV_ACCESS_DENIED'));
        assert.strictEqual(capabilities.currentSecurityProfile(), 'single_user', '二次验证口径不变：读不到仍按默认档');
      } finally {
        capabilities.bindSecurityProfileResolver(() => 'single_user');
      }
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-SINGLE-USER-DUTY] ${total - failed}/${total} 通过`);
    process.exit(failed ? 1 : 0);
  }
});
