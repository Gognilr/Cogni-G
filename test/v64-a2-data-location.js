'use strict';
/**
 * TC64-DATADIR —— V6.4 A2：数据目录可配置
 *
 * 本门守的核心不是"能不能配"，是**配错/盘掉线时会不会静默回落默认目录**。
 * 回落＝重新上演 A1-F 那场"我的数据全没了"，而且那次磁盘上数据还在、这次用户会以为真没了。
 * 所以每一条异常分支都必须断言**抛错**，而不是断言"返回了默认目录"。
 *
 * 另一条同等重要的性质是**写指针的时机**：必须"先搬完、搬成功才写"。反过来会留下
 * 「指针指新处、数据在旧处」的状态，下次启动直接撞中止分支，而用户无从知道数据在哪。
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

const DB = 'chemical-decision.db';

async function main() {
  const loc = require(path.join(root, 'dist', 'main', 'data-location'));
  const layout = require(path.join(root, 'dist', 'main', 'user-data-layout'));
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-a2-'));
  const originalUserData = app.getPath('userData');

  /** 造一个"默认 userData"目录，可选带指针文件；返回工具函数。 */
  function scene(name, setup) {
    const dir = fs.mkdtempSync(path.join(sandbox, name + '-'));
    const defaultDir = path.join(dir, 'default');
    fs.mkdirSync(defaultDir, { recursive: true });
    const ctx = { dir, defaultDir };
    setup(ctx);
    app.setPath('userData', defaultDir);
    try { return { ctx, run: () => loc.applyConfiguredDataDirAtStartup() }; }
    finally { /* setPath 还原放在各用例末尾统一做 */ }
  }
  function restore() { app.setPath('userData', originalUserData); }
  function writePointer(defaultDir, obj) {
    fs.writeFileSync(path.join(defaultDir, 'data-location.json'),
      typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf-8');
  }

  // ── ① 无指针 → 行为与现状一致 ──────────────────────────────────────────
  check('① 未配置数据目录 → 用默认目录，行为与现状一致', () => {
    const { ctx, run } = scene('none', () => { /* 不写指针 */ });
    try {
      const r = run();
      assert.strictEqual(r.reason, 'no_pointer');
      assert.strictEqual(path.resolve(r.dataDir), path.resolve(ctx.defaultDir));
      assert.strictEqual(path.resolve(app.getPath('userData')), path.resolve(ctx.defaultDir),
        '未配置时不应改动 userData');
    } finally { restore(); }
  });

  // ── ② 配置可用 → 重定向 ────────────────────────────────────────────────
  check('② 已配置且目标就绪 → userData 解析到该目录', () => {
    const { ctx, run } = scene('ok', (c) => {
      c.target = path.join(c.dir, 'D-data');
      fs.mkdirSync(c.target, { recursive: true });
      fs.writeFileSync(path.join(c.target, DB), 'DB');
      writePointer(c.defaultDir, { data_dir: c.target });
    });
    try {
      const r = run();
      assert.strictEqual(r.reason, 'redirected');
      assert.strictEqual(path.resolve(r.dataDir), path.resolve(ctx.target));
      assert.strictEqual(path.resolve(app.getPath('userData')), path.resolve(ctx.target),
        'setPath 未生效则后续 database/logger 仍会落到默认目录');
    } finally { restore(); }
  });

  // ── ③ 目标不可用 → 必须中止，**不得回落** ──────────────────────────────
  // 这是本门存在的理由。断言"抛错"而不是"返回默认目录"——回落会新建空库，
  // 用户看到的是数据全没了，而这次磁盘上确实没有。
  check('③ 目标目录不存在（盘掉线）→ 必须抛错中止，且错误含配置路径', () => {
    const { ctx, run } = scene('missing', (c) => {
      c.target = path.join(c.dir, 'Z-not-mounted');
      writePointer(c.defaultDir, { data_dir: c.target });
    });
    try {
      let err = null;
      try { run(); } catch (e) { err = e; }
      assert.ok(err, '目标目录不存在时竟然没抛错——若返回默认目录，用户会开到一个空库并以为数据丢了');
      assert.strictEqual(err.errorCode, 'DATA_LOCATION_UNAVAILABLE', '错误须带可识别 errorCode');
      assert.ok(err.message.includes(ctx.target), '错误必须含配置路径，否则现场不知道去哪找数据');
      assert.strictEqual(path.resolve(app.getPath('userData')), path.resolve(ctx.defaultDir),
        '失败路径不得已经把 userData 改掉');
    } finally { restore(); }
  });

  check('④ 目标目录在但主库缺失 → 同样中止（配置流程保证写指针时主库已就位）', () => {
    const { ctx, run } = scene('nodb', (c) => {
      c.target = path.join(c.dir, 'D-emptied');
      fs.mkdirSync(c.target, { recursive: true });
      writePointer(c.defaultDir, { data_dir: c.target });
    });
    try {
      let err = null;
      try { run(); } catch (e) { err = e; }
      assert.ok(err, '目标目录被清空时必须中止，不能默默新建一个空库');
      assert.ok(err.message.includes(DB), '错误应指明缺的是主库');
      assert.ok(ctx.target, 'fixture 未生效');
    } finally { restore(); }
  });

  check('⑥ 指针文件损坏 → 中止并提示，不得当作"未配置"静默用默认目录', () => {
    for (const [label, content] of [
      ['非法 JSON', '{ this is not json'],
      ['缺 data_dir', JSON.stringify({ note: 'oops' })],
      ['data_dir 为空串', JSON.stringify({ data_dir: '   ' })],
    ]) {
      const { run } = scene('broken', (c) => writePointer(c.defaultDir, content));
      try {
        let err = null;
        try { run(); } catch (e) { err = e; }
        assert.ok(err, `指针文件「${label}」时被当成未配置了——那会新建空库，与盘掉线同样后果`);
        assert.strictEqual(err.errorCode, 'DATA_LOCATION_UNAVAILABLE');
      } finally { restore(); }
    }
  });

  // ── ⑤ 变更：整棵子树跟着走，且指针必须最后写 ───────────────────────────
  check('⑤ 变更数据目录：整棵子树跟着走（不只主库）', () => {
    const dir = fs.mkdtempSync(path.join(sandbox, 'move-'));
    const current = path.join(dir, 'current');
    const target = path.join(dir, 'D-新位置');
    const defaultDir = current;
    fs.mkdirSync(path.join(current, 'ml', 'models'), { recursive: true });
    fs.mkdirSync(path.join(current, 'db-snapshots'), { recursive: true });
    fs.writeFileSync(path.join(current, DB), 'MAINDB');
    fs.writeFileSync(path.join(current, 'chemical-decision-archive.db'), 'ARCHIVE');
    fs.writeFileSync(path.join(current, 'backup-trust-anchor.v1.enc'), 'ANCHOR');
    fs.writeFileSync(path.join(current, 'ml', 'models', 'm.pkl'), 'MODEL');
    fs.writeFileSync(path.join(current, 'db-snapshots', 'snapshot-1.db'), 'SNAP');

    const r = loc.changeDataDir(current, defaultDir, target);
    assert.strictEqual(path.resolve(r.movedTo), path.resolve(target));
    assert.strictEqual(fs.readFileSync(path.join(target, DB), 'utf8'), 'MAINDB');
    // 只验主库会让"只搬 db"的实现也过——这几样丢了同样不可再生。
    assert.strictEqual(fs.readFileSync(path.join(target, 'ml', 'models', 'm.pkl'), 'utf8'), 'MODEL',
      'ml/ 模型目录必须跟着走');
    assert.strictEqual(fs.readFileSync(path.join(target, 'db-snapshots', 'snapshot-1.db'), 'utf8'), 'SNAP',
      'db-snapshots/ 必须跟着走');
    assert.strictEqual(fs.readFileSync(path.join(target, 'backup-trust-anchor.v1.enc'), 'utf8'), 'ANCHOR',
      '备份信任锚必须跟着走');
    assert.strictEqual(fs.readFileSync(path.join(target, 'chemical-decision-archive.db'), 'utf8'), 'ARCHIVE',
      '归档库必须跟着走');
  });

  check('⑤ 指针必须在搬迁成功之后才写：搬迁失败时不得留下指向新目录的配置', () => {
    const dir = fs.mkdtempSync(path.join(sandbox, 'failorder-'));
    const current = path.join(dir, 'current');
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, DB), 'MAINDB');
    // 目标目录里预置一个同名主库 → changeDataDir 必须在**搬迁之前**就拒绝。
    const target = path.join(dir, 'occupied');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, DB), 'OTHER');

    let err = null;
    try { loc.changeDataDir(current, current, target); } catch (e) { err = e; }
    assert.ok(err, '目标已有主库时必须拒绝——合并两个库没有正确答案');
    assert.ok(!fs.existsSync(path.join(current, 'data-location.json')),
      '变更失败却写下了指针：下次启动会直接撞中止分支，而数据还在原处，用户无从知道发生了什么');
    assert.strictEqual(fs.readFileSync(path.join(current, DB), 'utf8'), 'MAINDB',
      '拒绝路径不得动原数据');
    assert.strictEqual(fs.readFileSync(path.join(target, DB), 'utf8'), 'OTHER',
      '拒绝路径不得覆盖目标已有的库');
  });

  check('⑤ 变更成功后指针内容正确且可被启动期解析回来（闭环）', () => {
    const dir = fs.mkdtempSync(path.join(sandbox, 'roundtrip-'));
    const current = path.join(dir, 'current');
    const target = path.join(dir, 'D-roundtrip');
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, DB), 'MAINDB');

    loc.changeDataDir(current, current, target);
    app.setPath('userData', current);
    try {
      const r = loc.applyConfiguredDataDirAtStartup();
      assert.strictEqual(r.reason, 'redirected', '写下的指针必须能被启动期原样解析回来');
      assert.strictEqual(path.resolve(r.dataDir), path.resolve(target));
    } finally { restore(); }
  });

  check('⑤ 拒绝把数据目录设到当前目录内部（遍历时会自我吞噬）', () => {
    const dir = fs.mkdtempSync(path.join(sandbox, 'nested-'));
    const current = path.join(dir, 'current');
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, DB), 'MAINDB');
    let err = null;
    try { loc.changeDataDir(current, current, path.join(current, 'inner')); } catch (e) { err = e; }
    assert.ok(err, '把目标设在当前数据目录内部必须被拒');
  });

  check('Q160 指针提交前进程中断：旧指针缺失也不能回落到空目录', () => {
    const { ctx, run } = scene('interrupted', c => {
      const dest = path.join(c.dir, '新目录');
      fs.mkdirSync(dest);
      fs.writeFileSync(path.join(dest, DB), 'fixture');
      fs.writeFileSync(loc.pointerFilePath(c.defaultDir) + '.pending', JSON.stringify({
        source_dir: c.defaultDir, data_dir: dest,
      }));
    });
    try {
      assert.throws(run, /已停止开库/);
      assert.strictEqual(fs.existsSync(path.join(ctx.defaultDir, DB)), false);
    } finally { restore(); }
  });

  // ── 搬家实现单一来源 ───────────────────────────────────────────────────
  check('A1-F 与 A2 共用同一份搬家实现（两份各自演化必然分叉）', () => {
    assert.strictEqual(typeof layout.moveDirectoryContents, 'function',
      'moveDirectoryContents 必须由 user-data-layout 统一导出');
    const idSrc = fs.readFileSync(path.join(root, 'src', 'main', 'product-identity.ts'), 'utf8');
    const locSrc = fs.readFileSync(path.join(root, 'src', 'main', 'data-location.ts'), 'utf8');
    for (const [f, src] of [['product-identity.ts', idSrc], ['data-location.ts', locSrc]]) {
      assert.ok(src.includes('moveDirectoryContents'), `${f} 必须复用共用搬家实现`);
      assert.ok(!/for\s*\(const entry of fs\.readdirSync\(/.test(src),
        `${f} 里仍有自写的逐项搬迁循环——两份实现迟早分叉，表现是某一侧悄悄漏搬子目录`);
    }
  });

  // ── 跨卷搬迁（C: → D:）：本功能的主要用途，且是 renameSync 的硬失败点 ──────
  // 临时目录都在同一卷上，跨卷路径**天然跑不到**。不强制逼出来的话，这条会在真机上
  // 第一次 C:→D: 时才炸——正是本轮反复踩的"断言打在没被逼出的路径上"。
  // 故用桩让 renameSync 抛 EXDEV，强制走复制回退分支。
  check('跨卷搬迁：renameSync 抛 EXDEV 时必须回退为「先复制成功、再删源」', () => {
    const dir = fs.mkdtempSync(path.join(sandbox, 'exdev-'));
    const from = path.join(dir, 'from');
    const to = path.join(dir, 'to');
    fs.mkdirSync(path.join(from, 'ml', 'models'), { recursive: true });
    fs.writeFileSync(path.join(from, DB), 'MAINDB');
    fs.writeFileSync(path.join(from, 'ml', 'models', 'm.pkl'), 'MODEL');

    const realRename = fs.renameSync;
    let exdevHits = 0;
    fs.renameSync = function () {
      exdevHits++;
      const e = new Error('EXDEV: cross-device link not permitted');
      e.code = 'EXDEV';
      throw e;
    };
    try {
      layout.moveDirectoryContents(from, to);
    } finally {
      fs.renameSync = realRename;
    }
    assert.ok(exdevHits > 0, '桩没被调用，本条会退化成恒真断言');
    assert.strictEqual(fs.readFileSync(path.join(to, DB), 'utf8'), 'MAINDB', '跨卷时主库必须完整到达');
    assert.strictEqual(fs.readFileSync(path.join(to, 'ml', 'models', 'm.pkl'), 'utf8'), 'MODEL',
      '跨卷时子目录必须整棵复制过去');
    assert.ok(!fs.existsSync(path.join(from, DB)), '复制成功后必须删源，否则两处各留一份、谁是权威说不清');
  });

  // ── 搬迁中途失败必须整体回滚 ────────────────────────────────────────────
  // `changeDataDir` 的错误文案对用户承诺"配置未写入，下次启动仍使用原数据目录，数据未丢失"。
  // 逐项搬迁天然有"搬了 k 个、第 k+1 个炸了"的中间态；不回滚的话那句话就是假的，
  // 而后果是应用带着半个数据目录重启——比直接失败难查得多。
  check('搬迁中途失败 → 已搬走的条目必须退回原目录（否则错误文案在撒谎）', () => {
    const dir = fs.mkdtempSync(path.join(sandbox, 'partial-'));
    const from = path.join(dir, 'from');
    const to = path.join(dir, 'to');
    fs.mkdirSync(from, { recursive: true });
    // 名字决定 readdirSync 顺序：a/b 先搬成功，c 上炸。
    fs.writeFileSync(path.join(from, 'chemical-decision-archive.db'), 'A');
    fs.writeFileSync(path.join(from, 'chemical-decision.db'), 'B');
    fs.mkdirSync(path.join(from, 'db-snapshots'), { recursive: true });
    fs.writeFileSync(path.join(from, 'db-snapshots', 'snapshot.db'), 'C');

    const realRename = fs.renameSync;
    let boom = 0;
    fs.renameSync = function (src, dst) {
      if (String(src).endsWith('db-snapshots') && boom === 0) {
        boom++;
        const e = new Error('EPERM: operation not permitted');
        e.code = 'EPERM';
        throw e;
      }
      return realRename.call(fs, src, dst);
    };
    let err = null;
    try { layout.moveDirectoryContents(from, to); }
    catch (e) { err = e; }
    finally { fs.renameSync = realRename; }

    assert.ok(boom > 0, '桩没被调用，本条会退化成恒真断言');
    assert.ok(err, '中途失败必须抛出，不能吞掉');
    for (const f of ['chemical-decision-archive.db', 'chemical-decision.db', 'db-snapshots']) {
      assert.ok(fs.existsSync(path.join(from, f)), `${f} 没有退回原目录——原目录此刻是残缺的`);
    }
    assert.ok(!fs.existsSync(path.join(to, 'chemical-decision-archive.db'))
      && !fs.existsSync(path.join(to, 'chemical-decision.db')),
      '已搬走的条目仍留在目标目录，数据被劈成两半');
  });

  // ── 应用内变更入口的接线与鉴权 ──────────────────────────────────────────
  // 这些断言打在**源码**上而不是跑一遍 IPC：变更入口的实际执行会关库、搬目录并重启进程，
  // 在门里跑等于把测试进程自己的库端掉。故此处守的是"接没接上、门有没有挂"，
  // 真实旅程由负责人在实机上走一次（未闭合边界已在文末登记）。
  check('变更入口已接线：capability 已注册、admin-only、preload 与渲染层都接上了', () => {
    const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
    const caps = read('src', 'main', 'ipc-capabilities.ts');
    const auth = read('src', 'main', 'ipc', 'auth.ts');
    const ipc = read('src', 'main', 'ipc', 'data-location.ts');
    const index = read('src', 'main', 'ipc', 'index.ts');
    const preload = read('src', 'main', 'preload.ts');
    const page = read('src', 'renderer', 'pages', 'page-settings.js');

    assert.ok(/'datadir\.change'/.test(caps), 'datadir.change 未登记进 HIGH_RISK_OPS —— 未登记的 op 连 token 都签发不出来');
    assert.ok(/'datadir\.change'/.test(auth), 'datadir.change 未进 ADMIN_ONLY_CAPABILITY_OPS —— operator 也能拿到令牌');
    // 行首锚定 + 排除注释：`// registerDataLocationHandlers(ctx);` 会让宽正则照样通过——
    // 本条第一次写成宽正则时，把注册整行注释掉实测仍是绿的。
    assert.ok(/^[ \t]*registerDataLocationHandlers\(ctx\);/m.test(index),
      'handler 模块写了但没注册（或只剩注释）= 渲染层调用永远 no handler');
    assert.ok(/dataLocation\.getStatus/.test(page) && /dataLocation\.change/.test(page)
      && /dataLocation\.resetToDefault/.test(page) && /dataLocation\.browse/.test(page),
      '渲染层必须真的调用这四个通道（preload 暴露而无人调用 = preload-only 治理欠账）');
    assert.ok(/dataLocation:\s*\{/.test(preload), 'preload 未暴露 dataLocation 命名空间');
  });

  check('变更/恢复两条写路径都必须过 admin + 一次性 capability，且沙箱下拒绝', () => {
    const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'data-location.ts'), 'utf8');
    for (const ch of ['dataLocation:change', 'dataLocation:resetToDefault']) {
      const at = ipc.indexOf(`'${ch}'`);
      assert.ok(at > 0, `未找到 ${ch}`);
      // 取该 handler 到下一个 ipcMain.handle 之间的片段，逐条查——整文件查会让
      // "两个门都写在同一个 handler 里、另一个裸奔"照样通过。
      const next = ipc.indexOf('ipcMain.handle', at + 10);
      const body = ipc.slice(at, next > 0 ? next : ipc.length);
      assert.ok(/requireAdmin\(\)/.test(body), `${ch} 缺 admin 门`);
      assert.ok(/consumeCapabilityOrErr\(token, DATA_DIR_CAPABILITY_OP/.test(body),
        `${ch} 未消费一次性 capability token（verify 而不 consume 会允许重放）`);
      assert.ok(/isSandboxActive\(\)/.test(body),
        `${ch} 未拒绝沙箱态：沙箱本身就是一次 userData 重定向，两层叠加后指针与实际位置必然对不上`);
    }
  });

  check('搬迁前必须先关库、停 ML，且失败后要把库重新打开', () => {
    const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'data-location.ts'), 'utf8');
    const closeAt = ipc.indexOf('closeDatabase()');
    const moveAt = ipc.indexOf('result = move(');
    assert.ok(closeAt > 0 && moveAt > 0, '未找到关库或搬迁调用');
    assert.ok(closeAt < moveAt, '关库必须在搬迁之前：Windows 上库连接开着时整目录搬迁必 EBUSY');
    assert.ok(ipc.indexOf('stopMlService()') > 0 && ipc.indexOf('stopMlService()') < moveAt,
      'ML 子进程占着 ml/ 目录时搬迁同样会失败');
    assert.ok(/initDatabase\(\)/.test(ipc.slice(moveAt)),
      '失败路径没把库重新打开 —— 数据一个字节没动，界面却从此连不上库');
  });

  check('启动期失败必须弹框告知而不是静默崩溃', () => {
    const indexSrc = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
    assert.ok(/showErrorBox/.test(indexSrc),
      '极早期失败若只抛异常，用户看到的是闪退——不知道数据其实好好地在配置路径里');
    const a2At = indexSrc.indexOf('applyConfiguredDataDirAtStartup()');
    const a1At = indexSrc.indexOf('migrateLegacyUserDataDir()');
    assert.ok(a2At > 0 && a1At > 0, '未找到关键调用');
    assert.ok(a2At < a1At, 'A2 必须早于 A1 搬迁：搬迁的目标应当是「实际存数据的地方」');
  });

  const logger = require(path.join(root, 'dist', 'main', 'logger'));
  try {
    const from = path.join(sandbox, 'log-source');
    const to = path.join(sandbox, '新数据位置');
    fs.mkdirSync(from);
    fs.writeFileSync(path.join(from, DB), 'isolated DB fixture');
    app.setPath('userData', from);
    const log = logger.makeLogger('migration-gate');
    log.info('before-moving');
    logger.appendMlLog('sidecar-before-moving');
    await logger.closeLogStream();
    log.info('while-moving');
    logger.appendMlLog('sidecar-while-moving');
    const moved = loc.changeDataDir(from, from, to);
    logger.resumeLogStream(moved.movedTo);
    await logger.closeLogStream();
    assert.match(fs.readFileSync(path.join(to, 'logs', 'app.log'), 'utf8'), /before-moving[\s\S]*while-moving/);
    assert.match(fs.readFileSync(path.join(to, 'logs', 'ml.log'), 'utf8'), /sidecar-before-moving[\s\S]*sidecar-while-moving/);
    assert.ok(!fs.existsSync(path.join(from, 'logs')), '在线迁移后旧目录不应被日志重新创建');
    passed.push('W1-3 两条日志流释放后迁盘，并在新位置接续');
  } catch (error) {
    failed.push(`W1-3 日志迁移：${error.message}`);
  } finally {
    await logger.closeLogStream();
    restore();
    logger.resumeLogStream();
  }

  fs.rmSync(sandbox, { recursive: true, force: true });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-DATADIR：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });

/* 覆盖边界（如实登记）：
 * - 跨卷分支是用**桩**（让 renameSync 抛 EXDEV）逼出来的，证明的是"回退逻辑正确"，
 *   **不等于在真实的 C: → D: 上验证过**（真实跨卷还涉及权限、长路径、卷影/加密属性）。
 *   真机实测另记。
 * - 应用内变更入口只验到**接线与门是否挂上**（源码断言）。真跑一次 `dataLocation:change`
 *   会关掉测试进程自己的库、搬走目录并重启进程，在门内不可行；**"按钮点下去真能把库搬到 D 盘
 *   且重启后打开的是新位置"必须由负责人在实机走一次**，本门不代表该结论。
 * - 沙箱态拒绝、失败后重开库两条同样是源码断言，未在运行期逼出。
 */
