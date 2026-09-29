'use strict';
/**
 * V6.8 Z1（2026-09-29 装机实测）：第二个实例不得执行启动副作用。
 *
 * 缺陷：`src/main/index.ts` 在拿不到单实例锁时只调用 `app.quit()`（异步），而 `app.whenReady()`
 * 的回调无条件注册 ⇒ 第二个实例照样跑完整启动：DB 健康快照、迁移检查、拉起自己的 ML 侧车，
 * 把正在使用的实例的侧车挤掉（日志：「[ML] 进程退出 (code=4294967295)，2000ms 后重启」紧跟一次完整启动）。
 * 用户在应用开着时再点一次快捷方式，模型治理页就变成「服务离线」。
 *
 * 判据（结构，而非文本拼写）：
 *   ① 单实例锁在模块顶层取得，且拿不到时退出；
 *   ② **每一个** ready 回调（whenReady().then / on('ready')）在任何其它语句之前先判 gotLock 并返回。
 * 反例自检：去掉守卫的回调必须被认出来。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');

function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** 返回每个 ready 回调体里第一条语句的文本。 */
function firstStatementsOfReadyCallbacks(code) {
  const out = [];
  const re = /app\.whenReady\(\)\.then\(\s*(?:async\s*)?\(\)\s*=>\s*\{|app\.on\(\s*'ready'\s*,\s*(?:async\s*)?\(\)\s*=>\s*\{/g;
  let m;
  while ((m = re.exec(code))) {
    const body = code.slice(m.index + m[0].length);
    const first = body.replace(/^\s+/, '').split(/;\s*\n|\n/)[0];
    out.push(first.trim());
  }
  return out;
}

const guardRe = /^if\s*\(\s*!gotLock\s*\)\s*return\b/;
let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`  ✓ ${name}`); };

check('探针自检：无守卫的 ready 回调能被认出来', () => {
  const bad = "app.whenReady().then(() => {\n  bootstrapApp();\n});";
  const good = "app.whenReady().then(() => {\n  if (!gotLock) return;\n  bootstrapApp();\n});";
  assert.strictEqual(guardRe.test(firstStatementsOfReadyCallbacks(stripComments(bad))[0]), false);
  assert.strictEqual(guardRe.test(firstStatementsOfReadyCallbacks(stripComments(good))[0]), true);
});

const code = stripComments(src);
check('单实例锁在顶层取得，拿不到时退出', () => {
  assert(/const\s+gotLock\s*=\s*app\.requestSingleInstanceLock\(\)/.test(code), '未找到单实例锁');
  assert(/if\s*\(\s*!gotLock\s*\)\s*\{\s*[^}]*app\.(quit|exit)\(/.test(code), '拿不到锁时必须退出');
});

check('每个 ready 回调第一条语句就是 gotLock 守卫（第二个实例不跑启动副作用）', () => {
  const firsts = firstStatementsOfReadyCallbacks(code);
  assert(firsts.length >= 1, '未找到 ready 回调，门自身失明');
  const unguarded = firsts.filter(s => !guardRe.test(s));
  assert.deepStrictEqual(unguarded, [], `以下 ready 回调没有先判 gotLock：${JSON.stringify(unguarded)}`);
});

console.log(`v68-z1-single-instance-guard: ${passed}/3 passed`);
