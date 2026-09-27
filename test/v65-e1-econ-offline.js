'use strict';
/**
 * TC65-ECON-OFFLINE-1 · 经济模块隐藏完整性门（V6.5 E1 / T1-6）
 *
 * 方案：`docs/经济模块暂时下线方案.md` §5 T1-6、§3 目标形态。
 *
 * ── 本门守的能力（不是守某个函数名/某个数字）─────────────────────────────────
 *   ① **调不到**：经济关闭态下 `econ:*` / `economics:*` 一条 IPC 都没注册；
 *      打开态下**同一份产物**里它们全部注册。通道清单从源码现解析，
 *      新增/删除一条 handler 门自动跟随，不硬编码条数。
 *   ② **拿不到**：关闭态下 preload 真实执行后 `window.api.econ` /
 *      `window.api.economics` 均为 undefined、`moduleFlags.economics === false`；
 *      打开态下两者都在且桥接方法数与源码一致。
 *   ③ **看不见**：侧栏经济入口挂 `data-module="economics"`，且模块级显隐
 *      在角色显隐与许可证显隐之后各压一次（否则会被恢复显示）。
 *   ④ **可摘**：What-if 预测层不依赖任何经济模块；规则引擎不再经经济服务取值；
 *      经济 IPC 只有一个注册边界；preload 与主进程的开关 env 口径一致。
 *   ⑤ **不陪跑且没丢**：主链三条链路里没有经济门，且**每一条被摘掉的门都在
 *      `verify:econ` 里**（教训：审别人的交付先查"新门有没有被引用"）。
 *
 * ── 反例（必须能红，逐条已实跑，见 docs/经济模块暂时下线方案.md §7.5）────────
 *   回退 T1-2（无条件注册）→ ①红；删 preload 的条件挂载 → ②红；
 *   摘掉 index.html 的 data-module → ③红；给预测层加回经济 import → ④红；
 *   把某个经济门放回 verify:body 或从 verify-econ.js 里删掉 → ⑤红。
 *
 * 运行：electron --no-sandbox test/v65-e1-econ-offline.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const electron = require('electron');

const app = electron.app;
const ipcMain = electron.ipcMain;
const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

let assertions = 0;
function check(condition, message) {
  assertions += 1;
  assert.ok(condition, message);
}
function checkEq(actual, expected, message) {
  assertions += 1;
  assert.strictEqual(actual, expected, `${message}：实得 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
}

/** 剥注释后再做"源码里不许出现某标识"的判定：本门自己的说明文字不得把自己判红。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ 	]*\/\/.*$/gm, '');
}
/** 从 IPC 源码解析 handler 通道全集——不硬编码条数，新增即自动纳入。 */
function declaredChannels() {
  const out = [];
  for (const file of ['econ.ts', 'economics.ts']) {
    const src = read('src', 'main', 'ipc', file);
    for (const m of src.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) out.push(m[1]);
  }
  return out;
}

/** 通道是否已注册：注册探针会因重复注册抛错，抛错即"已存在"。探针一律清理干净。 */
function isRegistered(channel) {
  try {
    ipcMain.handle(channel, () => undefined);
  } catch (error) {
    return true;
  }
  ipcMain.removeHandler(channel);
  return false;
}

/** 真实执行 dist/main/preload.js，捕获它交给 contextBridge 的对象。 */
function loadPreloadApi(enabled) {
  const preloadPath = path.join(ROOT, 'dist', 'main', 'preload.js');
  let exposed = null;
  const fakeElectron = {
    contextBridge: { exposeInMainWorld: (key, value) => { if (key === 'api') exposed = value; } },
    ipcRenderer: { invoke: () => Promise.resolve(null), send: () => undefined, on: () => undefined },
  };
  const originalLoad = Module._load;
  const originalFlag = process.env.COGNIG_ECONOMICS;
  process.env.COGNIG_ECONOMICS = enabled ? '1' : '0';
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    return originalLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(preloadPath)];
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve(preloadPath)];
    if (originalFlag === undefined) delete process.env.COGNIG_ECONOMICS;
    else process.env.COGNIG_ECONOMICS = originalFlag;
  }
  return exposed;
}

/** 把 package.json 里的一条 script 递归展开成它实际会跑的命令串。 */
function expandScript(scripts, key, seen = new Set()) {
  if (seen.has(key) || !scripts[key]) return '';
  seen.add(key);
  let out = scripts[key];
  for (const m of scripts[key].matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
    out += ' ' + expandScript(scripts, m[1], seen);
  }
  return out;
}

function finish(code) {
  try { app.exit(code); } catch (_) { process.exit(code); }
}

app.whenReady().then(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v65-e1-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(ROOT, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'e1.db'));

    const flagModule = require(path.join(ROOT, 'dist/shared/economics-flag'));
    const { registerEconomicsModule } = require(path.join(ROOT, 'dist/main/ipc/economics-module'));
    const channels = declaredChannels();
    check(channels.length >= 40, `经济 IPC 通道解析结果异常（实得 ${channels.length} 条），门自身失明`);
    check(channels.every(ch => ch.startsWith('econ:') || ch.startsWith('economics:')),
      '经济 IPC 源文件里出现了非 econ/economics 命名空间的 handler，边界已被污染');

    // ── ① 调不到：先关闭态，再打开态，同一份产物 ────────────────────────────
    const ctxStub = {
      currentUser: () => ({ id: 1, username: 'e1', role: 'admin' }),
      requireAuth: () => undefined,
      assertEntityAccess: () => undefined,
      getMainWindow: () => null,
    };

    process.env[flagModule.ECONOMICS_ENV_VAR] = flagModule.ECONOMICS_ENV_OFF;
    checkEq(flagModule.isEconomicsEnabled(), false, '关闭态开关解析');
    checkEq(registerEconomicsModule(ctxStub), false, '关闭态 registerEconomicsModule 不应注册任何通道');
    const leakedOff = channels.filter(isRegistered);
    checkEq(leakedOff.length, 0, `关闭态仍可达的经济通道：${leakedOff.join(', ')}`);

    process.env[flagModule.ECONOMICS_ENV_VAR] = flagModule.ECONOMICS_ENV_ON;
    checkEq(flagModule.isEconomicsEnabled(), true, '打开态开关解析');
    checkEq(registerEconomicsModule(ctxStub), true, '打开态 registerEconomicsModule 必须注册');
    const missingOn = channels.filter(ch => !isRegistered(ch));
    checkEq(missingOn.length, 0, `打开态缺失的经济通道：${missingOn.join(', ')}`);
    process.env[flagModule.ECONOMICS_ENV_VAR] = flagModule.ECONOMICS_ENV_OFF;

    // ── ② 拿不到：preload 真实执行 ────────────────────────────────────────
    const apiOff = loadPreloadApi(false);
    check(apiOff && typeof apiOff === 'object', 'preload 必须仍然暴露 api（经济下线不等于整个桥断掉）');
    checkEq(apiOff.econ, undefined, '关闭态 window.api.econ 必须是 undefined');
    checkEq(apiOff.economics, undefined, '关闭态 window.api.economics 必须是 undefined');
    checkEq(apiOff.moduleFlags && apiOff.moduleFlags.economics, false, '关闭态 moduleFlags.economics');
    check(typeof apiOff.task === 'object' && apiOff.task !== null, '非经济命名空间必须不受影响');

    const apiOn = loadPreloadApi(true);
    check(apiOn.econ && typeof apiOn.econ === 'object', '打开态 window.api.econ 必须挂载');
    check(apiOn.economics && typeof apiOn.economics === 'object', '打开态 window.api.economics 必须挂载');
    checkEq(apiOn.moduleFlags.economics, true, '打开态 moduleFlags.economics');
    const preloadSrc = read('src', 'main', 'preload.ts');
    const bridgeCount = (preloadSrc.match(/ipcRenderer\.invoke\('econ:/g) || []).length
      + (preloadSrc.match(/ipcRenderer\.invoke\('economics:/g) || []).length;
    checkEq(Object.keys(apiOn.econ).length + Object.keys(apiOn.economics).length, bridgeCount,
      '打开态挂载的经济桥接方法数必须与 preload 源码一致');

    // ── ③ 看不见：侧栏入口 + 模块级显隐两次压制 ────────────────────────────
    const indexHtml = read('src', 'renderer', 'index.html');
    check(/data-page="page-economics-center"[^>]*data-module="economics"/.test(indexHtml),
      '侧栏经济入口必须挂 data-module="economics"，否则模块关闭时它不会消失');
    const appJs = read('src', 'renderer', 'app.js');
    check(/function applyModuleVisibility\(\)/.test(appJs), 'app.js 必须提供 applyModuleVisibility');
    check(/window\.moduleEnabled\s*=/.test(appJs), 'app.js 必须提供渲染层能力查询接口 window.moduleEnabled');
    for (const fnName of ['applyRoleVisibility', 'applyFeatureVisibility']) {
      const start = appJs.indexOf(`function ${fnName}(`);
      check(start > 0, `app.js 必须存在 ${fnName}`);
      const end = appJs.indexOf(`\nwindow.${fnName} =`, start);
      check(end > start, `${fnName} 的结尾锚点缺失`);
      check(appJs.slice(start, end).includes('applyModuleVisibility()'),
        `${fnName} 尾部必须再压一次模块级显隐——它会把元素恢复显示，不压就漏`);
    }

    // ── ③-b 看不见：页面内「跳去经济页」的入口（Z1 装机普查补）──────────────
    // 当初普查按「调用经济通道」找依赖；只 switchPage 过去的按钮不调通道，于是漏在决策卡和任务菜单上，
    // 关闭态点了会被 switchPage 的 fail-closed 弹回驾驶舱（死按钮）。这里按「指向经济页」扫。
    const rendererDir = path.join(ROOT, 'src', 'renderer');
    const rendererFiles = [];
    (function walk(dirPath) {
      for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, ent.name);
        if (ent.isDirectory()) { if (ent.name !== 'locales' && ent.name !== 'vendor') walk(full); }
        else if (ent.name.endsWith('.js')) rendererFiles.push(full);
      }
    })(rendererDir);
    const ECON_ENTRY = /gwAction\([^)]*(?:openEcon|OpenEcon|'page-economics-center')/;
    const ECON_GUARD = /moduleEnabled\('economics'\)|\b_?econOn\b/;
    // 豁免必须有真实门控：驾驶舱「经营」场景由 _dashSceneLicensed 整块压掉（自检见下）
    const ENTRY_EXEMPT = { 'pages/page-dashboard.js': '_sceneDomainEconomics' };
    const entryHits = [];
    for (const file of rendererFiles) {
      const rel = path.relative(rendererDir, file).split(path.sep).join('/');
      if (rel === 'pages/page-economics-center.js') continue;
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (!ECON_ENTRY.test(line) || /^\s*'[\w.]+':\s*function/.test(line)) return;
        entryHits.push(rel);
        const windowText = lines.slice(Math.max(0, i - 4), i + 1).join('\n');
        if (ENTRY_EXEMPT[rel] && lines.slice(Math.max(0, i - 2), i + 1).join('\n').includes(ENTRY_EXEMPT[rel])) return;
        check(ECON_GUARD.test(windowText), `${rel}:${i + 1} 有跳去经济页的入口，但没按 moduleEnabled('economics') 条件渲染——关闭态会出现死按钮`);
      });
    }
    check(entryHits.length >= 3, `经济页入口扫描结果异常（实得 ${entryHits.length} 处），门自身失明`);
    const dashSrc = read('src', 'renderer', 'pages', 'page-dashboard.js');
    check(/sceneKey === 'economics' && typeof window\.moduleEnabled === 'function' && !window\.moduleEnabled\('economics'\)\) return false/.test(dashSrc),
      '驾驶舱经营场景的豁免前提不成立：_dashSceneLicensed 必须在关闭态压掉 economics 场景');

    // ── ④ 可摘：边界静态断言 ──────────────────────────────────────────────
    const predictSrc = read('src', 'services', 'whatif-predict-service.ts');
    const predictCode = stripComments(predictSrc);
    const econImport = /^import[^\n]*from '\.\/(?:economic-[^']+|econ-[^']+|carbon-[^']+|material-substitution-service)'/m;
    check(!econImport.test(predictCode), 'What-if 预测层（核心层）不得依赖任何经济模块——这条边界就是"经济可摘"本身');
    check(!/field_economics|econ_prices|econ_items|econ_field_links/.test(predictCode), 'What-if 预测层不得直接读经济表');
    check(/export function applyNestedOverrides/.test(predictSrc), 'applyNestedOverrides 唯一实现必须在预测层');
    check(/layer3_process_dynamic/.test(predictSrc) && /metric\['actual_value'\] = value/.test(predictSrc),
      'R1 红线：覆盖必须打在嵌套 layer3 metrics[].actual_value，不得改回扁平数组');

    const ruleSrc = read('src', 'services', 'rule-engine-service.ts');
    const ruleCode = stripComments(ruleSrc);
    check(!/economic-calc-service/.test(ruleCode), '规则引擎不得再经经济服务读任务值（T1-1 假依赖已切除）');
    check(/task-field-values/.test(ruleCode), '规则引擎必须改用中性的 task-field-values');

    // ④-b 经济模块之外的代码不得绕过总开关用经济计算或写经济表（Z1 装机普查补：培训评分直调
    // What-if 经济层、配置变更集可写 field_economics，两条都在通道之外，原门看不见）
    const ECON_OWN = new Set([
      'economic-calc-service.ts', 'whatif-service.ts', 'batch-economic-accounting-service.ts', 'carbon-accounting-service.ts',
      'econ-optimizer-service.ts', 'economic-traceability-service.ts', 'equipment-loss-service.ts',
      'field-economics-derivation-service.ts', 'material-substitution-service.ts', 'econ.ts', 'economics.ts', 'economics-module.ts',
    ]);
    // 豁免：数据保管而非经济计算——行业包导入原样保存经济段（下线期休眠、打开即用）
    const WRITE_EXEMPT = new Set(['industry-pack-service.ts']);
    const ECON_CALC_IMPORT = /from '(?:\.\.?\/)+(?:services\/)?(?:economic-calc-service|whatif-service)'/;
    const ECON_TABLE_WRITE = /(?:INSERT(?: OR [A-Z]+)? INTO|UPDATE|DELETE FROM|REPLACE INTO)\s+(?:field_economics|econ_[a-z_]+)\b/;
    let bypassScanned = 0;
    for (const sub of [['src', 'services'], ['src', 'main', 'ipc'], ['src', 'repositories']]) {
      for (const name of fs.readdirSync(path.join(ROOT, ...sub))) {
        if (!name.endsWith('.ts') || ECON_OWN.has(name)) continue;
        const code = stripComments(read(...sub, name));
        const importsCalc = ECON_CALC_IMPORT.test(code);
        const writesTable = ECON_TABLE_WRITE.test(code) && !WRITE_EXEMPT.has(name);
        if (!importsCalc && !writesTable) continue;
        bypassScanned += 1;
        check(/isEconomicsEnabled\(\)/.test(code),
          `${sub.join('/')}/${name} ${importsCalc ? '调用经济计算层' : '写经济表'}，却不看总开关——经济下线后这是一条旁路`);
      }
    }
    check(bypassScanned >= 4, `经济旁路扫描结果异常（实得 ${bypassScanned} 个消费者），门自身失明`);

    const ipcIndexSrc = stripComments(read('src', 'main', 'ipc', 'index.ts'));
    check(/registerEconomicsModule\(ctx\)/.test(ipcIndexSrc), 'IPC 注册器必须经唯一经济边界注册');
    check(!/registerEconHandlers|registerEconomicsHandlers/.test(ipcIndexSrc),
      '经济 IPC 只允许一个注册边界，index.ts 不得再直接调用两个 registrar');

    const flagSrc = read('src', 'shared', 'economics-flag.ts');
    const envVarLiteral = (flagSrc.match(/ECONOMICS_ENV_VAR = '([^']+)'/) || [])[1];
    const envOnLiteral = (flagSrc.match(/ECONOMICS_ENV_ON = '([^']+)'/) || [])[1];
    check(!!envVarLiteral && !!envOnLiteral, '开关模块必须导出 env 名与归一化开值');
    check(preloadSrc.includes(`process.env.${envVarLiteral} === '${envOnLiteral}'`),
      `preload 的开关读取必须与 economics-flag 同口径（${envVarLiteral} === '${envOnLiteral}'），否则两侧会静默漂移`);
    check(/ECONOMICS_DEFAULT_ENABLED = false/.test(flagSrc), '总开关默认必须是关闭（方案 §9 裁定①）');

    // ── ⑤ 不陪跑且没丢 ──────────────────────────────────────────────────
    const pkg = JSON.parse(read('package.json'));
    const scripts = pkg.scripts;
    check(typeof scripts['verify:econ'] === 'string', 'verify:econ 保鲜链必须存在');
    const mainChain = expandScript(scripts, 'verify:body');
    const ECON_GATES = [
      'test/v60-j2-batch-accounting.js',
      'test/v60-j3-economic-traceability.js',
      'test/v60-j4-break-even-purchase-price.js',
      'test/v60-j5-economic-golden.js',
      'test/v64-b2-cost-dimension-removal.js',
      'test/v65-r40-economic-quantity.js',
      'test/v65-s11-economic-audit.js',
      'test/v57-s2d1-econ-access.js',
      'test/v56-r4-honest-econ-static.js',
      'test/v63-q1-economic-foundations-contract.js',
      'test/v63-q1-whatif-economic-scale-contract.js',
      'test/v63-q1-economic-expression-rules-contract.js',
      'test/v63-q1-e2-economic-dimension-contract.js',
      'test/v63-q1-j1-v52-economic-migration-contract.js',
    ];
    const econChain = read('scripts', 'verify-econ.js');
    for (const gate of ECON_GATES) {
      const base = path.basename(gate);
      const inMain = mainChain.includes(base);
      check(!inMain, `经济门 ${base} 仍留在主链 verify:body 上，主链在为下线模块陪跑`);
      check(econChain.includes(base.replace(/\.js$/, '')), `经济门 ${base} 不在 verify:econ 里——摘掉了却没人接，等于删门`);
    }
    check(/COGNIG_ECONOMICS|ECONOMICS_ENV_VAR/.test(econChain), 'verify:econ 必须以经济打开态运行');
    for (const marker of ['run-tests.js', 'tsc']) {
      check(econChain.includes(marker), `verify:econ 必须包含 ${marker}（保鲜靠编译 + 打开态实跑）`);
    }
    const runTests = read('test', 'run-tests.js');
    check(/ECONOMICS_ONLINE/.test(runTests) && /economics-flag/.test(runTests),
      '主回归里的经济域必须随同一个开关条件执行');

    console.log(`[TC65-ECON-OFFLINE-1] ${assertions} 条断言通过；经济通道 ${channels.length} 条、preload 桥接 ${bridgeCount} 条，关闭态全部不可达。`);
    finish(0);
  } catch (error) {
    console.error('[TC65-ECON-OFFLINE-1] 失败：', error && error.message ? error.message : error);
    if (error && error.stack) console.error(error.stack);
    finish(1);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).catch(error => {
  console.error('[TC65-ECON-OFFLINE-1] 启动失败：', error);
  finish(2);
});
