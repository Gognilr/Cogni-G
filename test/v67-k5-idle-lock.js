'use strict';

/*
 * V6.7 K5 · 空闲自动锁屏专项门（TC67-K5-IDLE-LOCK）
 *
 * ── 修的是什么 ───────────────────────────────────────────────────────────
 * `auto_lock_minutes` 是一个**死设置**：系统设置里有输入框、默认 30、
 * `settings-control-service` 里有 0–240 取值校验、能正常写进 `app_settings`——
 * 但全仓库**没有任何地方读它**。用户设了「30 分钟自动锁定」，实际永远不锁。
 * 这比没有这个设置更糟：它给了一个假的安全感。
 *
 * 本门第一条（K5-1）就是守这件事：**设置必须有真实消费点**。同类缺陷在本仓库
 * 出现过不止一次（许可证特性键漏登记 ⇒ 入口静默消失），判据都一样：
 * "界面上有" ≠ "接上了"。
 *
 * ── 为什么不能用 activity-monitor 的 idleMs() ────────────────────────────
 * 那个记的是"最后一次 IPC 调用距今多久"，是给后台重维护择时用的。用在锁屏上两头都错：
 * 人已经走了但后台任务还在打点 ⇒ 永远不锁；人正在读长报告一个 IPC 没发 ⇒ 被误锁。
 * 必须用 `powerMonitor.getSystemIdleTime()`——操作系统级键鼠空闲，正是"有没有人在
 * 碰这台机器"这个问题本身的答案。K5-8 守住这条，防止有人"顺手复用现成的 idleMs()"。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
let passed = 0;
function ok() { passed += 1; }

const idleSource = fs.readFileSync(path.join(root, 'src', 'main', 'idle-lock.ts'), 'utf8');
const indexSource = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
const settingsPage = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-settings.js'), 'utf8');

/** 去注释后再断言——注释里写了被禁止的写法，匹配到注释就是恒真。 */
function executable(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(line => !/^\s*(\/\/|\*)/.test(line))
    .join('\n');
}
const idleExec = executable(idleSource);
const indexExec = executable(indexSource);

// ════ 第一组：设置不再是死的 ═════════════════════════════════════════════

// K5-1 设置项确有真实消费点（这条就是本项的存在理由）。
{
  assert(/auto_lock_minutes/.test(settingsPage), 'K5-1：设置界面不再提供 auto_lock_minutes？');
  assert(/AUTO_LOCK_SETTING_KEY = 'auto_lock_minutes'/.test(idleExec),
    'K5-1：idle-lock 未声明它消费的设置键');
  assert(/settingsRepository\.get\(AUTO_LOCK_SETTING_KEY\)/.test(indexExec),
    'K5-1：没有任何地方真正读取 auto_lock_minutes——"界面上有"不等于"接上了"');
  ok();
}

// K5-2 监视器确实在应用启动时被启动。
{
  assert(/startIdleLockWatcher\(\{/.test(indexExec), 'K5-2：主进程未启动空闲监视器');
  ok();
}

// K5-3 锁屏动作三件事齐全：清登录态、通知渲染进程、写审计。
{
  const lockFn = indexExec.match(/lock: \(reason: IdleLockReason\) => \{[\s\S]*?\n      \},/);
  assert(lockFn, 'K5-3：未找到锁屏实现');
  assert(/setIsAuthenticated\(false\)/.test(lockFn[0]), 'K5-3：未清除已登录态');
  assert(/webContents\.send\('app:lock'\)/.test(lockFn[0]), 'K5-3：未通知渲染进程锁屏');
  assert(/action_code: 'SESSION_AUTO_LOCKED'/.test(lockFn[0]), 'K5-3：未写审计');
  ok();
}

// K5-4 审计写失败不得回滚锁屏——防护动作不能因为留痕失败而不做。
{
  const lockFn = indexExec.match(/lock: \(reason: IdleLockReason\) => \{[\s\S]*?\n      \},/)[0];
  const lockIdx = lockFn.indexOf('setIsAuthenticated(false)');
  const auditIdx = lockFn.indexOf("action_code: 'SESSION_AUTO_LOCKED'");
  assert(lockIdx >= 0 && auditIdx > lockIdx,
    'K5-4：必须先锁再写审计，且审计失败只记日志——否则审计表一出问题，机器反而不锁了');
  assert(/catch \(error\)/.test(lockFn.slice(auditIdx)), 'K5-4：审计失败未被兜住');
  ok();
}

// ════ 第二组：判定语义（纯函数，直接跑）═══════════════════════════════════

const { normalizeAutoLockMinutes, shouldLock, AUTO_LOCK_DISABLED, AUTO_LOCK_MAX_MINUTES } =
  require(path.join(root, 'dist', 'main', 'idle-lock'));

// K5-5 非法/越界配置一律按"关闭"处理，不按默认值。
{
  for (const bad of [undefined, null, '', '   ', 'abc', NaN, -1, 0, '0', 1.5, '1.5',
    AUTO_LOCK_MAX_MINUTES + 1, 100000]) {
    assert.strictEqual(normalizeAutoLockMinutes(bad), AUTO_LOCK_DISABLED,
      `K5-5：非法配置 ${JSON.stringify(bad)} 必须按关闭处理——"读不出来就帮你锁"会造成无法解释的突然锁屏`);
  }
  assert.strictEqual(normalizeAutoLockMinutes(30), 30, 'K5-5：合法值被改写');
  assert.strictEqual(normalizeAutoLockMinutes('15'), 15, 'K5-5：字符串数字未被接受');
  assert.strictEqual(normalizeAutoLockMinutes(AUTO_LOCK_MAX_MINUTES), AUTO_LOCK_MAX_MINUTES,
    'K5-5：上限值本身应当合法');
  ok();
}

// K5-6 未登录不锁、关闭时不锁。
{
  assert.strictEqual(shouldLock(30, 999999, false), false, 'K5-6：未登录时不该锁');
  assert.strictEqual(shouldLock(0, 999999, true), false, 'K5-6：配置为 0（关闭）时不该锁');
  ok();
}

// K5-7 阈值判定：差一秒不锁，到点就锁。
{
  assert.strictEqual(shouldLock(30, 30 * 60 - 1, true), false, 'K5-7：未到阈值不该锁');
  assert.strictEqual(shouldLock(30, 30 * 60, true), true, 'K5-7：到达阈值必须锁');
  assert.strictEqual(shouldLock(30, 30 * 60 + 1, true), true, 'K5-7：超过阈值必须锁');
  // 取不到空闲时长（-1）时不锁：宁可不锁，也不能因为读不到就乱锁。
  assert.strictEqual(shouldLock(30, -1, true), false, 'K5-7：空闲时长不可用时不该锁');
  ok();
}

// ════ 第三组：信号来源与健壮性 ═══════════════════════════════════════════

// K5-8 必须用操作系统键鼠空闲，不得复用 activity-monitor 的 IPC 打点。
{
  assert(/powerMonitor\.getSystemIdleTime\(\)/.test(idleExec),
    'K5-8：未使用 powerMonitor.getSystemIdleTime()');
  assert(!/activity-monitor|idleMs\(\)|IDLE_THRESHOLD_MS/.test(idleExec),
    'K5-8：锁屏判定复用了 activity-monitor 的"最后一次 IPC"打点——'
    + '人走了但后台还在打点会永远不锁，人在读长报告会被误锁，两头都错');
  ok();
}

// K5-9 系统锁屏 / 挂起两个强信号直接锁，不等计时。
{
  assert(/powerMonitor\.on\('lock-screen'/.test(idleExec), 'K5-9：未监听系统锁屏');
  assert(/powerMonitor\.on\('suspend'/.test(idleExec), 'K5-9：未监听系统挂起');
  ok();
}

// K5-10 重复启动不叠计时器，且计时器 unref（不得阻止应用退出）。
{
  assert(/export function startIdleLockWatcher[\s\S]*?stopIdleLockWatcher\(\);/.test(idleExec),
    'K5-10：重复启动未先停旧计时器，热重载/重连会叠出多个');
  assert(/timer\.unref\(\)/.test(idleExec),
    'K5-10：计时器未 unref——会让应用关闭时多等一个轮询周期');
  ok();
}

// K5-11 监视器自身异常不得把主进程带崩。
{
  const check = idleExec.match(/const check = \(\): void => \{[\s\S]*?\n  \};/);
  assert(check, 'K5-11：未找到轮询体');
  assert(/catch \(error\)/.test(check[0]),
    'K5-11：轮询体没有兜底——锁屏是附加防护，不是运行前提，它出错不能拖垮主进程');
  ok();
}

// K5-12 渲染侧必须真的在听 'app:lock'——主进程发了没人接，等于没锁（K1 犯过同型错）。
{
  const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
  assert(/ipcRenderer\.on\('app:lock'/.test(preload), 'K5-12：preload 未桥接 app:lock');
  // 监听注册点长在 page-settings.js 的 DOMContentLoaded 里（该文件是顶层脚本、非懒加载），
  // 位置略怪但确实在应用启动时就注册。这里钉住它，免得哪天被挪进真正的懒加载分支。
  const registrations = ['src/renderer/pages/page-settings.js', 'src/renderer/app.js']
    .map(rel => fs.readFileSync(path.join(root, rel), 'utf8'))
    .filter(source => /window\.api\.onLockApp\(/.test(source));
  assert(registrations.length >= 1,
    'K5-12：渲染层没有任何地方注册 onLockApp——主进程锁了，界面照样把机密数据摆在屏幕上');
  ok();
}

console.log(`TC67-K5 通过：${passed}/12`);
