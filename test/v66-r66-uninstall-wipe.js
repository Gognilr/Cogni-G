'use strict';
/**
 * TC66-R66-UNINSTALL-WIPE · 卸载时可选清除用户数据
 *
 * 守的是**能力**，不是实现细节：
 *   ① 卸载脚本真的被接进了两个包的构建配置（不接就等于没做）；
 *   ② 删除动作**默认关**，只有显式选择才发生（本脚本被正式发布包共用，删除不可撤销）；
 *   ③ 数据目录**不在默认位置时也删得到**（V6.4 A2 允许重定向；只删默认目录会让用户
 *      以为清干净了而真实数据原封不动——比不删更糟）；
 *   ④ 应用侧确实在写卸载器要读的那份路径提示，且写在 A2 重定向**之后**。
 *
 * 另有两条**防复发**断言，各自对应一次实测踩坑（见断言里的理由），不是凑数：
 *   ⑤ 不得使用 TextFunc.nsh 的宏（模板没 include，用了整包构建失败）；
 *   ⑥ 卸载器变量必须圈在 BUILD_UNINSTALLER 内（否则安装器那一遍报 warning 6001，
 *      而 electron-builder 把 NSIS warning 当 error）。
 *
 * NSIS 脚本没法在本进程里"执行"，所以本门是静态断言 + 应用侧行为测试。
 * 真正的"删 / 不删"两条分支由 `scratchpad/uninstall-test.sh` 驱动真实安装器实测，
 * 收据记在 V6.6 list.md 的 R66 完成记录里。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const NSH_REL = 'build/installer.nsh';

function run() {
  let passed = 0;
  const fail = [];
  const check = (name, fn) => {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { fail.push(`${name} → ${e.message}`); console.log(`  ✗ ${name}：${e.message}`); }
  };

  const nshPath = path.join(REPO, NSH_REL);
  const nsh = fs.existsSync(nshPath) ? fs.readFileSync(nshPath, 'utf8') : '';
  /**
   * 剥掉 NSIS 注释（`;` 起到行尾）后的代码。
   *
   * ⚠ 「不得使用某写法」这类探针**必须打在剥注释之后的文本上**。本文件的注释里就写着
   * 「不能用 ${un.TrimNewLines}」——那行是这个坑的唯一线索，必须留着；直接全文正则会
   * 把这条说明本身当成违规命中，探针从此恒红（第一版就是这么红的）。同 V6.6 R60 的教训。
   */
  const nshCode = nsh.split(/\r?\n/).map(line => line.replace(/;.*$/, '')).join('\n');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));

  // ── ① 接进链 ──────────────────────────────────────────────────────────────
  check('R66-A① 卸载脚本存在且被 package.json 的 nsis.include 引用', () => {
    assert.ok(nsh.length > 0, `${NSH_REL} 不存在`);
    const include = pkg.build && pkg.build.nsis && pkg.build.nsis.include;
    assert.strictEqual(include, NSH_REL,
      `package.json build.nsis.include 必须是 ${NSH_REL}，实得 ${JSON.stringify(include)}；不接进配置就等于这个脚本没生效`);
  });

  check('R66-A② 功能测试包与正式包都继承同一份 nsis 配置', () => {
    const fieldtest = fs.readFileSync(path.join(REPO, 'scripts/electron-builder-fieldtest.cjs'), 'utf8');
    assert.ok(/\.\.\.packageJson\.build\b/.test(fieldtest),
      '功能测试包配置必须展开 packageJson.build，否则 nsis.include 只对正式包生效');
    // 正式包走两步：builder-release.cjs 把 packageJson.build 展开成 baseBuild，
    // release-config.js 再把 baseBuild 展开进最终配置。断在真正承载继承的那两处。
    const relEntry = fs.readFileSync(path.join(REPO, 'scripts/electron-builder-release.cjs'), 'utf8');
    assert.ok(/\.\.\.packageJson\.build\b/.test(relEntry),
      'electron-builder-release.cjs 必须展开 packageJson.build，否则 nsis.include 到不了正式包');
    const relCfg = fs.readFileSync(path.join(REPO, 'scripts/electron-release-config.js'), 'utf8');
    assert.ok(/\.\.\.baseBuild\b/.test(relCfg),
      'electron-release-config.js 返回的配置必须展开 baseBuild');
  });

  check('R66-A③ 两个 electron-builder 钩子都已定义', () => {
    for (const macro of ['customUnWelcomePage', 'customUnInstall', 'customUnInit']) {
      assert.ok(new RegExp(`!macro\\s+${macro}\\b`).test(nsh), `缺少 !macro ${macro}`);
    }
  });

  // ── ② 默认不删 ────────────────────────────────────────────────────────────
  check('R66-B① 复选框默认未勾选', () => {
    assert.ok(/\$\{NSD_SetState\}\s+\$GzcWipeCheckbox\s+\$\{BST_UNCHECKED\}/.test(nsh),
      '必须显式把复选框初始化为 BST_UNCHECKED');
    assert.ok(!/\$\{NSD_SetState\}\s+\$GzcWipeCheckbox\s+\$\{BST_CHECKED\}/.test(nsh),
      '复选框不得默认勾选——本脚本被正式发布包共用，删除不可撤销');
  });

  check('R66-B② 静默卸载默认保留数据（选择位显式初始化为 "0"）', () => {
    const unInit = nsh.slice(nsh.indexOf('!macro customUnInit'));
    assert.ok(/StrCpy\s+\$GzcWipeChoice\s+"0"/.test(unInit.slice(0, unInit.indexOf('!macroend'))),
      'customUnInit 必须把 $GzcWipeChoice 显式置 "0"；靠"空串恰好不等于 1"是脆的');
  });

  check('Q232 覆盖升级不可沿用清数据意图，环境变量仅限独立静默卸载', () => {
    const init = nshCode.split('!macro customUnInit')[1].split('!macroend')[0];
    const wipe = nshCode.split('!macro customUnInstall')[1].split('!macroend')[0];
    assert.match(init, /\$\{if\}\s+\$\{Silent\}\s+\$\{andifnot\}\s+\$\{isUpdated\}\s+ReadEnvStr\s+\$R9\s+"COGNIG_UNINSTALL_DELETE_DATA"/i);
    assert.match(wipe, /\$\{if\}\s+\$GzcWipeChoice\s+==\s+"1"\s+\$\{andifnot\}\s+\$\{isUpdated\}/i);
    assert.match(wipe, /\$\{andif\}\s+\$R4\s+!=\s+""/i, '无法确定当前用户目录时不得清理重定向目录');
  });

  check('R66-B③ 所有删除动作都被"用户确实选了"这一条件包住', () => {
    const body = nsh.slice(nsh.indexOf('!macro customUnInstall'));
    const macroBody = body.slice(0, body.indexOf('!macroend'));
    assert.ok(/\$\{if\}\s+\$GzcWipeChoice\s+==\s+"1"/.test(macroBody),
      '删除段必须以 $GzcWipeChoice == "1" 为前置条件');
    const guardAt = macroBody.search(/\$\{if\}\s+\$GzcWipeChoice\s+==\s+"1"/);
    const firstRm = macroBody.search(/RMDir\s+\/r/);
    assert.ok(firstRm > guardAt,
      `第一处 RMDir /r（偏移 ${firstRm}）必须出现在条件判断（偏移 ${guardAt}）之后`);
  });

  // ── ③ A2 重定向覆盖 ───────────────────────────────────────────────────────
  const HINT = 'uninstall-data-dir.txt';
  check(`R66-C① 卸载器读取 ${HINT} 以覆盖被重定向的数据目录`, () => {
    assert.ok(nsh.includes(HINT), `卸载脚本必须读取 ${HINT}`);
    assert.ok(/RMDir\s+\/r\s+"\$R0"/.test(nsh),
      '必须对提示文件解析出的路径执行删除，否则 A2 重定向后的真实数据不会被清理');
    assert.ok(/\$R0\s+!=\s+""/.test(nsh), '提示文件为空时必须跳过，避免把空路径当目标');
    assert.match(nshCode, /FileReadUTF16LE\s+\$R1\s+\$R0/, '中文路径须按 UTF-16LE 读取');
    assert.match(nshCode, /\$R0\s+!=\s+"\$R3"[\s\S]*?\$R0\s+!=\s+"\$R4"[\s\S]*?\$R0\\chemical-decision\.db"[\s\S]*?RMDir\s+\/r\s+"\$R0"/,
      '重定向目录的删除须排除盘符根与用户主目录，并确认工智策主库存在');
  });

  check('R66-C② 提示文件名在应用侧与卸载脚本里是同一个字面量', () => {
    const dl = fs.readFileSync(path.join(REPO, 'src/main/data-location.ts'), 'utf8');
    const m = dl.match(/UNINSTALL_DATA_DIR_HINT_FILE\s*=\s*'([^']+)'/);
    assert.ok(m, 'data-location.ts 必须导出 UNINSTALL_DATA_DIR_HINT_FILE');
    assert.strictEqual(m[1], HINT, `应用写的是 ${m[1]}，卸载器读的是 ${HINT}，对不上就永远读不到`);
  });

  check('R66-C③ 改名前的旧 userData 目录也在清理范围内', () => {
    assert.ok(/\$\{APP_PACKAGE_NAME\}/.test(nsh),
      'A1 改名前的旧目录（$APPDATA\\${APP_PACKAGE_NAME}）搬迁后常有残留，清数据时应一并收走');
  });

  // ── ④ 应用侧确实在写，且写在 A2 之后 ──────────────────────────────────────
  check('R66-D① 提示文件写入发生在 A2 重定向解析之后', () => {
    const idx = fs.readFileSync(path.join(REPO, 'src/main/index.ts'), 'utf8');
    const resolveAt = idx.indexOf('applyConfiguredDataDirAtStartup()');
    const writeAt = idx.indexOf('writeUninstallDataDirHint(');
    assert.ok(resolveAt > 0, 'index.ts 未调用 applyConfiguredDataDirAtStartup');
    assert.ok(writeAt > 0, 'index.ts 未调用 writeUninstallDataDirHint');
    assert.ok(writeAt > resolveAt,
      '必须在重定向解析之后写；之前写会把默认目录当成数据目录记下来，卸载时删错地方');
  });

  check('R66-D② writeUninstallDataDirHint 写出的是绝对路径且可被读回', () => {
    const { writeUninstallDataDirHint, UNINSTALL_DATA_DIR_HINT_FILE } =
      require(path.join(REPO, 'dist/main/data-location.js'));
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'r66-'));
    const defaultDir = path.join(base, 'default');
    const dataDir = path.join(base, '工智策数据');
    fs.mkdirSync(dataDir, { recursive: true });
    writeUninstallDataDirHint(defaultDir, dataDir);
    const hint = path.join(defaultDir, UNINSTALL_DATA_DIR_HINT_FILE);
    const raw = fs.readFileSync(hint);
    assert.deepStrictEqual([...raw.subarray(0, 2)], [0xff, 0xfe], '卸载器要求 UTF-16LE BOM');
    const written = raw.subarray(2).toString('utf16le');
    assert.strictEqual(written, path.resolve(dataDir), '中文路径须可完整解码');
    assert.ok(!/[\r\n]/.test(written), '不得带换行——卸载器按整行读，多一个换行就会拼出不存在的路径');
    // 幂等：配置改过之后重写必须覆盖成新路径，不能追加
    const moved = path.join(base, 'moved');
    fs.mkdirSync(moved, { recursive: true });
    writeUninstallDataDirHint(defaultDir, moved);
    assert.strictEqual(fs.readFileSync(hint, 'utf16le'),
      '\uFEFF' + path.resolve(moved), '重写必须覆盖，否则卸载器读到的是旧路径');
    fs.rmSync(base, { recursive: true, force: true });
  });

  check('R66-D③ 写入失败不得抛错（卸载体验不能拦住启动）', () => {
    const { writeUninstallDataDirHint } = require(path.join(REPO, 'dist/main/data-location.js'));
    // 用一个「同名文件占住目录位置」的路径，mkdirSync 必失败
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'r66x-'));
    const blocker = path.join(base, 'blocked');
    fs.writeFileSync(blocker, 'not a directory');
    assert.doesNotThrow(() => writeUninstallDataDirHint(blocker, base),
      '写提示文件失败必须被吞掉——它只是卸载体验，不能让应用起不来');
    fs.rmSync(base, { recursive: true, force: true });
  });

  // ── ⑤⑥ 防复发（各对应一次实测构建失败）────────────────────────────────────
  check('R66-E① 不得使用 TextFunc.nsh 的宏', () => {
    assert.ok(!/\$\{un\.TrimNewLines\}|\$\{TrimNewLines\}/.test(nshCode),
      'electron-builder 的 NSIS 模板没有 !include TextFunc.nsh，用它的宏会让整包构建在 makensis 阶段失败（2026-09-11 实测）');
  });

  check('R66-E② 卸载器变量必须圈在 BUILD_UNINSTALLER 内', () => {
    const varAt = nsh.indexOf('Var GzcWipeChoice');
    const ifdefAt = nsh.indexOf('!ifdef BUILD_UNINSTALLER');
    assert.ok(ifdefAt >= 0 && ifdefAt < varAt,
      '安装器那一遍不插入 un* 宏，变量会触发 NSIS warning 6001，而 electron-builder 把 warning 当 error（2026-09-11 实测）');
    const endif = nsh.indexOf('!endif', varAt);
    assert.ok(endif > varAt, 'BUILD_UNINSTALLER 条件块必须闭合');
  });

  check('R66-E③ 页面函数定义在宏体内（本文件被 include 在 MUI2 之前）', () => {
    const macroAt = nsh.indexOf('!macro customUnWelcomePage');
    const fnAt = nsh.indexOf('Function un.GzcWipePageCreate');
    const macroEnd = nsh.indexOf('!macroend', macroAt);
    assert.ok(macroAt >= 0 && fnAt > macroAt && fnAt < macroEnd,
      '文件作用域的 Function 会在 include 当时解析，那时 nsDialogs/MUI 宏还不存在，makensis 直接报错（2026-09-11 实测）');
  });

  console.log(`\nTC66-R66-UNINSTALL-WIPE：${passed} 通过 / ${fail.length} 失败`);
  if (fail.length > 0) { fail.forEach(f => console.log(`  - ${f}`)); }
  return { passed, failed: fail.length };
}

if (require.main === module) {
  const r = run();
  process.exit(r.failed > 0 ? 1 : 0);
}
module.exports = { run };
