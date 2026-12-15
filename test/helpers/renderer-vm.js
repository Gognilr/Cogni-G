'use strict';

/**
 * 渲染层页面脚本的 vm 测试夹具（node，无 Electron / DOM）。
 *
 * 渲染层是 Vanilla JS，靠一堆全局函数协作（t / icon / escapeHtml / gwAction / showModal …）。
 * 这里在 vm 沙盘里加载真实的页面脚本，把这些全局换成可观测的桩：
 *   · showModal / showToast / closeModal 的调用被记录，测试直接断言弹窗 HTML 与提示；
 *   · 沙盘里没有定义的全局标识符一律降级为「返回 undefined 的空函数」，页面脚本顶层不会因缺依赖而炸；
 *   · 需要控制的东西（window.api、document、当前用户等）由测试通过 `globals` 显式传入。
 * 用来断言「界面上到底渲染了什么、点了之后调用了哪些接口」，比静态字符串匹配更接近真实行为。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function makeGwAction() {
  const gwAction = (name, ...args) => `data-act="${name}" data-arg="${escapeHtml(args.length ? args.join(',') : '')}"`;
  gwAction.on = (evt, name, ...args) => `data-on-${evt}="${name}" data-arg="${escapeHtml(args.length ? args.join(',') : '')}"`;
  return gwAction;
}

/**
 * @param {string[]} files  相对仓库根目录的页面脚本，按加载顺序
 * @param {object} globals  覆盖/追加的全局（含 window.api 的桩）
 * @returns {{ window, actions, modals, toasts, context, run }}
 */
function loadRenderer(files, globals = {}) {
  const actions = {};
  const modals = [];
  const toasts = [];
  const known = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date, Number, String, Object, Array, Error, RegExp,
    parseInt, parseFloat, isFinite, isNaN, encodeURIComponent, decodeURIComponent, Map, Set, WeakMap,
    t: (key, params) => String(key).replace(/\{(\w+)\}/g, (_, k) => (params && params[k] != null ? params[k] : '')),
    escapeHtml,
    icon: () => '',
    gwAction: makeGwAction(),
    gwRegisterActions: (map) => Object.assign(actions, map),
    gwApiErr: (res, fallback) => (res && (res.errorMsg || res.error)) || fallback,
    showModal: (title, body, footer) => { modals.push({ title, body, footer }); },
    closeModal: () => {},
    showToast: (message, type) => { toasts.push({ message, type }); },
    ...globals,
  };
  const window = { ...(globals.window || {}) };
  known.window = window;
  window.window = window;
  for (const key of ['t', 'escapeHtml', 'icon', 'gwAction', 'gwRegisterActions', 'gwApiErr', 'showModal', 'closeModal', 'showToast']) {
    if (window[key] === undefined) window[key] = known[key];
  }
  const noop = function () { return undefined; };
  const sandbox = new Proxy(known, {
    has: (target, key) => typeof key === 'string' && key !== 'undefined' ? true : key in target,
    get: (target, key) => {
      if (key === Symbol.unscopables) return undefined;
      if (key in target) return target[key];
      if (key in window) return window[key];
      return typeof key === 'string' && /^[A-Za-z_$]/.test(key) ? undefined : undefined;
    },
    set: (target, key, value) => { target[key] = value; return true; },
  });
  // 未定义的全局函数调用：页面脚本里 `foo()` 会在 `get` 得到 undefined 后抛 TypeError。
  // 只对「调用位置」友好：把 window 上没有的名字包成空函数太激进，这里改为由测试显式提供所需全局。
  const context = vm.createContext(sandbox);
  for (const rel of files) {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInContext(source, context, { filename: rel });
  }
  // 页面脚本里 `window.foo = function` 与顶层 `function foo` 都要能被测试读到
  return {
    window, actions, modals, toasts, context, noop,
    call: (name, ...args) => {
      const fn = window[name] || context[name];
      if (typeof fn !== 'function') throw new Error(`页面脚本未导出函数：${name}`);
      return fn(...args);
    },
  };
}

module.exports = { loadRenderer, escapeHtml };
