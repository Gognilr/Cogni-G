'use strict';
/**
 * TC64-AUMID —— V6.4 A1：Windows AUMID + 产品身份统一 + userData 一次性迁移
 *
 * 静态部分：`setAppUserModelId` 必须存在、参数必须与 `package.json` 的 `build.appId` **同源**
 * （不是"字符串恰好相等"——两处硬编码迟早对不上，所以断言源码里不得出现该 ID 的字面量）。
 * 迁移部分：三种真实场景各跑一次（旧有新无 / 两者都在 / 全新安装），用真实文件系统，
 * 不用桩——搬家这件事错一次就是"数据全没了"，形状断言证明不了它。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const indexSrc = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
  const identitySrc = fs.readFileSync(path.join(root, 'src', 'main', 'product-identity.ts'), 'utf8');
  const identity = require(path.join(root, 'dist', 'main', 'product-identity'));

  // ── 产品身份 ────────────────────────────────────────────────────────────
  check('package.json 有顶层 productName', () => {
    assert.strictEqual(pkg.productName, '工智策',
      '缺 productName 时开发态 app.getName() 用的是英文包名，userData 目录与安装态不一致');
  });

  check('主进程调用了 setAppUserModelId', () => {
    assert.ok(/app\.setAppUserModelId\(/.test(indexSrc),
      '不设置 AppUserModelID 时 Windows 会把窗口归到 electron.exe，任务栏图标与固定行为都错');
  });

  check('AUMID 与 build.appId 单一来源（源码里不得再写一遍该 ID）', () => {
    const appId = pkg.build && pkg.build.appId;
    assert.ok(appId, 'package.json 必须有 build.appId');
    assert.ok(!indexSrc.includes(appId), `index.ts 不得硬编码 appId 字面量 ${appId}`);
    assert.ok(!identitySrc.includes(appId), `product-identity.ts 不得硬编码 appId 字面量 ${appId}`);
    assert.strictEqual(identity.resolveAppUserModelId(), appId, '运行时解析出的 AUMID 必须等于 build.appId');
  });

  // ── R38：打包态读不到 build.appId ──────────────────────────────────────
  // electron-builder 把 package.json 写进 asar 时会**无条件剥离 build 键**（见
  // node_modules/app-builder-lib/out/fileTransformer.js 的 cleanupPackageJson /
  // ignoredPackageMetadataProperties），开发态读不出这个问题——package.json 在源码树上
  // 从没被剥过。这里不重新发明一份剥离逻辑去测——那样"测试"只是在跟自己的理解对话，
  // 而是**直接调用 electron-builder 真实安装的那份 fileTransformer**，喂真实的
  // package.json + 真实的 build.extraMetadata，产出一份"打包态会长成什么样"的忠实模拟，
  // 再把它丢给被测的 resolveAppUserModelIdFromPackageJson()——离线、不用真的打一次包
  // （一次现场功能测试包要 5-8 分钟），但抓的是同一段第三方剥离代码。
  check('build.extraMetadata.appId 与 build.appId 未漂移', () => {
    const appId = pkg.build && pkg.build.appId;
    const extraMetadata = pkg.build && pkg.build.extraMetadata;
    assert.ok(appId, 'package.json 必须有 build.appId');
    assert.ok(extraMetadata && typeof extraMetadata === 'object', 'package.json 必须有 build.extraMetadata');
    assert.strictEqual(extraMetadata.appId, appId,
      'build.extraMetadata.appId 必须与 build.appId 一致——这是唯一允许存在的第二处字面量，'
      + '一旦漂移就是"打包态任务栏图标又归错应用"这个故障的重现');
  });

  await checkAsync('打包态模拟：electron-builder 真实剥离 build 后仍能解出 AUMID', async () => {
    // eslint-disable-next-line global-require
    const { createTransformer } = require(path.join(root, 'node_modules', 'app-builder-lib', 'out', 'fileTransformer.js'));
    const transform = createTransformer(root, {}, pkg.build && pkg.build.extraMetadata);
    const transformed = await transform(path.join(root, 'package.json'));
    assert.ok(typeof transformed === 'string' && transformed.length > 0,
      'electron-builder 的 fileTransformer 未返回改写后的 package.json——'
      + '说明它认为没有需要剥离/注入的内容，与实际打包行为不符');
    const packaged = JSON.parse(transformed);
    assert.ok(!('build' in packaged),
      '模拟结果里仍有 build 键，说明这次用的 electron-builder 版本不再无条件剥离 build——'
      + 'R38 的根因假设需要重新核实，而不是直接认为已修复');
    assert.strictEqual(packaged.appId, pkg.build.appId,
      '打包态 package.json 顶格 appId 必须等于开发态 build.appId');
    assert.strictEqual(
      identity.resolveAppUserModelIdFromPackageJson(packaged),
      pkg.build.appId,
      'resolveAppUserModelIdFromPackageJson() 对着"剥过 build 的打包态 package.json"跑，'
      + '必须仍能解出正确 AUMID——把这处改回只读 build.appId，或者去掉 package.json 里的 '
      + 'extraMetadata，这条必须变红',
    );
  });

  check('AUMID 设置发生在窗口创建之前', () => {
    const aumidAt = indexSrc.indexOf('app.setAppUserModelId(');
    const windowAt = indexSrc.indexOf('new BrowserWindow(');
    assert.ok(aumidAt > 0 && windowAt > 0, '未找到关键调用');
    assert.ok(aumidAt < windowAt, 'setAppUserModelId 必须在任何窗口创建之前，否则该窗口仍归错应用');
  });

  check('userData 搬迁发生在任何 userData 消费者之前', () => {
    const migrateAt = indexSrc.indexOf('migrateLegacyUserDataDir()');
    const windowStateAt = indexSrc.indexOf("path.join(app.getPath('userData'), 'window-state.json')");
    // 注意：`applySandboxRedirectAtStartup` 在文件顶部的 import 行也会出现一次，
    // 用 indexOf 会命中 import 而不是真正的调用点，那样断言就名不副实了。
    const sandboxAt = indexSrc.indexOf('  applySandboxRedirectAtStartup();');
    assert.ok(migrateAt > 0, '未找到搬迁调用');
    assert.ok(migrateAt < windowStateAt, '搬迁必须早于 WINDOW_STATE_FILE 解析');
    assert.ok(sandboxAt > 0, '未找到沙箱重定向调用点');
    assert.ok(migrateAt < sandboxAt, '搬迁必须早于沙箱重定向');
  });

  // ── 迁移三场景：真实文件系统 ────────────────────────────────────────────
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-a1-'));
  const originalAppData = app.getPath('appData');
  const originalUserData = app.getPath('userData');

  function scenario(name, setup) {
    const dir = fs.mkdtempSync(path.join(sandbox, name + '-'));
    const appData = path.join(dir, 'AppData');
    const legacy = path.join(appData, identity.LEGACY_USER_DATA_DIR_NAME);
    const target = path.join(appData, '工智策');
    fs.mkdirSync(appData, { recursive: true });
    setup({ legacy, target });
    app.setPath('appData', appData);
    app.setPath('userData', target);
    try { return { result: identity.migrateLegacyUserDataDir(), legacy, target }; }
    finally {
      app.setPath('appData', originalAppData);
      app.setPath('userData', originalUserData);
    }
  }

  // ── A1-F：夹具前提必须是**真机会出现的那个** ────────────────────────────
  // 原场景一是「旧目录有库、新目录**不存在**」——该前提在真机上永不成立：Electron 在
  // 主模块被求值之前就把 userData 建好了。夹具替实现造了一个现实产生不出来的前提，
  // 于是门一直绿、而整体搬迁那条路一次都没跑过。先把这个前提本身钉死。
  check('A1-F 前提：Electron 在主模块求值前就已建好 userData（原场景一的前提在真机不成立）', () => {
    assert.ok(fs.existsSync(originalUserData),
      '本条若失败说明 Electron 行为变了，A1-F 的判据（以主库文件为准而非目录是否存在）需重新评估');
  });

  check('场景一 目标目录已被预建但无主库、旧目录有数据 → 必须完成搬迁（A1-F 真实场景）', () => {
    const { result, legacy, target } = scenario('target-prebuilt', ({ legacy, target }) => {
      fs.mkdirSync(legacy, { recursive: true });
      // Electron 预建：目录已在，且带一个它自己的脚手架文件。
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'lockfile'), '');
      fs.writeFileSync(path.join(legacy, 'chemical-decision.db'), 'SQLite format 3 TC64');
      fs.mkdirSync(path.join(legacy, 'ml', 'models'), { recursive: true });
      fs.writeFileSync(path.join(legacy, 'ml', 'models', 'keep.json'), '{"tc64":true}');
      fs.mkdirSync(path.join(legacy, 'db-snapshots'), { recursive: true });
      fs.writeFileSync(path.join(legacy, 'db-snapshots', 'snapshot-1.db'), 'SNAP');
      fs.writeFileSync(path.join(legacy, 'backup-trust-anchor.v1.enc'), 'ANCHOR');
    });
    assert.strictEqual(result.migrated, true,
      `目标目录被预建时必须照常搬迁，实际 reason=${result.reason}——`
      + '以"目录是否存在"判断是否已迁过，等于让搬迁永不发生');
    assert.strictEqual(fs.readFileSync(path.join(target, 'chemical-decision.db'), 'utf8').slice(-4), 'TC64',
      '库内容必须原样搬过去，不能是新建的空文件');
    // 只验主库会让"只搬 db"的实现也过——下面这几样丢了同样不可再生。
    assert.ok(fs.existsSync(path.join(target, 'ml', 'models', 'keep.json')), 'ml/ 模型目录必须整体跟着走');
    assert.strictEqual(fs.readFileSync(path.join(target, 'db-snapshots', 'snapshot-1.db'), 'utf8'), 'SNAP',
      'db-snapshots/ 必须跟着走');
    assert.strictEqual(fs.readFileSync(path.join(target, 'backup-trust-anchor.v1.enc'), 'utf8'), 'ANCHOR',
      '备份信任锚必须跟着走——它是唯一能验证旧备份的东西');
    assert.ok(!fs.existsSync(legacy), '搬空后旧目录应被清掉，避免下次启动重复走搬迁分支');
  });

  check('场景一之二 非白名单脚手架留在目标且不伪装成应用数据冲突', () => {
    const { result, target } = scenario('collide', ({ legacy, target }) => {
      fs.mkdirSync(legacy, { recursive: true });
      fs.writeFileSync(path.join(legacy, 'chemical-decision.db'), 'DB');
      fs.writeFileSync(path.join(legacy, 'lockfile'), 'LEGACY-LOCK');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'lockfile'), 'ELECTRON-LOCK');
    });
    assert.strictEqual(result.migrated, true, '同名脚手架不得让整次搬迁失败');
    assert.deepStrictEqual(result.skipped, [],
      'Chromium 非白名单脚手架不参与应用数据搬迁，也不得伪装成 skipped 冲突');
    assert.strictEqual(fs.readFileSync(path.join(target, 'lockfile'), 'utf8'), 'ELECTRON-LOCK',
      '目标现存项不得被旧目录覆盖——lockfile 正被本进程占用，抢它只会抛异常');
    assert.strictEqual(fs.readFileSync(path.join(target, 'chemical-decision.db'), 'utf8'), 'DB',
      '跳过同名项不能连累真正要搬的东西');
  });

  check('场景二 目标目录已有主库 → 不动旧目录、按新目录启动', () => {
    const { result, legacy, target } = scenario('both', ({ legacy, target }) => {
      fs.mkdirSync(legacy, { recursive: true });
      fs.writeFileSync(path.join(legacy, 'chemical-decision.db'), 'OLD');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'chemical-decision.db'), 'NEW');
    });
    assert.strictEqual(result.migrated, false);
    assert.strictEqual(result.reason, 'target_in_use');
    assert.strictEqual(fs.readFileSync(path.join(legacy, 'chemical-decision.db'), 'utf8'), 'OLD',
      '旧目录必须原样保留——合并两个库没有正确答案，不能替用户做主');
    assert.strictEqual(fs.readFileSync(path.join(target, 'chemical-decision.db'), 'utf8'), 'NEW',
      '新目录不得被旧目录覆盖');
  });

  // R64：搬完之后旧目录常因非白名单残留（Cache 等）而 rmdir 不掉，于是**每一次**启动都会
  // 再走一遍这个分支。它此前与"两个库并存"共用同一个 reason，现场日志因此连打 8 次
  // "新旧目录各自都有主库"——而旧目录里根本没有库，排障的人会去找那个不存在的第二个库。
  check('场景二之二 旧目录只剩非主库残留 → legacy_residue，不得谎称各自都有主库', () => {
    const { result, legacy, target } = scenario('residue', ({ legacy, target }) => {
      fs.mkdirSync(legacy, { recursive: true });
      fs.mkdirSync(path.join(legacy, 'Cache'), { recursive: true });          // 非白名单残留
      fs.writeFileSync(path.join(legacy, 'chemical-decision.db-wal'), 'ORPHAN-WAL');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'chemical-decision.db'), 'NEW');
    });
    assert.strictEqual(result.migrated, false, '已搬迁完成的稳定态不得再次搬迁');
    assert.strictEqual(result.reason, 'legacy_residue',
      `旧目录没有主库时不得报 target_in_use（会把排障引向一个不存在的库），实际 reason=${result.reason}`);
    assert.ok(fs.existsSync(path.join(legacy, 'chemical-decision.db-wal')), '残留必须原样保留，不得替用户清理');
    assert.strictEqual(fs.readFileSync(path.join(target, 'chemical-decision.db'), 'utf8'), 'NEW',
      '新目录不得被残留影响');
  });

  check('legacy_residue 在 index.ts 必须有独立日志分支且不复用"各自都有主库"措辞', () => {
    const residueAt = indexSrc.indexOf("migration.reason === 'legacy_residue'");
    assert.ok(residueAt > 0, 'index.ts 必须为 legacy_residue 单独分支——落回静默等于这条信息不存在');
    const branch = indexSrc.slice(residueAt, residueAt + 500);
    assert.ok(/log\.(info|warn)\(/.test(branch), 'legacy_residue 分支必须实际打日志');
    assert.ok(!/各自都有主库/.test(branch), 'legacy_residue 分支不得复用 target_in_use 的措辞');
  });

  check('场景三 全新安装（无旧目录）→ 无事可做且不报错', () => {
    const { result } = scenario('fresh', () => { /* 什么都不建 */ });
    assert.strictEqual(result.migrated, false);
    assert.strictEqual(result.reason, 'no_legacy_dir');
  });

  check('搬迁失败必须抛错而不是静默落空库', () => {
    assert.ok(/throw new UserDataMigrationError/.test(identitySrc),
      '失败路径必须抛错中止启动；静默继续会让用户看到"数据全没了"，而磁盘上其实一字未丢');
    assert.ok(/errorCode = 'USER_DATA_MIGRATION_FAILED'/.test(identitySrc), '错误须带可识别的 errorCode');
    assert.ok(!/catch\s*\{\s*\}/.test(identitySrc), '迁移模块不得有空 catch');
  });

  // ── R62：安装向导的默认目录不得回退到开发内部包名 ─────────────────────────
  // 现场看到的是 `C:\Program Files\chemical-process-decision-client`。根因在 electron-builder：
  // getWindowsInstallationDirName() 只有在 productFilename 匹配 /^[-_+0-9a-zA-Z .]+$/ 时才用它，
  // 中文产品名一律回退到 package.json 的 name。这里**调用它本人**来判，不重写一遍白名单——
  // 重写的那份只会跟我们自己的理解对话；上游改了语义要能被这道门看见。
  check('安装默认目录不得回退到 package.json 的内部包名', () => {
    const { getWindowsInstallationDirName } = require(path.join(root, 'node_modules', 'app-builder-lib', 'out', 'targets', 'targetUtil'));
    const { sanitizeFileName } = require(path.join(root, 'node_modules', 'builder-util', 'out', 'filename'));
    const exeName = pkg.build && pkg.build.win && pkg.build.win.executableName;
    assert.ok(exeName, 'build.win.executableName 必须显式设置：缺它时中文 productName 会让安装目录回退到内部包名');
    const productFilename = sanitizeFileName(exeName);
    const sanitizedName = sanitizeFileName(pkg.name);
    // isTryToUseProductName = !oneClick || isPerMachine；本仓库 oneClick:false，恒为 true。
    const dirName = getWindowsInstallationDirName({ productFilename, sanitizedName }, true);
    assert.notStrictEqual(dirName, sanitizedName,
      `安装目录仍会回退到内部包名 ${sanitizedName}——客户在安装向导里看到的就是这个字符串`);
    assert.strictEqual(dirName, productFilename, `安装目录应为 ${productFilename}，实得 ${dirName}`);
  });

  check('上游那条「executableName 优先」的语义仍然成立', () => {
    // 上一条复刻了 appInfo 的一处取值顺序，这里守住它：upstream 改写法时这道门要红，
    // 而不是让上一条继续用一个已经不成立的前提算出"通过"。
    const appInfoSrc = fs.readFileSync(path.join(root, 'node_modules', 'app-builder-lib', 'out', 'appInfo.js'), 'utf8');
    assert.ok(/this\.productFilename\s*=\s*executableName\s*!=\s*null\s*\?/.test(appInfoSrc),
      'electron-builder 的 productFilename 取值顺序已变，安装目录断言的前提需重新核对');
  });

  check('改可执行名不得动到数据目录名', () => {
    // userData 跟着 app.getName()（= productName）走，与 executableName 无关。这条防的是
    // "为了安装目录好看顺手把数据目录也搬了家"——那等于所有现装机的数据一次性消失。
    // 注意不能在这里断言 app.getName()：测试进程跑的是 `electron 脚本`，拿到的是 'Electron'，
    // 那个值不代表打包态行为，拿它当判据只会得到一条看起来很严格、其实没在测产品的断言。
    const exeName = pkg.build.win.executableName;
    const mainDir = path.join(root, 'src', 'main');
    const offenders = [];
    for (const f of fs.readdirSync(mainDir)) {
      if (!f.endsWith('.ts')) continue;
      const src = fs.readFileSync(path.join(mainDir, f), 'utf8');
      if (src.includes(`'${exeName}'`) || src.includes(`"${exeName}"`)) offenders.push(f);
    }
    assert.deepStrictEqual(offenders, [],
      `主进程不得把可执行名 ${exeName} 写进路径解析——数据目录只能跟 productName 走：${offenders.join('、')}`);
    assert.strictEqual(identity.LEGACY_USER_DATA_DIR_NAME, pkg.name,
      '旧数据目录名必须仍等于 package.json 的 name，否则老机器上的数据搬不过来');
  });

  // ── R61：启动期致命失败必须可自助取证 ────────────────────────────────────
  // 真实现场故障：全新装的现场包只弹一句"数据库初始化或迁移失败"，没有阶段、没有原文、
  // 没有日志路径；而日志目录名跟着 app.getName() 走（老版本是英文包名），按产品名去找
  // 的人一无所获。这几条守的是"拿到弹窗就能取到证据"，不是文案措辞。
  const startupFailure = require(path.join(root, 'dist', 'main', 'startup-failure'));
  const bootstrapSrc = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf8');
  const loggerMod = require(path.join(root, 'dist', 'main', 'logger'));

  check('失败弹窗正文必须同时给出阶段、错误原文与三个绝对路径', () => {
    const ud = path.join('D:', 'gzt-ud');
    const lf = path.join(ud, 'logs', 'app.log');
    const db = path.join(ud, 'chemical-decision.db');
    const text = startupFailure.describeStartupFailure(
      { stage: 'init_database', message: 'SQLITE_CORRUPT: database disk image is malformed' },
      { userDataDir: ud, logFile: lf, dbPath: db },
    );
    assert.ok(text.includes('SQLITE_CORRUPT: database disk image is malformed'),
      '错误原文必须原样出现——被裁掉的往往正是原因码');
    assert.ok(text.includes(lf), '必须显示日志文件绝对路径，现场才能取到后续证据');
    assert.ok(text.includes(db), '必须显示库文件绝对路径，才能判断是不是打开了另一份库');
    assert.ok(text.includes(ud), '必须显示数据目录');
    assert.ok(text.includes(startupFailure.STAGE_LABEL.init_database), '必须显示失败阶段的人话名称');
    assert.ok(text.includes('--user-data-dir'),
      '必须给出下一步可执行的自助判据——现场没有开发环境，只给结论等于把人堵死');
  });

  check('bootstrap 里出现的每个启动阶段都必须有人话标签', () => {
    const stages = new Set();
    const re = /stage(?:: StartupStage)?\s*=\s*'([a-z_]+)'/g;
    let m;
    while ((m = re.exec(bootstrapSrc)) !== null) stages.add(m[1]);
    assert.ok(stages.size >= 5, `未能从 bootstrap.ts 解析出阶段赋值（解析到 ${stages.size} 个），正则或实现已漂移`);
    for (const st of stages) {
      assert.ok(startupFailure.STAGE_LABEL[st],
        `阶段 ${st} 缺人话标签：现场会看到一个英文枚举值，等于没说`);
    }
  });

  check('两个致命出口都必须走可诊断弹窗，不得只丢一句结论', () => {
    const fatalBlocks = indexSrc.split(/\r?\n/).filter(l => /showErrorBox\(/.test(l));
    assert.strictEqual(fatalBlocks.length, 0,
      `index.ts 不得直接调 showErrorBox（会漏掉路径与阶段），应统一走 reportStartupFailure：${fatalBlocks.join(' | ')}`);
    assert.ok(/reportStartupFailure\('工智策启动失败'/.test(indexSrc), '数据库失败出口必须走 reportStartupFailure');
    assert.ok(/reportStartupFailure\('无法定位数据目录/.test(indexSrc), '数据目录失败出口必须走 reportStartupFailure');
    assert.ok(/getLastBootstrapFailure\(\)/.test(indexSrc), '必须取回失败阶段与原文，而不是自己编一句');
  });

  check('日志文件路径可被外部取到且是绝对路径', () => {
    assert.strictEqual(typeof loggerMod.getLogFilePath, 'function',
      'logger 必须暴露日志绝对路径：它把写日志的异常整个吞掉，"日志里没有"不等于"没写"');
    const lf = loggerMod.getLogFilePath();
    assert.ok(path.isAbsolute(lf), `日志路径必须是绝对路径，实得 ${lf}`);
    assert.ok(lf.endsWith(path.join('logs', 'app.log')), `日志路径形状异常：${lf}`);
  });

  fs.rmSync(sandbox, { recursive: true, force: true });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-AUMID：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
