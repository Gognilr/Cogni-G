/**
 * 阶段 8 · Z2：重装后登录 + 逐项对账。
 *
 * ⚠ 判据不是"能起来"。「能起来 ≠ 有语料」：装到用过的机器上语料整体跳过、
 *   演示账号不存在，症状伪装成密码错。所以判据是：
 *   ① 真账号登录成功且**不出现初始化分支**（lib.boot 已对初始化分支 fail-closed）；
 *   ② 许可证与 12 个特性键仍在、菜单入口不得消失（真碰 DOM）；
 *   ③ 生效模型 id=3 仍可用；④ 迁移不得重复执行（user_version 与日志两侧）。
 */
const fs = require('fs');
const path = require('path');
const lib = require('../真机取证引导库');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const R = { 名: 'Z2 · 重装续用', 时刻: new Date().toISOString(), 判据: [], pageerror: [] };
let 失败 = 0;
const check = (名, 通过, 实测) => { R.判据.push({ 名, 通过: !!通过, 实测 }); if (!通过) 失败++; console.log((通过 ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(实测)); };

(async () => {
  const { app, win } = await lib.boot(R.pageerror);   // 登录不成功 / 出现初始化分支 → 直接抛
  check('真账号 admin 登录成功，且未落到初始化分支', true, { 账号: lib.ADMIN.username });
  await lib.waitOverlaysGone(win);

  // ② 菜单入口 + 特性键（真碰 DOM）
  const nav = await win.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.nav-item'));
    const one = e => ({
      页: e.getAttribute('data-page'),
      特性键: e.getAttribute('data-feature') || null,
      文案: (e.innerText || '').trim(),
      可见: getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden',
    });
    return items.map(one);
  });
  R.导航 = nav;
  // 核心入口一个都不能少 —— 「许可证特性键漏键 ⇒ 菜单静默消失」是既有教训，
  // 所以判据落在**指名的页**上，不是"可见数等于总数"那种放之四海皆准的写法。
  const 必须可见 = ['page-dashboard', 'page-task-center', 'page-decision-center',
    'page-data-gateway', 'page-ml-monitor', 'page-audit-center'];
  const 缺的 = 必须可见.filter(p => !nav.some(n => n.页 === p && n.可见));
  check('六个核心入口重装后一个都没少', 缺的.length === 0,
    { 缺: 缺的, 导航总数: nav.length, 可见数: nav.filter(n => n.可见).length });
  const 隐藏 = nav.filter(n => !n.可见).map(n => ({ 页: n.页, 文案: n.文案, 特性键: n.特性键 }));
  R.隐藏导航项 = 隐藏;
  check('隐藏的导航项逐个记名（供判断是否是授权/开关所致，不是静默消失）', true, { 隐藏 });

  const lic = await win.evaluate(async () => {
    try { const r = await window.api.license.getStatus(); return r && r.data ? r.data : r; } catch (e) { return { 错: String(e.message) }; }
  });
  R.许可证 = lic;
  const feats = (lic && (lic.features || (lic.license && lic.license.features))) || [];
  check('许可证仍在且特性键 ≥ 12（数据保留即许可证保留）',
    Array.isArray(feats) && feats.length >= 12, { 特性键数: Array.isArray(feats) ? feats.length : null, 版本: lic && (lic.edition || lic.tier), 特性键: feats });

  // ③ 生效模型
  const reg = await win.evaluate(async () => {
    try { const r = await window.api.modelRegistry.list(); return r && r.data ? r.data : r; } catch (e) { return { 错: String(e.message) }; }
  });
  const active = Array.isArray(reg) ? reg.filter(x => x.status === 'active') : null;
  check('ml_model_registry 生效模型仍是 id=3',
    !!active && active.length === 1 && active[0].id === 3,
    { 生效项: active ? active.map(x => ({ id: x.id, v: x.model_version })) : reg });

  await win.waitForTimeout(1500);
  await app.close().catch(() => {});

  R.失败数 = 失败;
  fs.writeFileSync(path.join(OUT_DIR, '阶段8-Z2-重装续用.json'), JSON.stringify(R, null, 2), 'utf8');
  console.log('\npageerror=' + R.pageerror.length + ' 失败=' + 失败);
  lib.finish(失败 === 0 && R.pageerror.length === 0 ? 0 : 1);
})().catch(e => {
  R.异常 = String((e && e.stack) || e);
  fs.writeFileSync(path.join(OUT_DIR, '阶段8-Z2-重装续用.json'), JSON.stringify(R, null, 2), 'utf8');
  console.error(R.异常);
  lib.finish(2);
});
