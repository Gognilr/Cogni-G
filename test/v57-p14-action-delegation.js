'use strict';

/*
 * P1-4：事件委托（data-action）静态契约。
 *
 * 迁移期最致命的 bug 是「渲染处写了 data-action="x"，但没人注册 x」——按钮点了没反应，
 * tsc 抓不到、ui-smoke 也未必点得到那颗按钮。本段做全渲染层静态交叉核对。
 *
 * 运行：node test/v57-p14-action-delegation.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

let passed = 0, failed = 0;
function it(name, fn) {
  try { fn(); passed++; console.log('  \x1b[32m✓\x1b[0m ' + name); }
  catch (e) { failed++; console.log('  \x1b[31m✗\x1b[0m ' + name + '\n      ' + String(e.message).slice(0, 400)); }
}

function listJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...listJs(abs)); }
    else if (e.name.endsWith('.js')) out.push(abs);
  }
  return out;
}
const files = listJs(RENDERER);
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

/**
 * 扫描前必须剥掉注释：基建文档里的用法示例（gwAction('econ.switchScene')）不是真实渲染点，
 * 不剥会误报「有渲染无注册」。字符串字面量里出现 // 的情况在本仓渲染层是 URL/正则，
 * 与 gwAction 调用不同行，按行剥除足够且不会切坏调用。
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')          // 块注释
    .replace(/^\s*\/\/.*$/gm, '');             // 整行行注释
}

// 渲染点：gwAction('name'  /  gwAction.on('evt', 'name'
const RE_ACTION = /\bgwAction\s*\(\s*['"]([^'"]+)['"]/g;
const RE_ACTION_ON = /\bgwAction\.on\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/g;
const RE_KEY = /['"]([\w.\-]+)['"]\s*:/g;

/**
 * 取出 gwRegisterActions({...}) 的对象字面量正文——必须做**花括号配对**，不能用非贪婪正则。
 * 非贪婪 /\{([\s\S]*?)\}\s*\)\s*;/ 会在 handler 内第一个嵌套闭包的 `});` 处提前截断，
 * 导致其后注册的 action 全部悄悄不被检查（P14-2 静默漏检）。此坑由 task-center 迁移
 * 中的 300ms 防抖闭包暴露。
 */
function extractRegisterBlocks(src) {
  const blocks = [];
  const re = /gwRegisterActions\s*\(\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length - 1;   // 指向 '{'
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { blocks.push(src.slice(start + 1, i)); re.lastIndex = i; break; }
      }
    }
  }
  return blocks;
}

/** 只取对象字面量**顶层**的键（深度 1），避免把 handler 内部对象的键误当 action 名。 */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;
  const lines = body.split('\n');
  for (const line of lines) {
    // 逐行统计：仅在深度 0 处出现的 'name': 才是 action 名
    let idx = 0;
    for (;;) {
      RE_KEY.lastIndex = idx;
      const km = RE_KEY.exec(line);
      if (!km) break;
      const before = line.slice(0, km.index);
      const d = depth + (before.split('{').length - 1) - (before.split('}').length - 1);
      if (d === 0) keys.push(km[1]);
      idx = km.index + km[0].length;
    }
    depth += (line.split('{').length - 1) - (line.split('}').length - 1);
  }
  return keys;
}

const rendered = [];   // {name, file}
const registered = []; // {name, file}
const usedEvents = new Set();

for (const f of files) {
  const src = stripComments(fs.readFileSync(f, 'utf8'));
  let m;
  while ((m = RE_ACTION_ON.exec(src))) { usedEvents.add(m[1]); rendered.push({ name: m[2], file: rel(f) }); }
  // gwAction.on 已单独抓；这里排除掉 .on 形式，避免把事件名当 action 名
  const withoutOn = src.replace(/\bgwAction\.on\s*\([^)]*\)/g, '');
  while ((m = RE_ACTION.exec(withoutOn))) rendered.push({ name: m[1], file: rel(f) });
  RE_ACTION.lastIndex = 0;
  for (const body of extractRegisterBlocks(src)) {
    for (const key of topLevelKeys(body)) registered.push({ name: key, file: rel(f) });
  }
}

const registeredNames = new Set(registered.map(r => r.name));

console.log('\n\x1b[1m\x1b[36mP1-4 事件委托静态契约\x1b[0m');
console.log(`  （渲染点 ${rendered.length} 处 / 注册 ${registeredNames.size} 个 action）`);

it('P14-1 基建已暴露：gwAction / gwRegisterActions', () => {
  const ui = fs.readFileSync(path.join(RENDERER, 'pages', 'ui-components.js'), 'utf8');
  assert.ok(/window\.gwAction\s*=/.test(ui), 'ui-components.js 必须暴露 window.gwAction');
  assert.ok(/window\.gwRegisterActions\s*=/.test(ui), 'ui-components.js 必须暴露 window.gwRegisterActions');
});

it('P14-2 每个渲染的 action 名都有对应注册（拼错=按钮点了没反应）', () => {
  const missing = rendered.filter(r => !registeredNames.has(r.name));
  assert.strictEqual(missing.length, 0,
    '以下 action 有渲染无注册：\n' + missing.map(r => `        · ${r.name}  (${r.file})`).join('\n'));
});

it('P14-3 action 名不重复注册（重名在运行期会抛错）', () => {
  const seen = new Map();
  const dups = [];
  for (const r of registered) {
    if (seen.has(r.name)) dups.push(`${r.name}（${seen.get(r.name)} 与 ${r.file}）`);
    else seen.set(r.name, r.file);
  }
  assert.strictEqual(dups.length, 0, '重名 action：' + dups.join('；'));
});

it('P14-4 gwAction 参数禁止再套 gwOnArg（双重转义会把值改坏）', () => {
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const re = /\bgwAction(?:\.on)?\s*\([^)]*gwOnArg\s*\(/g;
    if (re.test(src)) bad.push(rel(f));
  }
  assert.strictEqual(bad.length, 0, 'gwAction 内误用 gwOnArg：' + bad.join('、') + '（gwAction 已自带属性转义）');
});

it('P14-5 用到的非冒泡事件必须登记进 _NON_BUBBLING（否则该 action 永不触发且静默）', () => {
  // 委托层按需惰性安装监听，故不必预先列出全部类型；真正的陷阱是**非冒泡**事件
  // 被当成冒泡装在 document 上 —— 永远收不到，且不报错。
  const KNOWN_NON_BUBBLING = ['blur', 'focus', 'mouseenter', 'mouseleave', 'load', 'error', 'abort'];
  const ui = fs.readFileSync(path.join(RENDERER, 'pages', 'ui-components.js'), 'utf8');
  const block = (ui.match(/_NON_BUBBLING\s*=\s*\{([^}]*)\}/) || [, ''])[1];
  const declared = new Set((block.match(/(\w+)\s*:/g) || []).map(s => s.replace(/\s*:/, '')));
  const missing = [...usedEvents].filter(e => KNOWN_NON_BUBBLING.includes(e) && !declared.has(e));
  assert.strictEqual(missing.length, 0,
    '以下非冒泡事件被 gwAction.on 使用，但未登记进 _NON_BUBBLING（会静默失效）：' + missing.join('、'));
});

it('P14-7 任何 on* 属性选择器，其目标必须仍是内联处理器（否则静默失效）', () => {
  // 迁移地雷：`[onclick="fn()"]` 这类**属性选择器**与内联属性强耦合。一旦把 fn 迁成
  // data-action，选择器匹配不到任何节点、静默返回 null / 静默跳过——tsc、census、
  // action 名核对全都抓不到，只有用户点了才发现按钮状态不更新。
  //
  // 扫的是**属性选择器语法本身**，不限于 querySelector 调用：`test/smoke-actions.js`
  // 把 `{ clickIf: '[onclick*="showCreateDesenRuleModal"]' }` 写在对象字面量里，
  // 第二批迁移 audit-center 后它静默跳过、冒烟仍报绿（"1 个动作"实为空转）——
  // 只查 querySelector 的版本抓不到这一类。
  // 两侧都必须剥注释：文档注释里的示例（本文件的 `[onclick="fn()"]`、ui-components 的
  // gwOnArg 用法示例 `onclick="fn(…)"`）既会造出幻影目标、又会冒充"处理器还在"，
  // 两个假象互相抵消让断言恒绿。
  const scanDirs = [RENDERER, path.join(ROOT, 'test')];
  const targets = [];
  for (const dir of scanDirs) {
    for (const f of listJs(dir)) {
      if (/v57-p14-action-delegation\.js$/.test(f)) continue;   // 本文件自身的示例不算目标
      const src = stripComments(fs.readFileSync(f, 'utf8'));
      const re = /\[(on[a-z]+)[\^*$~|]?=\s*\\?["']([^"'\\(\]]+)/g;
      let m;
      while ((m = re.exec(src))) targets.push({ file: rel(f), event: m[1], name: m[2] });
    }
  }
  // 目标函数名是否仍出现在某处**真实的**内联属性里。
  // 关键：语料必须先剔掉 querySelector 调用本身——选择器字符串 '[onclick="fn()"]' 自己就长得
  // 像内联属性，不剔会让本断言匹配到自己而恒绿（本守卫第一版就栽在这里，变异检验抓出）。
  const allRenderer = listJs(RENDERER)
    .map(f => stripComments(fs.readFileSync(f, 'utf8')).replace(/querySelector(?:All)?\s*\([^)]*\)/g, ''))
    .join('\n');
  const orphaned = targets.filter(t => {
    const re = new RegExp(t.event + '\\s*=\\s*"[^"]*' + t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return !re.test(allRenderer);
  });
  assert.strictEqual(orphaned.length, 0,
    '以下选择器指向已不存在的内联处理器（迁移遗留，会静默失效，应改为 [data-action="..."]）：\n'
    + orphaned.map(t => `        · ${t.file}: [${t.event}=…${t.name}…]`).join('\n'));
});

it('P14-6 已迁移页面不得残留内联处理器（试点页 attention-center）', () => {
  const src = fs.readFileSync(path.join(RENDERER, 'pages', 'page-attention-center.js'), 'utf8');
  const leftovers = src.match(/\bon(?:click|change|input|submit|keyup|keydown|blur|focus|dblclick|contextmenu)\s*=/gi) || [];
  assert.strictEqual(leftovers.length, 0, '残留内联处理器：' + leftovers.join('、'));
  assert.ok(!/gwOnArg/.test(src), '已迁移页面不应再需要 gwOnArg');
});

it('P14-8 index.html 中 app.js 必须先于 ui-components.js 加载（顺序反了 task-center 菜单永远打不开）', () => {
  // app.js 顶层 `document.addEventListener('click', () => closeTaskMenu())` 与 ui-components.js
  // 的 gwAction 委托分发器挂在 document 的同一冒泡阶段，按**注册顺序**触发：
  //   app.js 先 → closeTaskMenu 先关旧菜单，分发器后跑 task.toggleMenu 开菜单 → 正常；
  //   反过来 → 菜单开了立刻被 closeTaskMenu 关掉，且 toggleTaskMenu 里的 stopPropagation
  //   拦不住同节点上的监听器（那要 stopImmediatePropagation）→ 「…」菜单永远打不开且静默。
  // 该顺序也是 app.js 的委托注册走 DOMContentLoaded（而非模块顶层）的原因。
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  const appIdx = html.indexOf('src="app.js"');
  const uiIdx = html.indexOf('src="pages/ui-components.js"');
  assert.ok(appIdx !== -1, 'index.html 应加载 app.js');
  assert.ok(uiIdx !== -1, 'index.html 应加载 pages/ui-components.js');
  assert.ok(appIdx < uiIdx,
    'app.js 必须在 ui-components.js 之前加载：顺序反了会让 gwAction 分发器先于 '
    + 'app.js 的 closeTaskMenu 监听器触发，task-center 的「…」菜单将永远打不开（静默）。');
  // app.js 既然在基建之前加载，其委托注册就不能在模块顶层裸调（会 ReferenceError 白屏）
  const appSrc = fs.readFileSync(path.join(RENDERER, 'app.js'), 'utf8');
  assert.ok(/DOMContentLoaded['"]?\s*,\s*_registerAppActions/.test(appSrc),
    'app.js 的 gwRegisterActions 必须挂在 DOMContentLoaded（基建晚于 app.js 加载）');
});

console.log(`\n\x1b[1mP1-4 静态契约：\x1b[32m通过 ${passed}\x1b[0m \x1b[31m失败 ${failed}\x1b[0m`);
process.exit(failed ? 1 : 0);
