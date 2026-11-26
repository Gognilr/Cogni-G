'use strict';
/**
 * V6.7 J5 · 许可证导入/撤销改变系统能力边界，必须留痕。
 *
 * 缺陷背景（2026-09-12 首客验收 L5b 真机实测）：导入旗舰证之后，`audit_logs` 仍是 4 条，
 * **一条 `%LICENSE%` 动作码都没有**。对照组（建初始管理员、演示种子阻断）都有审计，
 * 说明审计机制本身是好的——只是许可证这条路从来没接上。
 * 后果：谁在什么时候把这台机器从"未激活"变成"旗舰版"，事后**查不出来**；
 * 反过来，拿一张伪造/过期证来试探的行为也一样无痕。
 *
 * 判据守**能力**（不守某个函数名）：
 *  ① 导入成功 → 落 `LICENSE_IMPORTED`，且带可复核的结论性字段（档位/被授权方/到期/特性键）；
 *  ② 导入失败 → 落 `LICENSE_IMPORT_FAILED` 并带原因（安全线索，不能只在成功时记）；
 *  ③ 撤销 → 落 `LICENSE_REVOKED`，并记下撤销前是什么档位；
 *  ④ 审计里**不得**出现许可证原文/签名（记结论，不搬运凭证）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j5-'));
  let code = 0;
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'j5.db'));
    const db = database.getDatabase();

    const handlers = new Map();
    const { ipcMain } = require('electron');
    const realHandle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, fn) => { handlers.set(channel, fn); realHandle(channel, fn); };

    const userId = Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES ('j5','J5 管理员','x','admin')",
    ).run().lastInsertRowid);
    const ctx = {
      requireAdmin: () => {},
      actor: () => ({ name: 'J5 管理员', role: 'admin' }),
      currentUser: () => ({ id: userId, username: 'j5', display_name: 'J5 管理员', role: 'admin' }),
      assertEntityAccess: () => {},
    };
    require(dist('main', 'ipc', 'auth')).registerAuthHandlers(ctx);

    const auditCodes = () => db.prepare(
      "SELECT action_code, operator_name, detail_json FROM audit_logs WHERE action_code LIKE 'LICENSE%' ORDER BY id",
    ).all();
    const before = auditCodes().length;

    let passed = 0;

    // ── ② 先验失败路径：伪证必须留痕（只在成功时记 = 把探测行为放过）──────────
    const bad = await handlers.get('auth:importLicense')({}, JSON.stringify({ payload: { tier: 'flagship' }, signature: 'forged' }));
    assert.strictEqual(bad.ok, false, '伪造签名的证必须被拒');
    const afterBad = auditCodes();
    const failRow = afterBad.find(r => r.action_code === 'LICENSE_IMPORT_FAILED');
    assert.ok(failRow, '导入失败必须留痕（拿伪证试探是安全线索），实际审计：'
      + JSON.stringify(afterBad.map(r => r.action_code)));
    assert.strictEqual(failRow.operator_name, 'J5 管理员', '审计要记真实操作者');
    assert.ok(/reason/.test(failRow.detail_json), '失败审计必须带原因');
    passed += 1;

    // ── ④ 审计里不得出现证书原文/签名 ────────────────────────────────────────
    assert.ok(!/forged/.test(failRow.detail_json),
      '审计不得搬运许可证原文或签名，只记结论性字段。实际：' + failRow.detail_json.slice(0, 200));
    passed += 1;

    const { settingsRepository } = require(dist('repositories', 'settings-repository'));
    const { capabilityManager } = require(dist('main', 'ipc-capabilities'));
    capabilityManager.bindActorUserIdResolver(() => userId);
    settingsRepository.set('license_file', 'isolated-license-marker');
    const revoke = handlers.get('auth:revokeLicense');
    assert.strictEqual((await revoke({})).errorCode, 'CAPABILITY_REQUIRED');
    assert.strictEqual(settingsRepository.get('license_file'), 'isolated-license-marker');
    const token = capabilityManager.issue('license.revoke', userId);
    assert.strictEqual((await revoke({}, token)).ok, true);
    assert.strictEqual(settingsRepository.get('license_file'), '');
    assert.strictEqual(auditCodes().filter(r => r.action_code === 'LICENSE_REVOKED').length, 1);
    assert.strictEqual((await revoke({}, token)).errorCode, 'CAPABILITY_REQUIRED');
    passed += 1;

    // 真证签发的验签成功路径由注册机门测试。
    const authSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'auth.ts'), 'utf8');
    const importBlock = /ipcMain\.handle\('auth:importLicense'[\s\S]*?\n  \}\);/.exec(authSrc);
    const revokeBlock = /ipcMain\.handle\('auth:revokeLicense'[\s\S]*?\n  \}\);/.exec(authSrc);
    assert.ok(importBlock && revokeBlock, '找不到 importLicense / revokeLicense 两个 handler——锚点变了，本段会变成恒真断言');
    assert.ok(/LICENSE_IMPORTED/.test(importBlock[0]),
      '导入成功必须落 LICENSE_IMPORTED');
    assert.ok(/LICENSE_IMPORT_FAILED/.test(importBlock[0]),
      '导入失败必须落 LICENSE_IMPORT_FAILED');
    assert.ok(/LICENSE_REVOKED/.test(revokeBlock[0]),
      '撤销必须落 LICENSE_REVOKED——它同样改变能力边界');
    assert.ok(/revoked_tier/.test(revokeBlock[0]),
      '撤销审计要记下撤销前是什么档位，否则事后看不出丢了什么能力');
    assert.ok(!/licenseJson/.test(importBlock[0].split('writeAuditLog')[1] || ''),
      '审计 detail 里不得带许可证原文');
    passed += 1;

    // ── 三个动作码都要有中文名（D1 的人语注册表；裸码上屏是另一类缺陷）─────────
    const labels = fs.readFileSync(path.join(root, 'src', 'renderer', 'human-labels.js'), 'utf8');
    for (const codeName of ['LICENSE_IMPORTED', 'LICENSE_IMPORT_FAILED', 'LICENSE_REVOKED']) {
      assert.ok(new RegExp(codeName + ":\\s*'").test(labels),
        '审计动作码 ' + codeName + ' 必须在人语注册表里登记中文名');
    }
    passed += 1;

    assert.strictEqual(before, 0, '夹具前提：起始时不应已有 LICENSE 审计（否则下面的增量判断无意义）');

    console.log('v67-j5-license-audit: ' + passed + '/5 passed');
  } catch (e) {
    console.error((e && e.stack) || e);
    code = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { void e; }
    app.exit(code);
  }
});
