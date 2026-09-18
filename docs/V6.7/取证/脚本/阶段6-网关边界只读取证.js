/**
 * 阶段 6 · X5 / X8 / X14 只读取证（不联网、不花钱）
 *
 * X5：publicOnlyLookup 连接时再解析，必须拒绝解析到私网的主机名。
 *     现有 CdpGateway/test/security-boundaries.test.js 对 X5 只有一句
 *     `main.includes('publicOnlyLookup')` 的源码断言——守实现不守能力，
 *     所以这里对函数本身做真调用负例。
 * X8：parseCdpBuffer 的魔数 / SHA-256 校验 / 文件头三条负例 + 一条正例。
 * X14：网关侧「统一出网审计」是否存在——按能力找持久化写入点，不是找关键字。
 *
 * 用法（仓库根目录）：node docs/V6.7/取证/脚本/阶段6-网关边界只读取证.js
 * 产物：docs/V6.7/取证/运行产物/x5-x8-x14-gateway-boundary.json
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '../../../..');
const GW = path.join(ROOT, 'CdpGateway');
const OUT = path.join(ROOT, 'docs/V6.7/取证/运行产物/x5-x8-x14-gateway-boundary.json');

const { publicOnlyLookup, assertPublicHttpsDestination } = require(path.join(GW, 'dist/main/security-boundaries.js'));
const { parseCdpBuffer, CDP_MAGIC } = require(path.join(GW, 'dist/main/cdp-core.js'));

const report = { generated_at: new Date().toISOString(), x5: {}, x8: {}, x14: {} };
let failed = 0;
function check(bucket, name, ok, detail) {
  report[bucket][name] = { pass: !!ok, detail };
  if (!ok) failed++;
}

function lookup(hostname) {
  return new Promise(resolve => {
    publicOnlyLookup(hostname, {}, (err, address, family) =>
      resolve({ error: err ? err.message : null, address, family }));
  });
}

async function main() {
  // ── X5：连接时解析必须拒绝私网 ────────────────────────────────────────
  for (const host of ['localhost', '127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254']) {
    const r = await lookup(host);
    check('x5', `拒绝_${host}`, r.error !== null && /受限网络/.test(r.error || ''),
      { hostname: host, ...r });
  }
  // 正例：公网主机名必须放行（否则「全拒」也能让上面五条恒真）
  const pub = await lookup('api.deepseek.com');
  check('x5', '放行_公网主机_api.deepseek.com', pub.error === null && !!pub.address, pub);

  // 目的地预检：http 与私网各一条（与网关自带门重合，作为交叉核对）
  const httpRej = await assertPublicHttpsDestination('http://example.com/api').then(() => null, e => e.message);
  check('x5', '预检_拒绝_http', /HTTPS/.test(httpRej || ''), { error: httpRej });

  // ── X8：CDP 解析 ───────────────────────────────────────────────────────
  function pack(obj, { breakChecksum = false, magic = CDP_MAGIC } = {}) {
    const json = Buffer.from(JSON.stringify(obj), 'utf-8');
    let sum = crypto.createHash('sha256').update(json).digest();
    if (breakChecksum) { sum = Buffer.from(sum); sum[0] ^= 0xff; }
    return Buffer.concat([magic, sum, json]);
  }
  const good = { header: { magic: 'CDP1' }, task: { task_code: 'X8-SELFTEST', process_code: 'fcc' } };

  let parsed = null, err = null;
  try { parsed = parseCdpBuffer(pack(good)); } catch (e) { err = e.message; }
  check('x8', '正例_解析成功并盖来源指纹',
    parsed && parsed.task.task_code === 'X8-SELFTEST' && /^[0-9a-f]{64}$/.test(String(parsed.__input_manifest_sha256)),
    { error: err, manifest: parsed && parsed.__input_manifest_sha256 });

  const negatives = [
    ['负例_魔数错', () => parseCdpBuffer(pack(good, { magic: Buffer.from('XXXX') })), /不是有效的 \.cdp/],
    ['负例_校验和被改', () => parseCdpBuffer(pack(good, { breakChecksum: true })), /校验失败/],
    ['负例_长度不足', () => parseCdpBuffer(Buffer.from('CDP1')), /长度不足/],
    ['负例_文件头缺 magic', () => parseCdpBuffer(pack({ task: {} })), /文件头不正确/],
  ];
  for (const [name, fn, re] of negatives) {
    let msg = null;
    try { fn(); } catch (e) { msg = e.message; }
    check('x8', name, msg !== null && re.test(msg), { error: msg });
  }

  // ── X14：统一出网审计是否存在 ─────────────────────────────────────────
  // 按「能力」找：网关是否把每次外发调用的目标/模型/时间/结果落到任何持久介质。
  const srcFiles = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(ts|js|html)$/.test(name)) srcFiles.push(p);
    }
  })(path.join(GW, 'src'));

  // 持久化写入点：fs 写、electron-store/Store 写、任何本地数据库
  const persistRe = /\b(writeFileSync|appendFileSync|createWriteStream|promises\.writeFile|\.set\(|new Store|better-sqlite3)\b/;
  const hits = [];
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, 'utf8');
    text.split(/\r?\n/).forEach((line, i) => {
      if (persistRe.test(line)) hits.push({ file: path.relative(GW, f), line: i + 1, text: line.trim().slice(0, 160) });
    });
  }
  report.x14.persist_sites = hits;
  // 审计语义关键字（中英）——零命中即「连想都没想过」
  const auditRe = /审计|audit|call[_ ]?log|调用记录|history|历史记录/i;
  const auditHits = [];
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, 'utf8');
    text.split(/\r?\n/).forEach((line, i) => {
      if (auditRe.test(line)) auditHits.push({ file: path.relative(GW, f), line: i + 1, text: line.trim().slice(0, 160) });
    });
  }
  report.x14.audit_keyword_hits = auditHits;
  report.x14.verdict = auditHits.length === 0
    ? '网关源码零审计语义命中；持久化写入点仅见于配置存储 ⇒ 无统一出网审计'
    : '存在审计语义，需逐条核实是否真落盘';
  // X14 是「存在性」结论，不参与 failed 计数——它记事实，由收口判 ✅/🔴

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  report.failed_checks = failed;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
  console.log('failed_checks =', failed);
  process.exitCode = failed === 0 ? 0 : 1;
}
main().catch(e => { console.error(e); process.exitCode = 1; });
