#!/usr/bin/env node
'use strict';
/**
 * 工智策许可证制作工具（CLI 可执行版）
 * 编译为 exe：cd scripts && npx pkg license-tool.js --targets node18-win-x64 --output license-tool.exe
 */
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const readline = require('readline');
const os = require('os');

// ── 密钥文件路径（exe 同目录） ─────────────────────────────────────────────
const TOOL_DIR   = path.dirname(process.execPath || __filename);
const KEY_DIR    = path.join(TOOL_DIR, '.keys');
const PRIV_FILE    = path.join(KEY_DIR, 'license_private.pem');
const PUB_FILE     = path.join(KEY_DIR, 'license_public_b64.txt');
const RECORDS_FILE = path.join(KEY_DIR, 'issued_licenses.json');  // 颁发记录

// ── 终端工具 ──────────────────────────────────────────────────────────────
const c = {
  reset: '\x1b[0m', bold: '\x1b[1m',
  green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m',
};
const p = (m) => process.stdout.write(m + '\n');
const ok   = (m) => p('  ' + c.green + '✓ ' + c.reset + m);
const warn = (m) => p('  ' + c.yellow + '⚠ ' + c.reset + m);
const err  = (m) => p('  ' + c.red   + '✗ ' + c.reset + m);
const info = (m) => p('  ' + c.cyan  + 'ℹ ' + c.reset + m);

// ── 颁发记录工具 ──────────────────────────────────────────────────────────
function loadRecords() {
  if (!fs.existsSync(RECORDS_FILE)) return [];
  try { return JSON.parse(fs.readFileSync(RECORDS_FILE, 'utf-8')); } catch { return []; }
}
function saveRecord(record) {
  fs.mkdirSync(KEY_DIR, { recursive: true });
  const records = loadRecords();
  records.push(record);
  fs.writeFileSync(RECORDS_FILE, JSON.stringify(records, null, 2));
}
// ──────────────────────────────────────────────────────────────────────────

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(resolve => rl.question('  ' + q, resolve));

// ── 功能定义 ─────────────────────────────────────────────────────────────
const TIERS = { '1': 'standard', '2': 'enterprise', '3': 'flagship' };
// V5.1 G1 落地瘦身·模块分层显隐版本映射（三键 econ.advanced/scaleup/doe）：
//   标准版 = 不含三键（核心闭环 + 图谱 + 规则 + 经济快速核算/核算总览）
//   企业版 = + econ.advanced（经济中心 What-if/替代/寻优/碳排解锁）
//   旗舰版 = 全含（+ scaleup 放大中心 + doe DOE 中心整页）
// 兼容红线：这三键只驱动前端 UI 显隐；无有效许可证（开发/演示态）= 全显不黑屏
//   （语义定稿见 license-service.ts LicenseFeature 注释 + V5.1 list.md「Opus 契约定稿 · G1」）。
const TIER_FEATURES = {
  standard:   ['ml.train', 'offline.cdp'],
  enterprise: ['ml.train', 'offline.cdp', 'multi.model.dispatch', 'econ.advanced'],
  flagship:   ['ml.train', 'offline.cdp', 'multi.model.dispatch', 'advanced.analytics',
               'econ.advanced', 'scaleup', 'doe'],
};

async function setupKeys() {
  p('\n' + c.bold + '═ 步骤 1/2：生成密钥对 ═' + c.reset);
  if (fs.existsSync(PRIV_FILE)) {
    warn('私钥文件已存在：' + PRIV_FILE);
    const ans = await ask('重新生成将使现有许可证全部失效，确认重新生成？(y/N) ');
    if (ans.trim().toLowerCase() !== 'y') { p('已取消。'); return; }
  }
  fs.mkdirSync(KEY_DIR, { recursive: true });
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pubB64  = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  fs.writeFileSync(PRIV_FILE, privPem, { mode: 0o600 });
  fs.writeFileSync(PUB_FILE,  pubB64);
  ok('私钥已保存：' + PRIV_FILE);
  p('');
  p(c.bold + '  公钥 Base64（粘贴到 license-service.ts 里的 LICENSE_PUBLIC_KEY_B64）：' + c.reset);
  p(c.cyan + '  ' + pubB64 + c.reset);
  p('');
  warn('重要：请立即备份 ' + KEY_DIR + ' 目录到安全位置！');
}

async function makeLicense() {
  p('\n' + c.bold + '═ 制作许可证 ═' + c.reset);
  if (!fs.existsSync(PRIV_FILE)) {
    err('找不到私钥，请先选择「1. 首次配置 - 生成密钥对」');
    return;
  }
  // 版本
  p('\n  版本选择：');
  p('    1. 标准版 Standard  （ml.train, offline.cdp）');
  p('    2. 企业版 Enterprise（+ multi.model.dispatch, econ.advanced）');
  p('    3. 旗舰版 Flagship  （+ advanced.analytics, scaleup, doe）');
  const tierChoice = (await ask('选择版本 [1/2/3，默认 2]：')).trim() || '2';
  const tier = TIERS[tierChoice] || 'enterprise';
  const features = TIER_FEATURES[tier];

  // 被授权方
  const licensee = (await ask('被授权方名称（公司/个人）：')).trim() || '工智策用户';

  // 有效期
  const daysStr = (await ask('有效天数 [默认 365]：')).trim() || '365';
  const days    = parseInt(daysStr, 10) || 365;
  const expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();

  // 机器绑定
  const bindMachine = (await ask('是否绑定到当前机器？(y/N) ')).trim().toLowerCase() === 'y';
  let machineFingerprint = undefined;
  if (bindMachine) {
    // 用与主程序相同的算法：CPU型号 + 主板 UUID
    try {
      const cpuModel = os.cpus()[0]?.model || 'unknown';
      const { execSync } = require('child_process');
      let uuid = 'unknown';
      if (process.platform === 'win32') {
        try { uuid = execSync('powershell -NoProfile -Command "(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID"', { timeout: 4000, encoding: 'utf-8' }).toString().trim(); } catch(e) {}
      }
      machineFingerprint = crypto.createHash('md5').update(cpuModel + '|' + uuid).digest('hex');
      info('当前机器指纹：' + machineFingerprint);
    } catch(e) { warn('获取机器指纹失败：' + e.message); }
  }

  // 构建 payload
  const payload = {
    version:    1,
    tier,
    licensee,
    features,
    issued_at:  new Date().toISOString(),
    expires_at: expiresAt,
    grace_days: 7,
  };
  if (machineFingerprint) payload.machine_fingerprint = machineFingerprint;

  // 签名（与 license-service.ts _verifyAndParse 保持一致：对原始 JSON bytes 签名）
  const privPem       = fs.readFileSync(PRIV_FILE, 'utf-8');
  const privateKey    = crypto.createPrivateKey(privPem);
  const payloadBytes  = Buffer.from(JSON.stringify(payload));   // 原始 JSON bytes
  const payloadB64    = payloadBytes.toString('base64');         // Base64 编码存入 payload 字段
  const sig           = crypto.sign(null, payloadBytes, privateKey);  // 对原始 bytes 签名
  const license       = { payload: payloadB64, signature: sig.toString('base64') };
  const licenseStr = JSON.stringify(license, null, 2);

  // 保存
  const outFile = path.join(KEY_DIR, 'license_' + tier + '_' + Date.now() + '.json');
  fs.writeFileSync(outFile, licenseStr);

  // 保存颁发记录
  const recordId = 'LIC-' + Date.now();
  saveRecord({
    id:          recordId,
    issued_at:   new Date().toISOString(),
    licensee,
    tier,
    features,
    expires_at:  expiresAt,
    machine_fingerprint: machineFingerprint || null,
    file:        outFile,
    notes:       '',
  });

  p('');
  ok('许可证已生成！记录 ID：' + recordId);
  info('文件：' + outFile);
  info('版本：' + tier + ' / 授权方：' + licensee);
  info('到期：' + expiresAt.slice(0, 10) + '（' + days + ' 天）');
  info('功能：' + features.join(', '));
  if (machineFingerprint) info('绑定机器：' + machineFingerprint);
  p('');
  p(c.bold + '  ──── 在 App「许可证管理」页粘贴以下内容 ────' + c.reset);
  p(c.cyan + licenseStr + c.reset);
  p(c.bold + '  ─────────────────────────────────────────────' + c.reset);
}

/** 查看所有颁发记录 */
function showRecords() {
  const records = loadRecords();
  if (records.length === 0) { info('暂无颁发记录'); return; }
  p('');
  p(c.bold + '  颁发记录（共 ' + records.length + ' 条）：' + c.reset);
  records.forEach((r, i) => {
    const expired = new Date(r.expires_at) < new Date();
    const status  = expired ? c.red + '已过期' : c.green + '有效中';
    p('  ' + c.gray + '─────────────────────────────' + c.reset);
    p('  ' + c.bold + '[' + (i+1) + '] ' + r.licensee + c.reset + '  ' + status + c.reset);
    p('     ID: ' + r.id + '  版本: ' + r.tier);
    p('     颁发: ' + (r.issued_at||'').slice(0,10) + '  到期: ' + (r.expires_at||'').slice(0,10));
    if (r.machine_fingerprint) p('     机器绑定: ' + r.machine_fingerprint);
    if (r.notes) p('     备注: ' + r.notes);
  });
  p('  ' + c.gray + '─────────────────────────────' + c.reset);
}

/** 客户换电脑 - 用旧记录重新生成绑定新机器的许可证 */
async function reissueForNewMachine() {
  p('\n' + c.bold + '═ 客户换电脑 - 补发许可证 ═' + c.reset);
  if (!fs.existsSync(PRIV_FILE)) {
    err('找不到私钥，请先选择「1. 首次配置」'); return;
  }
  const records = loadRecords();
  if (records.length === 0) { info('暂无历史颁发记录，请先制作许可证（选项 2）'); return; }

  showRecords();
  const idxStr = (await ask('\n  输入要补发的记录序号（如 1）：')).trim();
  const idx = parseInt(idxStr, 10) - 1;
  if (isNaN(idx) || idx < 0 || idx >= records.length) { warn('无效序号'); return; }
  const old = records[idx];

  p('\n  原记录：' + old.licensee + ' / ' + old.tier);
  p('  原到期：' + (old.expires_at||'').slice(0,10));
  const keepExpiry = (await ask('  是否沿用原到期时间？(Y/n) ')).trim().toLowerCase();

  // 新机器指纹
  const newFp = (await ask('  粘贴客户新机器指纹（留空=不绑定）：')).trim();

  // 可选：延长有效期
  let expiresAt = old.expires_at;
  if (keepExpiry === 'n') {
    const daysStr = (await ask('  新有效天数（从今天起）：')).trim();
    const days = parseInt(daysStr, 10) || 365;
    expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
  }

  // 生成新许可证
  const payload = {
    version: 1, tier: old.tier, licensee: old.licensee,
    features: old.features, issued_at: new Date().toISOString(),
    expires_at: expiresAt, grace_days: 7,
  };
  if (newFp) payload.machine_fingerprint = newFp;

  const privPem     = fs.readFileSync(PRIV_FILE, 'utf-8');
  const privateKey  = crypto.createPrivateKey(privPem);
  const payloadBytes= Buffer.from(JSON.stringify(payload));
  const payloadB64  = payloadBytes.toString('base64');
  const sig         = crypto.sign(null, payloadBytes, privateKey);
  const license     = { payload: payloadB64, signature: sig.toString('base64') };
  const licenseStr  = JSON.stringify(license, null, 2);

  const outFile  = path.join(KEY_DIR, 'reissue_' + old.tier + '_' + Date.now() + '.json');
  fs.writeFileSync(outFile, licenseStr);

  // 更新记录
  const recordId = 'LIC-' + Date.now();
  saveRecord({
    id: recordId, issued_at: new Date().toISOString(),
    licensee: old.licensee, tier: old.tier, features: old.features,
    expires_at: expiresAt,
    machine_fingerprint: newFp || null,
    file: outFile,
    notes: '换机补发，原记录 ' + old.id,
  });

  p('');
  ok('补发许可证已生成！' + (newFp ? '已绑定新机器' : '未绑定机器'));
  info('文件：' + outFile);
  info('到期：' + expiresAt.slice(0,10));
  p('');
  p(c.bold + '  ──── 在客户新电脑的 App「许可证管理」页粘贴以下内容 ────' + c.reset);
  p(c.cyan + licenseStr + c.reset);
  p(c.bold + '  ──────────────────────────────────────────────────────' + c.reset);
}

async function main() {
  p('');
  p(c.bold + c.cyan + '  ╔═══════════════════════════════════╗');
  p('  ║   工智策  许可证制作工具  v1.0    ║');
  p('  ╚═══════════════════════════════════╝' + c.reset);
  p('');

  while (true) {
    p(c.bold + '  主菜单：' + c.reset);
    p('    1. 首次配置 - 生成密钥对（并更新代码公钥）');
    p('    2. 制作许可证（新客户 / 续期）');
    p('    3. 客户换电脑 - 更新机器指纹补发许可证');
    p('    4. 查看颁发记录');
    p('    5. 查看当前公钥');
    p('    0. 退出');
    const choice = (await ask('\n  选择操作 [0-5]：')).trim();

    if (choice === '0') { p('  再见！'); rl.close(); break; }
    else if (choice === '1') { await setupKeys(); }
    else if (choice === '2') { await makeLicense(); }
    else if (choice === '3') { await reissueForNewMachine(); }
    else if (choice === '4') { showRecords(); }
    else if (choice === '5') {
      if (fs.existsSync(PUB_FILE)) {
        p('');
        p(c.bold + '  公钥 Base64（粘贴到 license-service.ts）：' + c.reset);
        p(c.cyan + '  ' + fs.readFileSync(PUB_FILE, 'utf-8').trim() + c.reset);
        p('');
      } else { warn('尚未生成密钥对，请先选择 1'); }
    }
    else { warn('无效选择'); }
    p('');
  }
}

main().catch(e => { console.error(e); process.exit(1); });
