'use strict';

/**
 * V6.9 U1：系统设置的管理员验证取消后，当前页不得出现任何设置内容。
 *
 * 负责人新机器实测：进系统设置弹出密码框，点取消 / 关闭后仍停在系统设置界面。
 * 根因：驾驶舱「配置大模型 → 去配置」、任务中心「前往模型配置 →」、沙箱提示「前往训练沙箱」
 * 三个入口先 switchPage('page-settings')（门卫弹框并 return），随后另调 switchSettingsTab()
 * → renderSettings() → getPageContentEl() 取的是「当前页」容器，把整个设置页画进了别的页面。
 *
 * 本门从源码里取出真实的 switchPage / renderSettings 在隔离环境执行（未知全局一律吸收为桩），
 * 验证行为而不是写法；另加一条全仓普查：任何处理器都不得在 switchPage('page-settings') 后另调 switchSettingsTab。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/^﻿/, '');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

function extractFunction(src, header) {
  const start = src.indexOf(header);
  assert.ok(start >= 0, `源码中找不到 ${header}`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`${header} 括号不配对`);
}

/** 构造一个执行环境：显式给出的全局按值提供，其余全局一律返回可链式调用的吸收桩。 */
function makeEnv(explicit) {
  const sink = new Proxy(function () {}, {
    get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : sink),
    apply: () => sink,
    set: () => true,
  });
  return new Proxy(explicit, {
    has: () => true,
    get: (target, key) => {
      if (key in target) return target[key];
      if (key === Symbol.unscopables) return undefined;
      return key in globalThis ? globalThis[key] : sink; // 内建（String、JSON…）保持真实实现
    },
    set: (target, key, value) => { target[key] = value; return true; },
  });
}

function compile(code, names) {
  // eslint-disable-next-line no-new-func
  return new Function('env', `with (env) { ${code}\n return { ${names.join(', ')} }; }`);
}

async function main() {
  const app = read('src/renderer/app.js');
  const settings = read('src/renderer/pages/page-settings.js');
  const switchPageSrc = extractFunction(app, 'function switchPage(pageId');
  const renderSettingsSrc = extractFunction(settings, 'async function renderSettings(');

  function scenario({ unlocked, verifyOk }) {
    const modals = [];
    const rendered = [];
    const contentEls = {};
    const pageEl = id => ({
      id,
      querySelector: () => (contentEls[id] = contentEls[id] || { innerHTML: '' }),
      classList: { toggle() {}, add() {}, remove() {} },
    });
    const state = {
      currentPage: 'page-dashboard',
      _adminUnlocked: unlocked,
      ADMIN_PAGES: ['page-settings', 'page-license-center', 'page-design-gallery'],
      PAGE_FEATURE_KEYS: {},
      pageTitles: {},
      pageSubtitles: {},
      window: {},
      document: {
        getElementById: id => (id && id.indexOf('page-') === 0 ? pageEl(id) : null),
        querySelectorAll: () => [],
      },
      t: s => s,
      escapeHtml: s => String(s),
      icon: () => '',
      gwAction: Object.assign(() => '', { on: () => '' }),
      showModal: (title) => modals.push(title),
      closeModal: () => {},
      isPageAllowedForCurrentRole: () => true,
      isDesignGalleryAvailable: () => true,
      setTimeout: () => 0,
      console,
      renderCurrentPage: () => rendered.push(state.currentPage),
    };
    state.window.featureVisible = () => true;
    state.window.api = { auth: { verifyPassword: async () => verifyOk } };
    const env = makeEnv(state);
    const fns = compile(`${switchPageSrc}\n${renderSettingsSrc}\nfunction getPageContentEl(){ var p = document.getElementById(currentPage); return p ? p.querySelector('.content') : null; }`,
      ['switchPage', 'renderSettings'])(env);
    return { state, fns, modals, contentEls, rendered };
  }

  await test('未解锁时经三个入口的新写法进入：弹验证框、当前页不变、页签不被改动', async () => {
    const s = scenario({ unlocked: false, verifyOk: false });
    s.state.window.currentSettingsTab = 'appearance';
    s.fns.switchPage('page-settings', { settingsTab: 'model_config' });
    assert.deepStrictEqual(s.modals, ['管理员验证'], '必须弹出管理员验证');
    assert.strictEqual(s.state.currentPage, 'page-dashboard', '取消前当前页不得切到系统设置');
    assert.strictEqual(s.state.window.currentSettingsTab, 'appearance', '未解锁时不得改动设置页签');
  });

  await test('取消验证后即使有人调 renderSettings，也不会把设置页画进当前页', async () => {
    const s = scenario({ unlocked: false, verifyOk: false });
    s.fns.switchPage('page-settings', { settingsTab: 'model_config' });
    await s.fns.renderSettings();
    const dash = s.contentEls['page-dashboard'];
    assert.ok(!dash || dash.innerHTML === '', '驾驶舱容器里不得出现设置内容');
  });

  await test('验证通过后落到入口要求的页签', async () => {
    const s = scenario({ unlocked: false, verifyOk: true });
    s.fns.switchPage('page-settings', { settingsTab: 'model_config' });
    s.state.document.getElementById = id => (id === 'adminAuthPwd' ? { value: 'pw' } : (id && id.indexOf('page-') === 0 ? { querySelector: () => ({ innerHTML: '' }), classList: { toggle() {} } } : null));
    // 模拟「上次停在外观页签」的状态记忆：真实应用里它异步恢复，会盖掉入口指定的页签
    s.state.window.restorePageState = () => { s.state.window.currentSettingsTab = 'appearance'; };
    await s.state.window._adminAuthSubmit('page-settings');
    assert.strictEqual(s.state.currentPage, 'page-settings', '解锁后必须进入系统设置');
    assert.strictEqual(s.state.window.currentSettingsTab, 'model_config', '解锁后必须落到目标页签');
  });

  await test('普查：任何处理器都不得在 switchPage(\'page-settings\') 之后另调 switchSettingsTab', () => {
    const files = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'locales') walk(full); }
        else if (e.name.endsWith('.js')) files.push(full);
      }
    })(path.join(root, 'src', 'renderer'));
    const offenders = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (!/switchPage\(\s*['"]page-settings['"]/.test(line)) return;
        const after = lines.slice(index, index + 4).join('\n');
        if (/switchSettingsTab\(/.test(after)) offenders.push(`${path.relative(root, file)}:${index + 1}`);
      });
    }
    assert.ok(files.length > 50, `普查文件数异常：${files.length}`);
    assert.deepStrictEqual(offenders, [], `门后另调 switchSettingsTab：${offenders.join('、')}`);
  });

  console.log(`[V69-U1-SETTINGS-GATE] ${passed}/${passed + failed} 通过`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
