#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * V6.4 B1：preload 二次验证透传门。
 *
 * 起因——「设为默认模型」提示成功但默认模型从不改变。根因不是业务逻辑，而是
 * 契约在三处自相矛盾：
 *   ①`IPC_POLICIES` 声明 `model:setDefaultProvider` 需要 step-up；
 *   ②handler 调用 `consumeCapabilityOrErr(capabilityToken, …)`；
 *   ③preload 的桥接函数**根本没有 capabilityToken 形参**，token 永远是 undefined。
 * 于是该通道 100% 返回 `CAPABILITY_REQUIRED`，渲染层再误判成成功。
 *
 * 本门守的能力是：**凡是 preload 暴露给渲染层、且策略表声明需要 step-up 的通道，
 * 桥接函数必须把 capability token 透传下去。** 它不检查某个具体函数名或某处
 * 硬编码字符串——策略表新增一条 step-up 通道、或有人给 preload 补一个新桥接，
 * 都会自动纳入检查范围。
 *
 * 只查 preload 暴露的通道：不在 preload 里的 handler 属于主进程内部调用
 * （backend_only），token 由主进程自己提供，不在本门范围。
 *
 * 用法：node scripts/preload-stepup-token-gate.js [--json] [--self-test]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const POLICY_PATH = path.join(ROOT, 'src', 'main', 'ipc-capabilities.ts');
const PRELOAD_PATH = path.join(ROOT, 'src', 'main', 'preload.ts');

/** 从策略表抽出所有声明了 stepUp 的通道名。 */
function stepUpChannels(policyText) {
  const channels = [];
  const re = /'([a-zA-Z0-9_.:-]+)'\s*:\s*\{[^}]*stepUp\s*:\s*'(single_use|session)'[^}]*\}/g;
  let match;
  while ((match = re.exec(policyText))) channels.push({ channel: match[1], stepUp: match[2] });
  return channels;
}

/**
 * 在 preload 中找到调用该 channel 的桥接行，并判定它是否真的把 token 透传下去。
 *
 * 【为什么不认死 `capabilityToken` 这个名字】首版就是这么写的，结果 11 条告警里
 * 8 条是误报——仓库里既有的合规写法用的是 `token?: string`，还有一条把 token 放在
 * 单个对象入参的类型里（`{ …, capabilityToken: string }`）随对象整体转发。门要守的
 * 能力是"token 有没有被转发"，不是"形参有没有叫某个名字"，所以按下面两种形态判定：
 *   ①有名字含 token 的形参 → 该标识符必须出现在 invoke 实参里（防"声明了却忘了传"）；
 *   ②没有独立 token 形参，但某个形参的类型注解里带 capabilityToken → 该形参必须被
 *     整体转发给 invoke（对象携带式）。
 */
function preloadBridges(preloadText, channel) {
  const needle = `'${channel}'`;
  return preloadText.split(/\r?\n/).map((line, index) => ({ line, lineNo: index + 1 }))
    .filter(item => item.line.includes(needle))
    .map(item => {
      const arrow = item.line.indexOf('=>');
      const head = arrow >= 0 ? item.line.slice(0, arrow) : '';
      const paramsMatch = head.match(/\(([\s\S]*)\)\s*$/);
      const paramList = paramsMatch ? splitParams(paramsMatch[1]) : [];
      const invokeArgs = item.line.slice(item.line.indexOf(needle) + needle.length);

      const tokenParam = paramList.find(p => /token/i.test(p.name));
      if (tokenParam) {
        const passed = new RegExp(`\\b${escapeRegExp(tokenParam.name)}\\b`).test(invokeArgs);
        return { ...item, ok: passed, reason: passed ? null : `形参 \`${tokenParam.name}\` 声明了但没有传给 invoke` };
      }
      const carrier = paramList.find(p => /capabilityToken/.test(p.type));
      if (carrier) {
        const passed = new RegExp(`\\b${escapeRegExp(carrier.name)}\\b`).test(invokeArgs);
        return { ...item, ok: passed, reason: passed ? null : `入参 \`${carrier.name}\` 的类型带 capabilityToken，但该入参没有转发给 invoke` };
      }
      return { ...item, ok: false, reason: '桥接函数既没有 token 形参，也没有携带 capabilityToken 的入参' };
    });
}

/** 按顶层逗号拆形参，忽略括号/尖括号/花括号内部的逗号（对象与泛型类型注解里都有）。 */
function splitParams(text) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if ('([{<'.includes(ch)) depth += 1;
    else if (')]}>'.includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts.map(part => {
    const colon = part.indexOf(':');
    const name = (colon >= 0 ? part.slice(0, colon) : part).replace(/[?\s]/g, '');
    const type = colon >= 0 ? part.slice(colon + 1) : '';
    return { name, type };
  }).filter(p => p.name);
}

function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function collect(policyText, preloadText) {
  const violations = [];
  let exposed = 0;
  for (const { channel, stepUp } of stepUpChannels(policyText)) {
    const bridges = preloadBridges(preloadText, channel);
    if (!bridges.length) continue; // 未暴露给渲染层，不在本门范围
    exposed += 1;
    for (const bridge of bridges) {
      if (bridge.ok) continue;
      violations.push({ channel, stepUp, lineNo: bridge.lineNo, reason: bridge.reason });
    }
  }
  return { exposed, violations };
}

function runSelfTest() {
  const policy = "'a:x': { auth: 'login', stepUp: 'single_use', capabilityOp: 'a.x' },\n"
    + "'b:y': { auth: 'login', stepUp: 'session', capabilityOp: 'b.y' },\n"
    + "'c:z': { auth: 'login', capabilityOp: 'c.z' },\n";

  // 合规夹具刻意覆盖仓库里真实存在的三种写法：`capabilityToken` 具名、`token` 简称、
  // 以及把 token 放进单个对象入参的类型里随对象整体转发。首版门只认第一种，
  // 结果 11 条告警里 8 条是误报——这三条夹具就是防止再退回那个状态的。
  const good = "x: (id: string, capabilityToken?: string) => ipcRenderer.invoke('a:x', id, capabilityToken),\n"
    + "y: (params: unknown, token?: string) => ipcRenderer.invoke('b:y', params, token),\n"
    + "z: (id: string) => ipcRenderer.invoke('c:z', id),\n";
  const goodResult = collect(policy, good);
  if (goodResult.violations.length) throw new Error(`自检：合规夹具误报 ${JSON.stringify(goodResult.violations)}`);
  if (goodResult.exposed !== 2) throw new Error(`自检：应只统计 2 个已暴露的 step-up 通道，实际 ${goodResult.exposed}`);

  const carrier = "x: (p: { id: string; capabilityToken: string }) => ipcRenderer.invoke('a:x', p),\n"
    + "y: (params: unknown, token?: string) => ipcRenderer.invoke('b:y', params, token),\n";
  if (collect(policy, carrier).violations.length) {
    throw new Error('自检：对象携带式 token 被误判为违规');
  }

  // 反例①：完全没有 token 形参（这正是 model:setDefaultProvider 的实际形态）
  const missing = "x: (id: string) => ipcRenderer.invoke('a:x', id),\n";
  if (!collect(policy, missing).violations.some(v => v.channel === 'a:x')) {
    throw new Error('自检：未拦截"缺 token 形参"');
  }
  // 反例②：声明了形参却忘了传——比反例①更隐蔽，签名看着对
  const declaredNotPassed = "x: (id: string, capabilityToken?: string) => ipcRenderer.invoke('a:x', id),\n";
  const declaredResult = collect(policy, declaredNotPassed);
  if (!declaredResult.violations.some(v => v.channel === 'a:x' && v.reason.includes('没有传给 invoke'))) {
    throw new Error('自检：未拦截"声明了形参但没传"');
  }
  // 反例②b：对象携带式里对象本身没被转发
  const carrierNotPassed = "x: (p: { id: string; capabilityToken: string }, id: string) => ipcRenderer.invoke('a:x', id),\n";
  if (!collect(policy, carrierNotPassed).violations.some(v => v.channel === 'a:x')) {
    throw new Error('自检：未拦截"携带 token 的入参没被转发"');
  }
  // 反例③：策略表新增 step-up 通道时必须自动纳入，不能靠人工维护名单
  const grown = `${policy}'d:w': { auth: 'login', stepUp: 'single_use', capabilityOp: 'd.w' },\n`;
  const grownPreload = `${good}w: (id: string) => ipcRenderer.invoke('d:w', id),\n`;
  if (!collect(grown, grownPreload).violations.some(v => v.channel === 'd:w')) {
    throw new Error('自检：策略表新增的 step-up 通道没有被自动纳入');
  }
  console.log('[preload-stepup-token-gate] 自检通过：缺形参、声明未传、策略表新增三类均会被拦截。');
}

function main() {
  if (process.argv.includes('--self-test')) return runSelfTest();
  const { exposed, violations } = collect(fs.readFileSync(POLICY_PATH, 'utf8'), fs.readFileSync(PRELOAD_PATH, 'utf8'));
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ exposed, violations }, null, 2));
  }
  if (violations.length) {
    console.error(`[preload-stepup-token-gate] 失败：${violations.length} 个需要二次验证的通道在 preload 里丢掉了 capability token。`);
    console.error('这类缺陷的表现是"操作永远失败"，且极易被渲染层误判成成功——必须在 preload 补形参并透传。');
    for (const v of violations) {
      console.error(`- ${v.channel}（stepUp=${v.stepUp}）@ src/main/preload.ts:${v.lineNo} —— ${v.reason}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`[preload-stepup-token-gate] 通过：${exposed} 个暴露给渲染层的 step-up 通道全部透传 capability token。`);
}

main();
