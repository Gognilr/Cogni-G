#!/usr/bin/env node
'use strict';
// 面向授权人员的离线CLI；源码与独立EXE均读取自身目录下的外置 .keys。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const issuer = require('./license-issuer');
const TOOL_DIR = process.pkg ? path.dirname(process.execPath) : __dirname;

async function runCli({ keyDir = path.join(TOOL_DIR, '.keys'), input = process.stdin,
  output = process.stdout, expectedPublicKey = issuer.PRODUCTION_PUBLIC_KEY_B64 } = {}) {
  const rl = readline.createInterface({ input, output });
  let closed = false;
  rl.on('close', () => { closed = true; });
  const p = text => output.write(String(text) + '\n');
  const ask = text => new Promise(resolve => {
    if (closed) { resolve(null); return; }
    const onClose = () => resolve(null);
    rl.once('close', onClose);
    rl.question(text + '：', answer => { rl.removeListener('close', onClose); resolve(answer.trim()); });
  });
  const required = async text => { const v = await ask(text); if (v === null) throw new Error('输入已关闭，操作取消'); return v; };
  const keyFile = path.join(keyDir, 'license_private.pem');
  function checkKey() {
    if (!fs.existsSync(keyFile)) throw new Error('找不到原签发私钥，请将原配套 .keys 放到注册机旁边；不要生成新密钥');
    const key = crypto.createPrivateKey(fs.readFileSync(keyFile, 'utf8'));
    const actual = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
    if (actual !== expectedPublicKey) throw new Error('私钥与当前客户端生产公钥不匹配，已拒绝签发；请恢复原配套密钥');
    p('签发密钥与当前客户端公钥匹配。');
  }
  async function readBinding() {
    p('机器授权：1. 绑定客户机器（默认）  2. 不绑定机器');
    const choice = await required('选择机器授权 [1/2，默认1]');
    if (choice === '' || choice === '1') {
      const machineFingerprint = await required('粘贴客户激活页的32位机器码');
      issuer.binding({ machineFingerprint });
      return { machineFingerprint };
    }
    if (choice !== '2') throw new Error('机器授权选项无效');
    if (await required('确认不限制使用电脑，请输入“不绑定机器”') !== '不绑定机器') throw new Error('未确认不绑定，操作取消');
    return { machineFingerprint: '', allowUnbound: true };
  }
  async function readPacks() {
    p('工艺包范围：1. 全部工艺包（默认）  2. 指定工艺包');
    const choice = await required('选择工艺包范围 [1/2，默认1]');
    if (choice === '' || choice === '1') return ['*'];
    if (choice !== '2') throw new Error('工艺包范围选项无效');
    p('填写客户端工艺包的 process_code，多个用英文逗号分隔，例如 fcc,needle_coke。');
    const codes = (await required('授权工艺包编码')).split(',').map(v => v.trim());
    return issuer.packs(codes);
  }
  async function confirmAndSave(payload, notes = '') {
    p('请核对签发内容：');
    p('被授权方：' + payload.licensee + '；版本：' + payload.tier);
    p('客户机器码：' + (payload.machine_fingerprint || '不绑定机器'));
    p('到期时间：' + payload.expires_at + '；宽限天数：' + payload.grace_days);
    p('授权工艺包：' + (payload.authorized_packs.length ? payload.authorized_packs.join(', ') : '全部（沿用原证）'));
    p('授权功能：' + payload.features.join(', '));
    if ((await required('确认签发 [y/N]')).toLowerCase() !== 'y') { p('已取消，未生成许可证。'); return; }
    const result = issuer.saveLicense({ keyDir, payload, expectedPublicKey, notes });
    p('许可证已签发：' + result.file);
    p('将该JSON文件发给客户，在最新版客户端“激活软件”页面选择文件导入。不要发送 .keys 或私钥。');
  }
  async function makeLicense() {
    checkKey();
    p('1. 标准版  2. 企业版  3. 旗舰版（当前全部授权功能）');
    const tier = { '1': 'standard', '2': 'enterprise', '3': 'flagship' }[await required('选择版本 [1/2/3]')];
    if (!tier) throw new Error('请选择有效的授权版本');
    const licensee = await required('被授权方名称');
    const days = (await required('有效天数 [默认365]')) || '365';
    const graceDays = (await required('宽限天数 [默认7]')) || '7';
    const binding = await readBinding();
    const authorizedPacks = await readPacks();
    await confirmAndSave(issuer.createPayload({ tier, licensee, days, graceDays, ...binding, authorizedPacks }));
  }
  function showRecords() {
    const records = issuer.loadRecords(keyDir);
    if (!records.length) p('暂无颁发记录');
    records.forEach((r, i) => p(`${i + 1}. ${r.licensee} / ${r.tier} / 到期 ${r.expires_at} / ${r.machine_fingerprint || '不绑定机器'}`));
    return records;
  }
  async function reissue() {
    checkKey();
    p('补发来源：1. 历史签发记录  2. 原许可证JSON文件（无历史记录也可）');
    const source = await required('选择补发来源 [1/2]');
    let file, notes;
    if (source === '1') {
      const records = showRecords();
      if (!records.length) return;
      const idx = issuer.integer(await required('原记录序号'), '记录序号', 1, records.length) - 1;
      file = records[idx].file; notes = '换机/续期，原记录 ' + records[idx].id;
    } else if (source === '2') {
      file = (await required('原许可证文件完整路径')).replace(/^"|"$/g, ''); notes = '依据已验签原许可证换机/续期';
    } else throw new Error('补发来源无效');
    // 以原签名证为准，防止记录被改后扩大权限；不自动给旧证增加新版权限。
    const old = issuer.verifyLicense(JSON.parse(fs.readFileSync(file, 'utf8')), expectedPublicKey);
    p('原证：' + old.licensee + ' / ' + old.tier + ' / 到期 ' + old.expires_at);
    p('换机默认保留原功能、工艺包范围、宽限天数和到期时间。');
    const binding = await readBinding();
    const expiry = await required('期限：1. 沿用原到期时间（默认）  2. 续期，从今天重新计日 [1/2]');
    let days;
    if (expiry === '2') days = await required('续期有效天数');
    else if (expiry !== '' && expiry !== '1') throw new Error('期限选项无效');
    await confirmAndSave(issuer.reissuePayload(old, { ...binding, days }), notes);
  }
  try {
    p('工智策 许可证签发工具 v2.0 · 适配当前客户端 · 离线授权人员专用');
    p('使用原配套密钥；本工具不生成或替换密钥。');
    while (!closed) {
      p('\n1. 检查签发环境  2. 新签发许可证  3. 换机补发/续期');
      p('4. 查看颁发记录  5. 查看客户端公钥  0. 退出');
      const choice = await ask('选择操作 [0-5]');
      if (choice === null || choice === '0') { p('再见！'); break; }
      try {
        if (choice === '1') { checkKey(); issuer.loadRecords(keyDir); p('记录检查通过，数据目录：' + keyDir); }
        else if (choice === '2') await makeLicense();
        else if (choice === '3') await reissue();
        else if (choice === '4') showRecords();
        else if (choice === '5') p('当前客户端公钥：' + expectedPublicKey);
        else p('无效选择');
      } catch (e) { p('操作失败：' + e.message); }
    }
  } finally { rl.close(); }
}
if (require.main === module) runCli().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { runCli };
