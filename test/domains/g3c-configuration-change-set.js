'use strict';

/**
 * V6.3 Q1：V6.0 G3c 配置变更集领域。
 *
 * R14（负责人 2026-09-29 裁定）：变更集的起草 / 影响面预览 / 提交 / 第二人批准 / 生效流程整体下线，
 * 只保留直改同事务补记的「配置修改记录」。本领域守的能力随之改为：
 *   ① 审核流程确实下线（服务方法、IPC 通道、preload 桥三层都没有），不是只藏了界面入口；
 *   ② 直改补记留痕、不写真相表、不谎报复核、每次推进一个配置版本；
 *   ③ 只读查询只列已生效的修改记录（R14 之前遗留的草稿 / 待复核行不是修改）；
 *   ④ 经济下线时账套价格域补记被拒（连带调用方主写入回滚，经济系数不能绕过总开关）；
 *   ⑤ 运行清单固化当时的 config_version（「这条建议在哪版配置下生成」）。
 */
async function run({
  R, path, db, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SG3c · 配置修改记录（R14 审核流程下线 / 直改补记 / 只读查询 / 配置版本闭环）');
  {
    let ccs = null, runManifest = null;
    try { ccs = require(path.join(R, 'dist/services/configuration-change-set-service')).configurationChangeSetService; } catch (e) { console.log(`${C.yellow}⚠ SG3c 服务加载失败: ${e.message}${C.reset}`); }
    try { runManifest = require(path.join(R, 'dist/services/run-manifest-service')).runManifestService; } catch (_) {}
    if (!ccs || !db) { skip('SG3c 依赖缺失'); }
    else {
      const fs = require('fs');
      const throws = (fn, re) => { let e = null; try { fn(); } catch (x) { e = x; } assertNotNull(e, '应抛错'); if (re) assert(re.test(e.message), `错误信息应含 ${re}，实为 ${e && e.message}`); };

      await t('SG3c-1 审核流程三层下线：服务无流程方法、IPC 与 preload 只剩只读两条', () => {
        for (const m of ['createDraft', 'addItem', 'removeItem', 'previewImpact', 'submitForReview', 'approve', 'reject', 'apply', 'cancel', 'cloneAsDraft']) {
          assertEq(typeof ccs[m], 'undefined', `服务仍保留审核流程方法 ${m}`);
        }
        const ipcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/config-change-set.ts'), 'utf8');
        const channels = (ipcSrc.match(/ipcMain\.handle\('configChangeSet:(\w+)'/g) || []).map(s => s.replace(/.*:(\w+)'$/, '$1')).sort();
        assertEq(JSON.stringify(channels), JSON.stringify(['get', 'list']), `IPC 只应剩只读通道，实为 ${channels.join(',')}`);
        const preload = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
        const block = preload.slice(preload.indexOf('configChangeSet: {'), preload.indexOf('},', preload.indexOf('configChangeSet: {')));
        assert(/list:/.test(block) && /get:/.test(block), 'preload 应保留只读 list/get');
        assert(!/createDraft|submit|approve|reject|apply|cancel|cloneAsDraft|previewImpact/.test(block), 'preload 不得再桥接审核流程通道');
        const caps = fs.readFileSync(path.join(R, 'src/main/ipc-capabilities.ts'), 'utf8');
        assert(!/config\.changeset\./.test(caps), '能力表不得残留变更集流程的一次性令牌');
      });

      // V6.4 R3 起直改是正式路径，registerAutoApplied 只补记痕迹；R14 起这是变更集唯一留下的写入。
      await t('SG3c-2 直改补记：留痕但不写真相表、不谎报复核、推进一个配置版本', () => {
        const before = ccs.currentConfigVersion() || 0;
        const id = ccs.registerAutoApplied('INDUSTRIAL_LIMIT', 'sg3c_auto_01', null,
          { param_code: 'sg3c_auto_01', param_name: 'auto', min_value: 1, max_value: 2 }, 'alice');
        assert(id, '必须返回补记的记录 id');
        const head = db.prepare('SELECT status, reviewed_by, requires_four_eyes, review_note, configuration_version FROM configuration_change_sets WHERE id=?').get(id);
        assertEq(head.status, 'APPLIED');
        assertEq(head.reviewed_by, null, '补记不得谎报复核人');
        assertEq(head.requires_four_eyes, 0);
        assert(String(head.review_note || '').includes('未经第二人复核'), '须如实标注未经第二人复核');
        assertEq(db.prepare(`SELECT 1 FROM industrial_limits WHERE param_code='sg3c_auto_01'`).get(), undefined,
          'registerAutoApplied 只登记痕迹，真相表必须由调用方自己写');
        assertEq(ccs.currentConfigVersion(), before + 1, '补记一次即推进一个配置版本');
        global.__sg3c_rec = id;
      });

      await t('SG3c-3 只读查询：列出已生效记录、明细可读、遗留非生效行不列出', () => {
        const legacy = `sg3c-legacy-${Date.now()}`;
        db.prepare(`INSERT INTO configuration_change_sets (id,title,status,requires_four_eyes,requested_by,created_at,updated_at)
          VALUES (?,?,'PENDING_REVIEW',1,'legacy',datetime('now'),datetime('now'))`).run(legacy, 'R14 前遗留的待复核');
        const rows = ccs.listRecords();
        assert(rows.some(r => r.id === global.__sg3c_rec), '新补记的记录必须出现在列表里');
        assert(!rows.some(r => r.id === legacy), '遗留的待复核行不是修改，不得列出');
        assert(rows.every(r => r.status === 'APPLIED'), '列表只含已生效记录');
        const detail = ccs.getRecord(global.__sg3c_rec);
        assertNotNull(detail, '明细必须可读');
        assertEq(detail.items.length, 1);
        assertEq(detail.items[0].target_key, 'sg3c_auto_01');
        assertArr(detail.impact_preview.by_item[0].diff, 1, '明细须带改前改后差异');
        assertEq(ccs.getRecord(legacy), null, '遗留非生效行不能当作修改记录读出');
      });

      await t('SG3c-4 经济下线时账套价格域补记被拒（调用方主写入随之回滚）', () => {
        const econOn = require(path.join(R, 'dist/shared/economics-flag')).isEconomicsEnabled();
        if (econOn) {
          const id = ccs.registerAutoApplied('ECONOMIC_PRICE_BOOK', 'sg3c_price_01', null, { field_code: 'sg3c_price_01', value: 3.5 }, 'alice');
          assert(id, '经济打开态账套补记正常');
          return;
        }
        const before = ccs.currentConfigVersion();
        throws(() => ccs.registerAutoApplied('ECONOMIC_PRICE_BOOK', 'sg3c_price_01', null, { field_code: 'sg3c_price_01', value: 3.5 }, 'alice'), /经济模块已下线/);
        assertEq(ccs.currentConfigVersion(), before, '被拒的补记不得推进配置版本');
      });

      if (runManifest) {
        await t('SG3c-5 闭环（方案 B 零补迁）：运行清单 settings_json 携带 config_version 指针', () => {
          const cur = ccs.currentConfigVersion();
          const m = runManifest.create({ entityType: 'whatif_snapshot', entityId: 987654, inputSnapshot: { a: 1 }, settings: { note: 'sg3c' } });
          const settings = JSON.parse(db.prepare(`SELECT settings_json FROM decision_run_manifests WHERE id=?`).get(m.id).settings_json);
          assertEq(settings.config_version, cur, '清单固化当时最新配置版本，供人类可读追溯');
        });
      } else { skip('SG3c-5 run-manifest-service 不可用'); }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
}

module.exports = { run };
