'use strict';

/*
 * V6.7 K15 · 登录遮罩竞态门（TC67-K15-LOGIN-OVERLAY-RACE）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 真机实测：后端认证通过、审计写了 `LOGIN_SUCCESS`、`currentUserInfo` 已是 admin、
 * 主界面也渲染好了（当前页已恢复），**但登录遮罩一直盖在上面不消失**，
 * 而且 `authError` 是空的——用户看到的是「密码明明对了却进不去」，
 * 没有任何可据以判断的信息，只能杀进程重来。
 *
 * 拦截 `authOverlay.style.display` 的写入抓调用栈，两行就定位了：
 *   [0] display=none  at window.submitAuth (app.js:2442)   ← 登录成功，遮罩收起
 *   [1] display=flex  at initAuth          (app.js:2266)   ← 紧接着又被设回来
 *
 * `initAuth()` 由 `DOMContentLoaded` 触发，中间 `await window.api.auth.hasUsers()`。
 * 若用户在它返回之前就提交了登录，这段回调就会在**登录成功之后**执行，
 * 把已经收起的遮罩重新显示出来。**异步回调回来后没有重新检查前提是否仍然成立**，
 * 是竞态的教科书形态。
 *
 * 为什么此前一直没暴露：库越大 `hasUsers()` 越慢，竞态窗口越宽。
 * 首客验收重导工艺包后库变大，它就从偶发变成了必现——也就是说，
 * **这个缺陷会随着客户数据增长而变得越来越容易触发**。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * 守"异步回调改 UI 之前必须重检前提"，而不是守某一行长什么样。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');

let passed = 0;
function ok() { passed += 1; }

/** 去注释后再断言——本修复的注释里原样引用了缺陷行，匹配到注释就是恒真。 */
const exec = appSource
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*)/.test(line))
  .join('\n');

function fn(name) {
  const m = exec.match(new RegExp('function ' + name + '\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}'));
  assert(m, `K15 夹具：未找到 ${name}`);
  return m[0];
}

const initAuth = fn('initAuth');

// K15-1 initAuth 在 await 之后、动 UI 之前，必须先检查是否已登录。
{
  const awaitIdx = initAuth.indexOf('await window.api.auth.hasUsers()');
  assert(awaitIdx >= 0, 'K15-1：initAuth 里的 hasUsers 调用不见了');
  const guardIdx = initAuth.indexOf('if (currentUserInfo) return;');
  assert(guardIdx > awaitIdx,
    'K15-1：await 之后缺少"已登录则直接返回"的前提重检——'
    + '缺了它，晚到的回调会把已经收起的登录遮罩重新盖回界面上，且没有任何错误提示');
  const showIdx = initAuth.indexOf("overlay.style.display = 'flex'");
  assert(showIdx > guardIdx,
    'K15-1：前提重检必须在把遮罩设为可见之前，否则挡不住任何事');
  ok();
}

// K15-2 submitAuth 必须在隐藏遮罩之前就设好 currentUserInfo——
//       否则 K15-1 那道守卫在关键时刻读到的是空值，等于没有。
{
  const submit = exec.match(/window\.submitAuth = async function[\s\S]*?\n\};/);
  assert(submit, 'K15-2：未找到 submitAuth');
  const assignIdx = submit[0].indexOf('currentUserInfo = res.data');
  const hideIdx = submit[0].indexOf("getElementById('authOverlay').style.display = 'none'");
  assert(assignIdx >= 0 && hideIdx >= 0, 'K15-2：赋值或隐藏语句不见了');
  assert(assignIdx < hideIdx,
    'K15-2：currentUserInfo 必须在隐藏遮罩之前赋值——K15-1 的守卫正是靠它判断"已经登录过了"');
  ok();
}

// K15-3 晚到的回调不得抢焦点：用户可能正在输密码。
{
  assert(/overlay\.contains\(active\)/.test(initAuth),
    'K15-3：代为聚焦前没有检查焦点是否已在遮罩内——'
    + '回调晚到时会把光标从密码框拽回用户名框，表现为"打着字突然跳格"');
  ok();
}

// K15-4 隐藏遮罩这件事只应有一个出口，别再长出第二处各写各的。
{
  const hides = (exec.match(/getElementById\('authOverlay'\)\.style\.display = 'none'/g) || []).length;
  assert.strictEqual(hides, 1,
    `K15-4：隐藏 authOverlay 的写法出现了 ${hides} 处——多处各写各的迟早在某条路径上漏掉`);
  ok();
}

// K15-5 反向保证：未登录时该显示还是要显示，别把门修成"永远不显示登录框"。
{
  assert(/if \(hasUsers\) \{[\s\S]*?overlay\.style\.display = 'flex'/.test(initAuth),
    'K15-5：有用户时必须显示登录表单');
  assert(/\} else \{[\s\S]*?overlay\.style\.display = 'flex'/.test(initAuth),
    'K15-5：无用户时必须显示初始化表单');
  ok();
}

console.log(`TC67-K15 通过：${passed}/5`);
