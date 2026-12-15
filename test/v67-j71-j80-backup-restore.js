'use strict';
/**
 * TC67-J71-J80-BACKUP-RESTORE
 * —— 第 4 批：备份能跨安装恢复、三文件要说清、导出台账要闭环、
 *    演示种子不得自称已验证、Electron 测试必须硬落退出码、解包入口只能有一份。
 *
 * ## 这道门守什么
 *
 * | 编号 | 现象 | 根因 |
 * |---|---|---|
 * | J71 | 换机 / 重装后备份恢复不了 | 验签要用**本机**信任锚，而锚与解密它的 `Local State` 都在 userData 里，清数据卸载一起删掉 |
 * | J73 | 备份是三个必须一起保管的文件，界面从未说过 | 创建成功只弹一句 toast；异地同步命令 `*.cdbenc` 还会漏掉 `.mlbak` |
 * | J62 | 离线回包导入后 `import_status` 永远 `pending` | `saveImportLog` 零调用方，而且它是 INSERT 不是 UPDATE |
 * | J78 | 演示库的模型走注册链被拒 | 种子收据缺 `validation_available` / `skill_score` |
 * | J79 | Electron 测试跑完不退出 | `app.quit()` 不带退出码、有未决句柄就不退 |
 * | J80 | `gwUnwrap` 两份定义，后加载的覆盖前者 | 带 fallback 的那份从未生效 |
 *
 * ## 判据纪律
 *
 * 1. **J71 的主判据是「验证链里不再有任何本机状态」**：备份做完之后，把本机信任锚
 *    **删掉**（模拟清数据重装），再验、再恢复——必须成功。这是"换机"在进程内唯一诚实的近似；
 *    真正的换机（清数据卸载 → 重装 → 只拿三个文件恢复）只能在装机态证，收据见 list.md。
 *    ⚠ **在同一台机器上不删锚的恢复证明不了这条**——那正是源码早就处理过的同机回滚。
 * 2. **J73 不能只断言页面上出现过 `.mlbak` 这个串**（别处可能已有提及，修复前也会绿）。
 *    判据落在「创建备份成功后那一屏**同时**给出三个文件名与保管要求」，以及
 *    「异地同步命令真的会带走 .mlbak」。
 * 3. **J62 要同时断言状态变了**和**行数没变**——只看状态字段的话，改成插新行照样绿。
 * 4. **J80 断言全局只有一份实现**，且它在失败时返回调用方给定的 fallback。
 *
 * 用法：npx electron --no-sandbox test/v67-j71-j80-backup-restore.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${(e && e.message) || e}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${(e && e.message) || e}`); }
}
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j71-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(database.getDatabasePath());
    database.getArchiveDatabase();
    const mlPaths = require(path.join(root, 'dist', 'main', 'ml-paths'));
    mlPaths.getMlModelsDir = () => path.join(dir, 'ml-models');
    fs.mkdirSync(path.join(dir, 'ml-models'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'ml-models', 'demo.json'), '{"probe":1}');
    const { backupService } = require(path.join(root, 'dist', 'services', 'backup-service'));

    // ── A 段 · J71：验证链里不得再依赖任何本机状态 ────────────────────────────
    const password = 'CogniGBackup2026!';
    await checkAsync('W1-3 清库前落盘可解密三件套，未配置统一备份口令时明确失败', async () => {
      const settings = require(path.join(root, 'dist', 'repositories', 'settings-repository')).settingsRepository;
      const preClearDir = path.join(dir, '清库快照');
      settings.set('backup_path', preClearDir);
      assert.strictEqual((await backupService.createPreClearBackup('W1-3 fixture')).success, false);
      assert.strictEqual(fs.existsSync(preClearDir), false, '失败时不应创建备份目录或假产物');
      assert.strictEqual(backupService.setStoredPassword(password, 'W1-3 fixture').success, true);
      const receipt = await backupService.createPreClearBackup('W1-3 fixture');
      assert.strictEqual(receipt.success, true, receipt.error);
      assert.strictEqual(path.dirname(receipt.filePath), preClearDir);
      for (const file of Object.values(backupService.backupSetPaths(receipt.filePath))) {
        assert.ok(backupService.decryptBackupFile(file, password).buffer.length > 0, `备份内容不可解密：${file}`);
      }
    });
    await checkAsync('W1-3 清库前加密快照不完整时拒绝成功，已有快照不变', async () => {
      const mlWriter = backupService.createMlAssetsBackup;
      const preClearDir = path.join(dir, '清库快照');
      const kept = fs.readdirSync(preClearDir).sort().map(file => sha256(fs.readFileSync(path.join(preClearDir, file))));
      assert.strictEqual(kept.length, 3);
      try {
        backupService.createMlAssetsBackup = () => {};
        assert.strictEqual((await backupService.createPreClearBackup('W1-3 fixture')).success, false);
        assert.deepStrictEqual(fs.readdirSync(preClearDir).sort().map(file => sha256(fs.readFileSync(path.join(preClearDir, file)))), kept);
      } finally {
        backupService.createMlAssetsBackup = mlWriter;
      }
    });
    await checkAsync('W1-3 清库前拒绝密文损坏，保留既有备份', async () => {
      const preClearDir = path.join(dir, '清库快照');
      const hashes = () => fs.readdirSync(preClearDir).sort().map(name => [name, sha256(fs.readFileSync(path.join(preClearDir, name)))]);
      const previous = hashes();
      let corrupted = false;
      const write = backupService.createMlAssetsBackup;
      backupService.createMlAssetsBackup = function (file, ...args) {
        write.call(this, file, ...args);
        const target = this.backupSetPaths(file).ml;
        const encrypted = fs.readFileSync(target);
        encrypted[encrypted.length - 1] ^= 1;
        fs.writeFileSync(target, encrypted);
        corrupted = true;
      };
      try {
        const receipt = await backupService.createPreClearBackup('W1-3 damaged fixture');
        assert.strictEqual(corrupted, true);
        assert.strictEqual(receipt.success, false);
        assert.deepStrictEqual(hashes(), previous);
      } finally {
        backupService.createMlAssetsBackup = write;
      }
    });
    const mainPath = path.join(dir, 'probe-backup.cdbenc');
    await backupService.writeEncryptedBackup(mainPath, password, 'J71 门');
    const set = backupService.backupSetPaths(mainPath);

    await checkAsync('W1-4 / Q-229 空库换保护器：错密与混包拒绝、同组审计、重开、再备份、协作验签与历史伪名', async () => {
      const secretModule = require(path.join(root, 'dist', 'services', 'local-secret-protection'));
      const { protectedSettingsSecretService: secrets } = require(path.join(root, 'dist', 'services', 'protected-settings-secret-service'));
      const { decryptLocalSecret, encryptLocalSecret } = secretModule;
      let machine = 'fixture-A';
      secretModule.encryptLocalSecret = (value, purpose) => {
        const encrypted = encryptLocalSecret(value, purpose + machine);
        return { ...encrypted, value: machine + ':' + encrypted.value };
      };
      secretModule.decryptLocalSecret = (value, purpose) => {
        if (!value.startsWith(machine + ':')) throw new Error('fixture machine changed');
        return decryptLocalSecret(value.slice(machine.length + 1), purpose + machine);
      };
      try {
        assert.strictEqual(backupService.setStoredPassword(password, 'Q-229 fixture').success, true);
        const signing = secrets.getCollabMachineSigningKey();
        secrets.rotate(['desens_hmac_key'], { name: 'Q-229 fixture', userId: null, role: 'admin' });
        const before = secrets.getHmacKeyring();
        assert.ok(before.length >= 2);
        const history = "SELECT task_code FROM archived_context_snapshots WHERE task_code='Q229-A'";
        database.getArchiveDatabase().prepare(`INSERT INTO archived_context_snapshots
          (task_id,task_code,task_name,snapshot_json) VALUES (229,'Q229-A','Q229','{}')`).run();
        const portablePath = path.join(dir, 'portable.cdbenc');
        await backupService.writeEncryptedBackup(portablePath, password, 'Q-229 fixture');
        const main = backupService.decryptBackupFile(portablePath, password);
        // 两套同文件名、同口令、归档内容不同的真三件套。先逐件解密，排除坏密码或缺件导致的假绿。
        const otherPath = path.join(fs.mkdtempSync(path.join(dir, 'other-')), path.basename(portablePath));
        database.getArchiveDatabase().prepare(`INSERT INTO archived_context_snapshots
          (task_id,task_code,task_name,snapshot_json) VALUES (230,'Q229-OTHER','Q229','{}')`).run();
        await backupService.writeEncryptedBackup(otherPath, password, 'Q-229 fixture');
        const checkBundle = filePath => {
          const paths = backupService.backupSetPaths(filePath);
          const trust = backupService.decryptBackupFile(filePath, password).header.trust;
          assert.strictEqual(trust.assetRole, 'main');
          assert.strictEqual(sha256(trust.manifestJson), trust.manifestHash);
          for (const [role, file] of [['archive', paths.archive], ['ml_assets', paths.ml]]) {
            const part = backupService.decryptBackupFile(file, password);
            assert.strictEqual(part.header.trust.assetRole, role);
            assert.strictEqual(part.manifest.backupId, trust.backupId);
            assert.strictEqual(part.header.trust.manifestHash, trust.manifestHash);
          }
          return { paths, trust };
        };
        const original = checkBundle(portablePath), other = checkBundle(otherPath);
        assert.notStrictEqual(original.trust.backupId, other.trust.backupId);
        assert.notStrictEqual(original.trust.manifestHash, other.trust.manifestHash);
        const staging = path.join(dir, 'portable-stage.db');
        fs.writeFileSync(staging, main.buffer);
        machine = 'fixture-B';
        const mlStage = path.join(dir, 'portable-ml-stage');
        const { localSettings } = backupService.prepareMlAssets(mlStage, portablePath, password, main.manifest, main.header);
        assert.ok(localSettings && localSettings.keyrings.length >= 2, '加密载荷必须携带历史密钥环');
        assert.throws(() => secrets.exportBackupKeyrings(database.getDatabase()), /fixture machine changed/);
        backupService.rewrapStagedLocalSettings(staging, localSettings);
        const restored = new (require('better-sqlite3'))(staging, { readonly: true });
        try {
          const { keyrings } = localSettings;
          assert.deepStrictEqual(secrets.exportBackupKeyrings(restored), keyrings);
          const stored = restored.prepare("SELECT setting_value FROM app_settings WHERE setting_key='backup_password_enc'").get().setting_value;
          assert.strictEqual(secretModule.decryptLocalSecret(stored, 'backup-password'), password);
          assert.ok(keyrings.some(ring => ring.versions.some(version => version.material.includes(signing.fingerprint))));
        } finally {
          restored.close();
        }
        // P44 / Q-229：不能只验证暂存文件。B 的 userData/双库/模型目录全部从零开始。
        check('Q-229 不能把其他主机上不可解的统一口令显示为可用', () => {
          assert.strictEqual(backupService.getStoredPassword(), null);
          assert.strictEqual(backupService.hasStoredPassword(), false);
        });
        const { BrowserWindow, dialog } = require('electron');
        const { collabPackService } = require(path.join(root, 'dist/services/collab-pack-service'));
        const { desensitizationPipeline } = require(path.join(root, 'dist/services/desensitization-pipeline'));
        const target = fs.mkdtempSync(path.join(dir, 'target-B-'));
        const models = path.join(target, 'models');
        const copy = path.join(target, 'second.cdbenc');
        const previousDir = mlPaths.getMlModelsDir;
        const focused = BrowserWindow.getFocusedWindow;
        const open = dialog.showOpenDialog, save = dialog.showSaveDialog;
        database.closeDatabase();
        try {
          app.setPath('userData', target);
          mlPaths.getMlModelsDir = () => models;
          BrowserWindow.getFocusedWindow = () => ({});
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [portablePath] });
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: copy });
          database.initDatabase();
          const clean = database.getDatabase();
          const archive = database.getArchiveDatabase();
          assert.deepStrictEqual(secrets.exportBackupKeyrings(clean), []);
          assert.strictEqual(backupService.hasStoredPassword(), false);
          const denied = await backupService.restoreBackup(password + '-wrong', 'Q229-B');
          assert.strictEqual(denied.success, false);
          assert.strictEqual(denied.state, 'FAILED');
          assert.strictEqual(database.getDatabase(), clean);
          assert.strictEqual(database.getArchiveDatabase(), archive);
          assert.strictEqual(archive.prepare(history).get(), undefined);
          assert.deepStrictEqual(secrets.exportBackupKeyrings(clean), []);
          assert.strictEqual(fs.existsSync(models), false);
          assert.ok(!fs.readdirSync(target).some(name => name.includes('restore-')));
          const successes = db => db.prepare(`SELECT operator_name,detail_json FROM audit_logs
            WHERE action_code='DATABASE_BACKUP_RESTORED'`).all();
          assert.strictEqual(successes(clean).length, 0);
          const savedArchive = fs.readFileSync(original.paths.archive);
          try {
            fs.copyFileSync(other.paths.archive, original.paths.archive);
            const mixed = await backupService.restoreBackup(password, 'Q229-B');
            assert.strictEqual(mixed.success, false, '异组归档不能提交');
            assert.strictEqual(mixed.state, 'FAILED');
            assert.match(mixed.error, /归档库与主库不属于同一/);
            assert.strictEqual(mixed.assets.main.phase, 'QUARANTINED');
            for (const role of ['main', 'archive', 'ml_assets']) assert.strictEqual(mixed.assets[role].swapped, false);
            assert.strictEqual(database.getDatabase(), clean);
            assert.strictEqual(database.getArchiveDatabase(), archive);
            assert.strictEqual(archive.prepare(history).get(), undefined);
            assert.deepStrictEqual(secrets.exportBackupKeyrings(clean), []);
            assert.strictEqual(backupService.hasStoredPassword(), false);
            assert.strictEqual(fs.existsSync(models), false);
            assert.deepStrictEqual(fs.readdirSync(target, { recursive: true }).filter(name => name.includes('restore-')), []);
            assert.strictEqual(successes(clean).length, 0, '混包拒绝不得留下恢复成功审计');
          } finally {
            fs.writeFileSync(original.paths.archive, savedArchive);
          }
          const receipt = await backupService.restoreBackup(password, 'Q229-B');
          assert.strictEqual(receipt.success, true, receipt.error);
          assert.strictEqual(receipt.state, 'COMMITTED');
          assert.strictEqual(database.getArchiveDatabase().prepare(history).get().task_code, 'Q229-A');
          for (const role of ['main', 'archive', 'ml_assets']) assert.strictEqual(receipt.assets[role].phase, 'COMMITTED');
          assert.strictEqual(fs.readFileSync(path.join(models, 'demo.json'), 'utf8'), '{"probe":1}');
          // 重开，避免仅凭内存中的旧版本就宣称换机成功。
          database.closeDatabase();
          const fresh = database.initDatabase();
          const audits = successes(fresh);
          assert.strictEqual(audits.length, 1, '只允许同组恢复写入一次成功审计');
          assert.strictEqual(audits[0].operator_name, 'Q229-B');
          const detail = JSON.parse(audits[0].detail_json);
          assert.strictEqual(detail.event, 'database_backup_restored');
          assert.strictEqual(detail.backup_id, original.trust.backupId);
          assert.strictEqual(detail.manifest_hash, original.trust.manifestHash);
          assert.strictEqual(detail.checksum, sha256(main.buffer));
          assert.strictEqual(database.getArchiveDatabase().prepare(
            "SELECT COUNT(*) AS n FROM archived_context_snapshots WHERE task_code='Q229-OTHER'").get().n, 0);
          assert.ok(backupService.hasStoredPassword() && backupService.getStoredPassword() === password);
          assert.ok(require('util').isDeepStrictEqual(secrets.exportBackupKeyrings(fresh), localSettings.keyrings));
          const again = await backupService.createBackup(backupService.getStoredPassword(), 'Q229-B');
          assert.strictEqual(again.success, true, again.error);
          assert.deepStrictEqual(again.files, Object.values(backupService.backupSetPaths(copy)));
          for (const file of again.files) assert.ok(backupService.decryptBackupFile(file, password).buffer.length > 0);

          const pack = collabPackService.exportPack({ kinds: ['rules'], outPath: path.join(target, 'probe.cgxpack') });
          const file = JSON.parse(fs.readFileSync(pack.filePath, 'utf8'));
          assert.strictEqual(file.manifest.machine_public_key_fingerprint, signing.fingerprint);
          assert.strictEqual(sha256(JSON.stringify(file.payload)), file.sha256);
          assert.ok(crypto.verify(null, Buffer.from(file.sha256), signing.publicKeyPem, Buffer.from(file.signature, 'base64')));

          const task = fresh.prepare(`INSERT INTO analysis_tasks
            (task_code,task_name,task_type,task_status,process_code,creator_name,target_summary)
            VALUES ('Q229','Q229','current_optimization','draft','needle_coke','Q229-B','Q229')`).run().lastInsertRowid;
          fresh.prepare(`INSERT INTO desensitization_rules
            (rule_code,target_field_code,target_field_category,strategy_type,allow_external_send,enabled,created_at,updated_at)
            VALUES ('Q229','Q229_probe','process','hmac_pseudonym',1,1,datetime('now'),datetime('now'))`).run();
          const metric = { field_code: 'Q229_probe', field_name: '合成字段', actual_value: 123, is_external_send: 1 };
          const masked = desensitizationPipeline.desensitize(task, {
            layer3_process_dynamic: [{ stages: [{ units: [{ metrics: [metric] }] }] }],
          });
          const alias = masked.layer3_process_dynamic[0].stages[0].units[0].metrics[0].actual_value;
          const expected = item => 'P_' + crypto.createHmac('sha256', item.key)
            .update('Q229_probe:123').digest('hex').slice(0, 12).toUpperCase();
          assert.strictEqual(alias, expected(before.find(item => item.active)));
          for (const item of before) {
            assert.deepStrictEqual(secrets.verifyHmacPseudonym('Q229_probe', '123', expected(item)),
              { valid: true, version: item.version });
          }
        } finally {
          BrowserWindow.getFocusedWindow = focused;
          dialog.showOpenDialog = open;
          dialog.showSaveDialog = save;
          database.closeDatabase();
          mlPaths.getMlModelsDir = previousDir;
          app.setPath('userData', dir);
          database.initDatabase();
        }
      } finally {
        secretModule.decryptLocalSecret = decryptLocalSecret;
        secretModule.encryptLocalSecret = encryptLocalSecret;
        const db = database.getDatabase();
        db.prepare("DELETE FROM app_settings WHERE setting_key IN ('protected_secret.v1.desens_hmac_key', 'protected_secret.v1.collab_machine_signing_key_v1')").run();
        backupService.setStoredPassword(password, 'J71 门');
      }
    });

    check('A0 前置：一次备份确实产出三个文件（缺了这条，后面全是空转）', () => {
      for (const [role, p] of Object.entries(set)) {
        assert.ok(fs.existsSync(p), `${role} 文件没有产出：${p}`);
      }
    });

    // 模拟「清数据重装」：把本机信任锚彻底删掉。修复前验签要用它，删掉必失败。
    const anchorPath = path.join(dir, 'backup-trust-anchor.v1.enc');
    const anchorExisted = fs.existsSync(anchorPath);
    if (anchorExisted) fs.unlinkSync(anchorPath);

    check('A1 删掉本机信任锚之后，备份仍必须能通过校验（= 换机能恢复的内核）', () => {
      const verified = backupService.verifyBackupIntegrity(mainPath);
      assert.strictEqual(verified.valid, true,
        `删掉本机锚后校验失败：${verified.error}——换机 / 重装后恢复不了就是这么来的`);
    });

    check('A2 三个文件仍互相绑定（同一次备份），且不依赖本机锚', () => {
      const main = backupService.verifyBackupIntegrity(set.main);
      const archive = backupService.verifyBackupIntegrity(set.archive);
      const ml = backupService.verifyBackupIntegrity(set.ml);
      assert.ok(main.valid && archive.valid && ml.valid, '三件套校验未全部通过');
      assert.strictEqual(main.header.backupId, archive.header.backupId, '主库与归档库不是同一次备份');
      assert.strictEqual(main.header.backupId, ml.header.backupId, '主库与 ML 资产不是同一次备份');
      assert.strictEqual(main.header.manifestHash, ml.header.manifestHash, 'manifest 绑定不一致');
    });

    check('A3 同产物对照：篡改后的备份仍必须被拒（去掉签名 ≠ 什么都不校验）', () => {
      const tampered = path.join(dir, 'tampered.cdbenc');
      const raw = fs.readFileSync(mainPath);
      // 只动密文尾字节：GCM 认证必然失败。
      raw[raw.length - 1] = raw[raw.length - 1] ^ 0xff;
      fs.writeFileSync(tampered, raw);
      // ⚠ verifyBackupIntegrity 只读**头部**，改密文它看不出来——这条要用真正的解密来证，
      // 否则断言会红在"头部没坏"这个与缺陷无关的地方（或者更糟：恒绿）。
      // ⚠ 不用 assert.throws(fn, 正则)：正则不匹配时它吞掉真错、报自定义消息，
      // 现场会读成"根本没抛"，而实际是"抛了另一个错"。显式捕获并把真消息带进失败现场。
      let thrown = null;
      try { backupService.decryptBackupFile(tampered, password); }
      catch (e) { thrown = e; }
      assert.ok(thrown, '密文被改动却照样解开——那才是真的什么都没校验');
    });

    check('A4 签名层已彻底退出验证链（不得再有任何调用方）', () => {
      const svc = fs.readFileSync(path.join(root, 'src', 'services', 'backup-service.ts'), 'utf-8');
      assert.ok(!/backupTrustService/.test(svc), 'backup-service 仍在引用 backupTrustService');
      assert.ok(!/manifestSignature/.test(svc.replace(/\/\*[\s\S]*?\*\//g, '')),
        '备份头里仍保留 manifestSignature 字段——验证链没有真正收干净');
    });

    if (anchorExisted) fs.writeFileSync(anchorPath, 'restored-by-gate');

    // ── B 段 · J73：三个文件必须一起保管，界面要说 ────────────────────────────
    check('B1 服务层把三个文件一并返回给界面（界面才有东西可说）', () => {
      assert.deepStrictEqual(
        Object.keys(backupService.backupSetPaths('/tmp/x.cdbenc')).sort(),
        ['archive', 'main', 'ml'],
        '三文件命名没有收口成唯一入口',
      );
      assert.strictEqual(backupService.backupSetPaths('/tmp/x.cdbenc').ml, '/tmp/x.mlbak');
      assert.strictEqual(backupService.backupSetPaths('/tmp/x.cdbenc').archive, '/tmp/x.archive.cdbenc');
    });

    const backupPage = fs.readFileSync(
      path.join(root, 'src', 'renderer', 'pages', 'page-backup.js'), 'utf-8');

    check('B2 创建成功那一屏必须同时给出三个文件与保管要求（不是只提一句 .mlbak）', () => {
      const at = backupPage.indexOf('function _showBackupFilesNotice');
      assert.ok(at > 0, '找不到创建成功后的三文件提示——扫描口径失效了');
      const body = backupPage.slice(at, backupPage.indexOf('\nwindow.createBackup', at));
      assert.ok(/mlbak/.test(body), '提示里没有区分出 ML 资产文件');
      assert.ok(/archive\\?\.cdbenc/.test(body), '提示里没有区分出归档库文件');
      assert.ok(/必须一起保管|缺一不可/.test(body), '提示没有说"必须一起保管"');
      // 且它真的被创建成功分支调用——否则就是个死函数
      assert.ok(/_showBackupFilesNotice\(/.test(backupPage.replace(/function _showBackupFilesNotice/, '')),
        '三文件提示没有任何调用方');
    });

    check('B3 异地同步命令必须带走 .mlbak（原命令只写 *.cdbenc，照做会漏掉它）', () => {
      const at = backupPage.indexOf('var patterns');
      assert.ok(at > 0, '找不到冷备份命令的匹配模式');
      const body = backupPage.slice(at, at + 600);
      assert.ok(/\*\.mlbak/.test(body), '同步命令仍不会带走 .mlbak——照着配计划任务的人恢复时才发现缺文件');
      assert.ok(/robocopy[^\n]*patterns/.test(body), 'robocopy 命令没有用统一的匹配模式');
    });

    // ── C 段 · J62：导出台账要闭环 ────────────────────────────────────────────
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const db = database.getDatabase();
    check('C1 回包导入后：状态从 pending 变成 imported，且**行数不变**', () => {
      db.prepare("INSERT INTO analysis_tasks (task_code, task_name, task_type, task_status, process_code, creator_name, target_summary) VALUES ('J62-T','J62 探针','current_optimization','draft','needle_coke','J62 门','J62 导出台账探针')").run();
      const taskId = Number(db.prepare("SELECT id FROM analysis_tasks WHERE task_code='J62-T'").get().id);
      const hash = sha256('j62-export-payload');
      taskRepository.saveExportLog(taskId, '/tmp/j62-export.json', hash);

      const before = db.prepare('SELECT COUNT(*) AS n FROM task_export_logs WHERE task_id=?').get(taskId).n;
      const pending = db.prepare('SELECT import_status FROM task_export_logs WHERE task_id=?').get(taskId);
      assert.strictEqual(pending.import_status, 'pending', '导出后起点就不是 pending，本条对照不成立');

      const changed = taskRepository.markExportLogImported(taskId, hash);
      assert.strictEqual(changed, 1, `应当更新 1 行，实际 ${changed}`);

      const after = db.prepare('SELECT COUNT(*) AS n FROM task_export_logs WHERE task_id=?').get(taskId).n;
      assert.strictEqual(after, before, `行数从 ${before} 变成 ${after}——回包认领必须是 UPDATE，不是再插一行`);
      const row = db.prepare('SELECT import_status, imported_at FROM task_export_logs WHERE task_id=?').get(taskId);
      assert.strictEqual(row.import_status, 'imported', '状态没有变成已导入');
      assert.ok(row.imported_at, 'imported_at 没有落时刻');
    });

    check('C2 死层已清除：不得再有那个"插新行"的 saveImportLog', () => {
      const repo = fs.readFileSync(path.join(root, 'src', 'repositories', 'task-repository.ts'), 'utf-8');
      assert.ok(!/saveImportLog\s*\(/.test(repo.replace(/\/\*[\s\S]*?\*\//g, '')),
        'saveImportLog 还在——它是 INSERT 且零调用方，留着下一个人还会用错');
    });

    check('C3 回包成功路径真的调用了它（否则台账仍停在 pending）', () => {
      const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'task.ts'), 'utf-8');
      const at = ipc.indexOf("ipcMain.handle('task:receiveOfflineResult'");
      assert.ok(at > 0, '找不到离线回包 handler');
      const body = ipc.slice(at, ipc.indexOf('\n  });', at));
      assert.ok(/markExportLogImported\(/.test(body), '回包成功后没有更新导出台账');
      const commitAt = body.indexOf('db.transaction(');
      assert.ok(commitAt > 0 && body.indexOf('markExportLogImported(') > commitAt,
        '台账更新必须在同一个事务里——否则会出现"建议已入库、台账还写着 pending"');
    });

    // ── D 段 · J78：演示种子不得自称已验证 ────────────────────────────────────
    check('D1 演示训练收据必须补齐验证字段，且如实标为未验证', () => {
      const seed = fs.readFileSync(path.join(root, 'scripts', 'seed-current-development-demo.js'), 'utf-8');
      const at = seed.indexOf('const metrics = {');
      assert.ok(at > 0, '找不到演示训练收据');
      const body = seed.slice(at, seed.indexOf('\n  };', at));
      assert.ok(/validation_available/.test(body), '收据仍缺 validation_available（注册闸读它）');
      assert.ok(/skill_score/.test(body), '收据仍缺 skill_score（J33 闸读它）');
      assert.ok(/validation_available:\s*false/.test(body),
        '演示收据自称已验证——SYNTHETIC_DEMO 冒充"已交叉验证"会在准入证据口径上重新开后门');
    });

    check('D2 演示种子不得把未验证的模型推进注册链', () => {
      const seed = fs.readFileSync(path.join(root, 'scripts', 'seed-current-development-demo.js'), 'utf-8');
      const at = seed.indexOf("let registry = db.prepare('SELECT * FROM ml_model_registry");
      assert.ok(at > 0, '找不到注册链入口');
      const body = seed.slice(at, at + 900);
      assert.ok(!/if \(!registry\) registry = modelRegistryService\.registerCandidate/.test(body),
        '种子仍会直接注册未验证的演示模型——注册闸会拒绝，脚本本身就会抛错');
    });

    // ── E 段 · J79：Electron 测试必须硬落退出码 ───────────────────────────────
    // ⚠ 这一条把全仓库照出来了：**130 个** Electron 测试都用 app.quit() 收尾，
    // 远超 J79 点名的那两个。一轮之内改不完，也不该为了绿把判据放宽到无效。
    // 按既有增量门模式处置：**存量按基线冻结、只许降不许升**；
    // J79 点名并已修的那两个单独钉死必须为 0。
    const APP_QUIT_BASELINE = 130;
    const quitOffenders = (() => {
      const list = [];
      for (const file of fs.readdirSync(path.join(root, 'test'))) {
        if (!file.endsWith('.js')) continue;
        const src = fs.readFileSync(path.join(root, 'test', file), 'utf-8');
        if (!/require\(['"]electron['"]\)/.test(src)) continue;
        const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ')
          .split(/\r?\n/).map(line => line.replace(/\/\/.*$/, '')).join('\n');
        // ⚠ 只认**语句位置**的调用（行首或 `;{}` 之后）。不加这条限制的话，
        // 本文件断言消息里的「app.quit()」字样会把本文件自己算成违规——
        // 判据的主语从"代码怎么写的"滑成了"文本里提没提过"。第一版就是这么误判的。
        if (/(^|[;{}\n])\s*app\.quit\(\)/m.test(code)) list.push(file);
      }
      return list;
    })();

    check('E1 J79 点名的两个测试必须硬落退出码（不得再用 app.quit()）', () => {
      for (const file of ['v66-r55-model-acceptance.js', 'v67-j21-training-admission-entity.js']) {
        assert.ok(!quitOffenders.includes(file), `${file} 仍用 app.quit() 收尾`);
      }
      const acceptance = fs.readFileSync(path.join(root, 'test', 'v66-r55-model-acceptance.js'), 'utf-8');
      assert.ok(/app\.exit\(passed === 8 \? 0 : 1\)/.test(acceptance),
        'model-acceptance 没有按成败落退出码');
    });

    check(`E1b 存量 app.quit() 只许降不许升（基线 ${APP_QUIT_BASELINE}）`, () => {
      assert.ok(quitOffenders.length <= APP_QUIT_BASELINE,
        `用 app.quit() 收尾的 Electron 测试从 ${APP_QUIT_BASELINE} 升到 ${quitOffenders.length}：`
        + `新增 ${quitOffenders.length - APP_QUIT_BASELINE} 个。新测试一律用 app.exit(码)。`);
    });

    // ⚠ E1/E1b 只看**直接** `require('electron')` 的文件，因此看不见第三种形态：
    //   测试自己不 require electron，却 require 了 `dist/main/**` 里某个（可能层层往下）
    //   拉 electron 的模块 —— 它照样可以被放进 Electron 主进程跑，而在主进程里
    //   `process.exitCode` 只是记个数字，`app` 把事件循环吊着、进程不退出，
    //   调用方等到超时；**超时不等于失败**，收据就此消失。
    //   判据守的是「能被放进主进程跑的测试，收尾必须硬落退出码」这条能力，
    //   不是"文件里有没有出现 electron 这个词"：electron 可达性按 require 图**实算**。
    const electronReachableSoftExit = (() => {
      const distMain = path.join(root, 'dist', 'main');
      const memo = new Map();
      const pullsElectron = (mod, seen) => {
        if (memo.has(mod)) return memo.get(mod);
        if (seen.has(mod)) return false;
        seen.add(mod);
        const file = path.join(distMain, `${mod}.js`);
        if (!fs.existsSync(file)) { memo.set(mod, false); return false; }
        const src = fs.readFileSync(file, 'utf-8');
        let hit = /require\(["']electron["']\)/.test(src);
        if (!hit) {
          const re = /require\(["']\.\/([\w\-./]+)["']\)/g;
          let m;
          while ((m = re.exec(src)) !== null) { if (pullsElectron(m[1], seen)) { hit = true; break; } }
        }
        memo.set(mod, hit);
        return hit;
      };
      const list = [];
      let reachableCount = 0;
      for (const file of fs.readdirSync(path.join(root, 'test'))) {
        if (!file.endsWith('.js')) continue;
        const code = fs.readFileSync(path.join(root, 'test', file), 'utf-8')
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .split(/\r?\n/).map(line => line.replace(/\/\/.*$/, '')).join('\n');
        let reachable = /require\(["']electron["']\)/.test(code);
        if (!reachable) {
          const re = /dist['"]?\s*,\s*['"]main['"]\s*,\s*['"]([\w\-.]+)['"]|dist\/main\/([\w\-.]+)/g;
          let m;
          while ((m = re.exec(code)) !== null) {
            if (pullsElectron(m[1] || m[2], new Set())) { reachable = true; break; }
          }
        }
        if (!reachable) continue;
        reachableCount += 1;
        // 硬退出：`app.exit(` / `<xxx>App.exit(` / `process.exit(` 任一即可；
        // 只有 `process.exitCode = …` 不算。
        const hard = /\bapp\.exit\(|\w+App\.exit\(|\bprocess\.exit\(/.test(code);
        if (!hard && /process\.exitCode\s*=/.test(code)) list.push(file);
      }
      return { list, reachableCount };
    })();

    check('E1c 【J79 第三种形态】间接把 electron 拉进来的测试同样不得只靠 process.exitCode 收尾', () => {
      // 空集防线：判据本身失效（require 图解析退化）时这一段会变成恒真。
      assert.ok(electronReachableSoftExit.reachableCount >= 40,
        `只判定出 ${electronReachableSoftExit.reachableCount} 个 electron 可达的测试，`
        + 'require 图解析已退化，本段会变成恒真断言');
      assert.deepStrictEqual(electronReachableSoftExit.list, [],
        '这些测试能在 Electron 主进程里跑，却只写了 process.exitCode —— 主进程不会因此退出，'
        + `调用方只能等超时：\n    ${electronReachableSoftExit.list.join('\n    ')}`);
    });

    check('E2 计数型测试必须检查"是否所有用例都跑了"，不能只打印 N/M', () => {
      const src = fs.readFileSync(path.join(root, 'test', 'v67-j21-training-admission-entity.js'), 'utf-8');
      // 守能力不守数字：打印的总数 M 取自源码本身（J21 用例数会增长，Z1 D1 加了第 10 项），
      // 要求同一个 M 被 `passed !== M` 检查——少跑一项就必须红。
      const printed = src.match(/\$\{passed\}\/(\d+) passed/);
      assert.ok(printed, '找不到 J21 的「N/M passed」汇总行，本段会变成恒真');
      assert.ok(new RegExp(`passed !== ${printed[1]}\\b`).test(src),
        `只打印 N/${printed[1]} 而不检查 N，等于允许"少跑几项也算过"`);
      assert.ok(/process\.exitCode = 1/.test(src), '发现少跑用例时没有落非零退出码');
    });

    // ── F 段 · J80：解包入口只能有一份 ────────────────────────────────────────
    check('F1 全仓库只有一份 gwUnwrap 实现', () => {
      const hits = [];
      const walk = (d) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, entry.name);
          if (entry.isDirectory()) { walk(p); continue; }
          if (!entry.name.endsWith('.js')) continue;
          const src = fs.readFileSync(p, 'utf-8');
          if (/function gwUnwrap\s*\(/.test(src)) hits.push(path.relative(root, p));
        }
      };
      walk(path.join(root, 'src', 'renderer'));
      assert.deepStrictEqual(hits, ['src\\renderer\\app.js'].map(x => x.split('\\').join(path.sep)),
        `gwUnwrap 有多份定义：${hits.join(', ')}——后加载的会静默覆盖前者，且谁也看不出来`);
    });

    check('F2 唯一实现必须同时兑现两种既有契约（带 fallback / 不带 fallback）', () => {
      const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf-8');
      const at = src.indexOf('function gwUnwrap(result, fallback)');
      assert.ok(at > 0, '找不到 gwUnwrap 实现');
      const body = src.slice(at, src.indexOf('\n}', at));
      // 用真实现跑一遍，不靠读代码判断
      // eslint-disable-next-line no-new-func
      const fn = new Function(`${src.slice(at, src.indexOf('\n}', at) + 2)}; return gwUnwrap;`)();
      assert.deepStrictEqual(fn({ ok: false, errorMsg: 'x' }, []), [],
        '带 fallback 时失败没有返回调用方给的降级值——.length / .map 会当场抛 TypeError');
      assert.deepStrictEqual(fn({ ok: false }, {}), {}, '带 fallback（对象）时失败没有返回降级值');
      assert.strictEqual(fn({ ok: false }), null, '不带 fallback 时失败必须回 null（既有 3 处调用点靠它）');
      assert.strictEqual(fn({ ok: true }), true, '不带 fallback 且无 data 的成功必须回 true（老调用方靠它判成败）');
      assert.strictEqual(fn({ ok: true, data: 7 }, []), 7, '成功时必须返回 data');
      assert.ok(/arguments\.length/.test(body), '没有按实参个数区分两种契约，而是靠猜');
    });

    console.log(`[TC67-J71-J80-BACKUP-RESTORE] 通过 ${passed.length} 项`);
    passed.forEach((n) => console.log(`  ✓ ${n}`));
    if (failed.length) {
      console.error(`[TC67-J71-J80-BACKUP-RESTORE] 失败 ${failed.length} 项`);
      failed.forEach((m) => console.error(`  ✗ ${m}`));
    }
  } catch (e) {
    console.error('[TC67-J71-J80-BACKUP-RESTORE] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase(); } catch (e) { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(failed.length ? 1 : 0);
  }
});
