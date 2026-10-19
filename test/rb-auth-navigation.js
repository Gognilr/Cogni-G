'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const migration = require(path.join(root, 'dist', 'main', 'db-migrations'));
const databaseModule = require(path.join(root, 'dist', 'main', 'database'));
const passwordPolicy = require(path.join(root, 'dist', 'main', 'utils', 'account-password-policy'));

function read(...parts) {
  return fs.readFileSync(path.join(root, ...parts), 'utf8');
}

function createV57UsersDb(file, role = 'admin') {
  databaseModule.initDatabase(file);
  const db = databaseModule.getDatabase();
  // v119/v118/v117 是新迁移 API：先按受控 reverse 校验空库可逆，再反演更早版本。
  // 真实永恒事实不允许 reverseV119 丢弃；本门此时尚未写规范读数。
  migration.reverseV119ForTest(db);
  migration.reverseV118ForTest(db);
  migration.reverseV117ForTest(db);
  // initDatabase 会迁到当前 head，所以要退回 v57 必须**从新到旧**逐包反演。
  // ⚠ 每新增一个迁移版本包，都要在这里加一条 VNN_REVERSE_SQL：只改 user_version
  // 不摘产物，会让 finalizeMigrationBaseline 重迁时撞上"table already exists"。
  db.exec(
    // V6.4：v88（D3 的语义枚举运行时守卫）在 v70 新增的那些列上建了触发器。
    // 反演必须**从新到旧**：先摘触发器再摘列，否则 DROP COLUMN 之后 SQLite 重解析 schema
    // 时会报 `no such column: NEW.quantity_kind`（本轮完整门就卡在这里）。
    // V6.8 v104 新增了指向 users 的外键。若先反演 v58 重建 users，SQLite 会把
    // 该外键改指向临时旧表；即使稍后重放 v104，IF NOT EXISTS 也不会修复旧表结构。
    // 在把 user_version 回退到 v57 前先移除 v104 产物，让基线重放创建正确外键。
    // V6.8 v105（映射忽略清单）同样有指向 users 的外键，须与 v104 一样先于 v58 反演移除。
    // V6.8 S3-2（S3-b）：v109 给 users 加了 account_kind 并写入系统账号行。反演 v58 会重建 users 表、丢掉该列，
    // 重放 v109 时那一行就会被当成「真人占用了系统账号用户名」——所以要和 v104 / v105 一样先于 v58 反演摘掉。
    migration.V109_REVERSE_SQL
    + migration.V105_REVERSE_SQL
    + migration.V104_REVERSE_SQL
    + migration.V88_REVERSE_SQL.map(sql => `${sql};`).join(' ')
    + migration.V75_REVERSE_SQL
    + migration.V74_REVERSE_SQL
    + migration.V72_REVERSE_SQL
    + migration.V71_REVERSE_SQL
    + migration.V70_REVERSE_SQL
    + migration.V69_REVERSE_SQL
    + migration.V68_REVERSE_SQL
    + migration.V67_REVERSE_SQL
    + migration.V66_REVERSE_SQL
    + migration.V65_REVERSE_SQL
    + migration.V64_REVERSE_SQL
    + migration.V63_REVERSE_SQL
    + migration.V62_REVERSE_SQL
    + migration.V61_REVERSE_SQL
    + migration.V60_REVERSE_SQL
    + migration.V59_REVERSE_SQL
    + migration.V58_REVERSE_SQL,
  );
  db.pragma('user_version = 57');
  db.prepare(
    'INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES(?,?,?,?,?)'
  ).run('rb-user', 'R-B User', 'hash', role, 1);
  return db;
}

function testPasswordPolicy() {
  const validate = passwordPolicy.validateAccountPassword;
  for (const weak of [null, '', 'Abc1234', 'abcdefgh', 'ABCDEFGH1', 'Abcdefgh']) {
    const result = validate(weak);
    assert.strictEqual(result.valid, false, `应拒绝弱密码 ${String(weak)}`);
    assert.strictEqual(result.message, passwordPolicy.ACCOUNT_PASSWORD_POLICY_MESSAGE);
  }
  for (const strong of ['Abc12345', 'Aa000000', 'Safe-密码9']) {
    assert.deepStrictEqual(validate(strong), { valid: true });
  }

  const auth = read('src', 'main', 'ipc', 'auth.ts');
  assert.strictEqual((auth.match(/passwordPolicyError\(/g) || []).length, 5,
    '应为一个定义 + 四个账户写入口统一调用 passwordPolicyError');
  assert(!/params\.password\.length\s*<|newPassword\.length\s*</.test(auth),
    'auth.ts 不得残留各入口自建长度规则');

  const html = read('src', 'renderer', 'index.html');
  const app = read('src', 'renderer', 'app.js');
  const settings = read('src', 'renderer', 'pages', 'page-settings.js');
  const policyText = '密码至少8位，且必须包含大写字母、小写字母和数字';
  assert(html.includes(`data-i18n-ph="${policyText}"`));
  assert(app.includes(`t('${policyText}')`));
  assert.strictEqual((settings.match(new RegExp(policyText, 'g')) || []).length, 2);
}

function testRoleMigration(workspace) {
  const happyFile = path.join(workspace, 'happy.db');
  const happy = createV57UsersDb(happyFile);
  migration.finalizeMigrationBaseline(happy);
  assert.strictEqual(happy.pragma('user_version', { simple: true }), migration.LATEST_MIGRATION_VERSION);
  assert.match(
    happy.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql,
    /CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'operator'\s*\)\s*\)/i
  );
  assert.strictEqual(happy.prepare("SELECT username FROM users WHERE id=1").get().username, 'rb-user');
  assert.throws(
    () => happy.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('bad','Bad','x','auditor')").run(),
    /CHECK constraint failed/
  );
  assert.throws(() => happy.prepare("UPDATE users SET role='auditor' WHERE id=1").run(), /CHECK constraint failed/);

  happy.exec(migration.V59_REVERSE_SQL + migration.V58_REVERSE_SQL);
  happy.pragma('user_version = 57');
  assert.doesNotMatch(
    happy.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql,
    /CHECK\s*\(\s*role\s+IN/i
  );
  assert.strictEqual(happy.prepare("SELECT username FROM users WHERE id=1").get().username, 'rb-user');
  happy.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('legacy','Legacy','x','auditor')").run();
  databaseModule.closeDatabase();

  const invalidFile = path.join(workspace, 'invalid.db');
  const invalid = createV57UsersDb(invalidFile, 'auditor');
  assert.throws(() => migration.finalizeMigrationBaseline(invalid), /非法存量值/);
  assert.strictEqual(invalid.pragma('user_version', { simple: true }), 57, '失败时版本不得前进');
  assert.strictEqual(invalid.prepare("SELECT role FROM users WHERE username='rb-user'").get().role, 'auditor');
  assert.doesNotMatch(
    invalid.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql,
    /CHECK\s*\(\s*role\s+IN/i,
    '失败包必须完整回滚原 schema'
  );
  databaseModule.closeDatabase();
}

function testNavigationAndViewport() {
  const html = read('src', 'renderer', 'index.html');
  const app = read('src', 'renderer', 'app.js');
  const css = read('src', 'renderer', 'styles.css');
  const main = read('src', 'main', 'index.ts');
  const i18n = read('src', 'renderer', 'i18n.js');

  const navItems = html.match(/<div class="nav-item[^>]+>/g) || [];
  // V6.8 S5-3：配置修改记录并入审计日志、撤出导航，侧栏由 15 项降为 14 项（驾驶舱 + 13 个业务入口）
  assert(navItems.length >= 14);
  for (const item of navItems) {
    assert(/\srole="link"/.test(item), `导航缺 role=link: ${item}`);
    assert(/\stabindex="0"/.test(item), `导航缺 tabindex=0: ${item}`);
  }
  assert(/event\.key !== 'Enter' && event\.key !== ' '/.test(app), '导航必须支持 Enter/Space');
  assert(/setNavItemVisibility\(item,\s*roleVisible && sandboxVisible && isNavItemProfileVisible\(item\)\)/.test(app));
  assert(/setNavItemVisibility\(el,\s*isPageAllowedForCurrentRole\(page\)\)/.test(app));
  assert(/item\.setAttribute\('tabindex', visible \? '0' : '-1'\)/.test(app));
  assert(/item\.setAttribute\('aria-current', 'page'\)/.test(app));
  assert(/\.nav-item:focus-visible/.test(css), '导航应有键盘焦点可视样式');
  assert(/data-i18n-aria-label/.test(i18n), 'ARIA 标签必须随中英文切换');

  const minWidth = Number(main.match(/minWidth:\s*(\d+)/)[1]);
  const minHeight = Number(main.match(/minHeight:\s*(\d+)/)[1]);
  assert(minWidth <= 900 && minHeight <= 500,
    `1366×768/150% 的约 911×512 DIP 工作区应可容纳窗口下限，实际 ${minWidth}×${minHeight}`);
}

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');

app.whenReady().then(() => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-rb-'));
  try {
    testPasswordPolicy();
    testRoleMigration(workspace);
    testNavigationAndViewport();
    console.log('R-B auth, role constraint, navigation and viewport tests passed');
  } finally {
    try {
      fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      // Windows 上 Electron 退出前偶发仍持有 SQLite 目录句柄；目录只含本专项临时库，
      // 由系统临时目录回收，不能让清理时序覆盖测试结论。
      console.warn(`[R-B] 临时目录将在进程退出后由系统回收：${error.message}`);
    }
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
