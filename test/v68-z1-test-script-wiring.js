'use strict';
/**
 * V6.8 Z1：test:* 脚本必须接进某条链。
 *
 * 2026-09-27 装机验收发现 O1 数值标记层的回归（test:v60-o1-llm-output-policy）自 V6.0 起从未被
 * 任何链调用；随后普查出另外 18 条同类孤儿（V6.2 的 G4/I5–I7/W1–W3/H1/H2/H4、网关 E2E 等）。
 * 其中两条早已红了没人知道：I7 同毫秒写入按随机 run_id 排序，网关 E2E 还在测已下线的旧架构。
 * 交付时手工跑一次写进完成记录、却不接链——门就只守住了交付那一天。
 *
 * 判据：从链根（verify / verify:body / verify:econ / verify:nightly / verify:release /
 * verify:v65-delivery / ci:*）出发，沿 `npm run X` 与被调用脚本/测试文件里出现的测试文件名传递，
 * 每条 test:* 要么自身可达，要么它调用的测试文件全都可达（例：R22–R30 由 R6 交付门按文件名调用）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ROOT_SCRIPT_RE = /^(verify(:.*)?|ci:.*)$/;
const FILE_RE = /((?:test|scripts|CdpGateway\/test)\/[\w./-]+\.(?:c?js|py))/g;

function computeOrphans(scripts, readFile) {
  const reachScripts = new Set();
  const reachFiles = new Set();
  const scriptQueue = Object.keys(scripts).filter(k => ROOT_SCRIPT_RE.test(k));
  const fileQueue = [];
  const reachedText = [];
  const pumpScript = k => {
    if (reachScripts.has(k) || !scripts[k]) return;
    reachScripts.add(k);
    const cmd = scripts[k].replace(/\\/g, '/');
    for (const m of cmd.matchAll(/npm run ([\w:.-]+)/g)) scriptQueue.push(m[1]);
    for (const m of cmd.matchAll(FILE_RE)) fileQueue.push(m[1]);
  };
  while (scriptQueue.length || fileQueue.length) {
    while (scriptQueue.length) pumpScript(scriptQueue.pop());
    const f = fileQueue.pop();
    if (!f || reachFiles.has(f)) continue;
    reachFiles.add(f);
    const text = readFile(f);
    reachedText.push(text);
    // 被调用文件里写到的测试文件名（path.join(ROOT,'test','x.js') / runSpawnedGate('x.js')）。
    // 只认真正会拉起子进程的文件——否则任何在注释或断言里提到文件名的测试都会把它「接上链」。
    if (/\b(spawnSync|spawn|execFileSync|execFile|fork)\s*\(|runSpawnedGate\s*\(/.test(text)) {
      for (const m of text.matchAll(/['"`]([\w.-]+\.(?:c?js|py))['"`]/g)) {
        for (const dir of ['test', 'scripts']) if (readFile(`${dir}/${m[1]}`)) fileQueue.push(`${dir}/${m[1]}`);
      }
    }
    for (const m of text.matchAll(FILE_RE)) fileQueue.push(m[1]);
    for (const m of text.matchAll(/['"`](test:[\w:.-]+)['"`]/g)) scriptQueue.push(m[1]);
  }
  return Object.keys(scripts).filter(k => {
    if (!k.startsWith('test:') || reachScripts.has(k)) return false;
    const files = [...scripts[k].replace(/\\/g, '/').matchAll(FILE_RE)].map(m => m[1]);
    return !(files.length && files.every(f => reachFiles.has(f)));
  });
}

const SELF = 'test/' + path.basename(__filename);
// 本守卫自身的文本里写着探针名与被摘除的门名，不能参与「被提及即可达」的传递。
const readRepoFile = rel => { if (rel === SELF) return '// self'; try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return ''; } };
const scripts = JSON.parse(readRepoFile('package.json')).scripts;
let passed = 0;

// ① 仓库现状：零孤儿
const orphans = computeOrphans(scripts, readRepoFile);
assert.deepStrictEqual(orphans, [], `以下 test 脚本没有接进任何链（接进 verify:body / verify:econ 等，或删除）：\n  ${orphans.join('\n  ')}`);
passed++;

// ② 反例：新增一条不接链的 test 脚本必须被抓出
{
  const injected = { ...scripts, 'test:zz-z1-orphan-probe': 'node test/zz-z1-orphan-probe.js' };
  const probeRead = rel => rel === 'test/zz-z1-orphan-probe.js' ? '// probe' : readRepoFile(rel);
  assert.deepStrictEqual(computeOrphans(injected, probeRead), ['test:zz-z1-orphan-probe'], '未接链的新脚本必须被报出');
  passed++;
}

// ③ 反例：把本轮接进链的一条摘掉，必须重新变成孤儿
{
  const pruned = { ...scripts, 'verify:body': scripts['verify:body'].replace('npm run test:v62-i5-golden && ', '') };
  assert.notStrictEqual(pruned['verify:body'], scripts['verify:body'], '探针前提：verify:body 里必须含 test:v62-i5-golden');
  assert.deepStrictEqual(computeOrphans(pruned, readRepoFile), ['test:v62-i5-golden'], '从链上摘掉的门必须被报出');
  passed++;
}

// ④ 本守卫自身必须在链上
assert(scripts['verify:body'].includes('npm run test:v68-z1-test-script-wiring'), '本守卫必须接进 verify:body');
passed++;

console.log(`v68-z1-test-script-wiring: ${passed}/4 passed`);
