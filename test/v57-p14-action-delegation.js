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
// 注册点：gwRegisterActions({ 'name': fn, ... }) —— 取对象字面量里的键
const RE_REGISTER_BLOCK = /gwRegisterActions\s*\(\s*\{([\s\S]*?)\}\s*\)\s*;/g;
const RE_KEY = /['"]([\w.\-]+)['"]\s*:/g;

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
  while ((m = RE_REGISTER_BLOCK.exec(src))) {
    const body = m[1];
    let k;
    while ((k = RE_KEY.exec(body))) registered.push({ name: k[1], file: rel(f) });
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

it('P14-5 gwAction.on 用到的事件类型，委托层必须已监听', () => {
  const ui = fs.readFileSync(path.join(RENDERER, 'pages', 'ui-components.js'), 'utf8');
  const bubbling = (ui.match(/_BUBBLING\s*=\s*\[([^\]]*)\]/) || [, ''])[1];
  const capturing = (ui.match(/_CAPTURING\s*=\s*\[([^\]]*)\]/) || [, ''])[1];
  const listened = new Set((bubbling + ',' + capturing).match(/'([^']+)'/g)?.map(s => s.replace(/'/g, '')) || []);
  const unlistened = [...usedEvents].filter(e => !listened.has(e));
  assert.strictEqual(unlistened.length, 0,
    '以下事件被 gwAction.on 使用但委托层未监听：' + unlistened.join('、'));
});

it('P14-6 已迁移页面不得残留内联处理器（试点页 attention-center）', () => {
  const src = fs.readFileSync(path.join(RENDERER, 'pages', 'page-attention-center.js'), 'utf8');
  const leftovers = src.match(/\bon(?:click|change|input|submit|keyup|keydown|blur|focus|dblclick|contextmenu)\s*=/gi) || [];
  assert.strictEqual(leftovers.length, 0, '残留内联处理器：' + leftovers.join('、'));
  assert.ok(!/gwOnArg/.test(src), '已迁移页面不应再需要 gwOnArg');
});

console.log(`\n\x1b[1mP1-4 静态契约：\x1b[32m通过 ${passed}\x1b[0m \x1b[31m失败 ${failed}\x1b[0m`);
process.exit(failed ? 1 : 0);
