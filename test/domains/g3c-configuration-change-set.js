'use strict';

/** V6.3 Q1：V6.0 G3c 配置变更集领域。 */
async function run({
  R, path, db, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SG3c · V6.0 G3c 配置变更集（状态机/双人复核/影响面/版本化生效/闭环/退化登记）');
  {
    let ccs = null, runManifest = null;
    try { ccs = require(path.join(R, 'dist/services/configuration-change-set-service')).configurationChangeSetService; } catch (e) { console.log(`${C.yellow}⚠ SG3c 服务加载失败: ${e.message}${C.reset}`); }
    try { runManifest = require(path.join(R, 'dist/services/run-manifest-service')).runManifestService; } catch (_) {}
    if (!ccs || !db) { skip('SG3c 依赖缺失'); }
    else {
      const throws = (fn, re) => { let e = null; try { fn(); } catch (x) { e = x; } assertNotNull(e, '应抛错'); if (re) assert(re.test(e.message), `错误信息应含 ${re}，实为 ${e && e.message}`); };
      const addGovUser = (name, role) => Number(db.prepare(`INSERT INTO users
        (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,datetime('now'))`)
        .run(`sg3c-${name}-${Date.now()}-${Math.random()}`, name, 'x', role).lastInsertRowid);
      const grantor = { userId: addGovUser('grantor', 'admin'), name: 'SG3c Grantor', role: 'admin' };
      const alice = { userId: addGovUser('alice', 'operator'), name: 'alice', role: 'operator' };
      const bob = { userId: addGovUser('bob', 'admin'), name: 'bob', role: 'admin' };
      const carol = { userId: addGovUser('carol', 'admin'), name: 'carol', role: 'admin' };
      const gov = require(path.join(R, 'dist/services/governance-service')).governanceService;
      const authorizeFlow = (id) => {
        for (const [actor, action] of [[alice, 'APPROVE'], [bob, 'APPROVE'], [carol, 'EXECUTE']]) {
          gov.grantAccess(grantor, actor.userId, 'SAFETY_REVIEWER', {
            action, resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: id, scope: {},
          });
        }
      };

      await t('SG3c-1 生命周期非法流转阻断（空明细/未算影响面/DRAFT 直接生效）', () => {
        const d = ccs.createDraft('SG3c 极值收紧', alice);
        assertEq(d.status, 'DRAFT');
        throws(() => ccs.apply(d.id, alice), /仅 APPROVED/);
        throws(() => ccs.submitForReview(d.id, alice), /空明细/);
        ccs.addItem(d.id, { configuration_domain: 'INDUSTRIAL_LIMIT', target_key: 'sg3c_temp_01', after: { param_code: 'sg3c_temp_01', param_name: '测试温度', min_value: 0, max_value: 100, unit: '℃' } }, alice);
        throws(() => ccs.submitForReview(d.id, alice), /影响面/);
        ccs.previewImpact(d.id);
        const s = ccs.submitForReview(d.id, alice);
        assertEq(s.status, 'PENDING_REVIEW'); assertEq(s.requires_four_eyes, 1, '含极值项必须强制双人复核');
        authorizeFlow(d.id);
        global.__sg3c_d1 = d.id;
      });

      await t('SG3c-2 双人复核：批准人=发起人被阻断，异人放行', () => {
        const id = global.__sg3c_d1;
        throws(() => ccs.approve(id, alice), /发起/);
        const a = ccs.approve(id, bob);
        assertEq(a.status, 'APPROVED'); assertEq(a.reviewed_by, 'bob');
      });

      await t('SG3c-3 影响面：极值收紧翻转批次计数正确', () => {
        db.prepare(`INSERT OR REPLACE INTO industrial_limits (param_code,param_name,min_value,max_value,unit,enabled) VALUES ('sg3c_temp_02','测试温度2',0,120,'℃',1)`).run();
        // 建 task→device_area→stage→unit 四层 FK 父行，供 metric_value 挂载（原直插 task_id=999001/stage=1/unit=1 触发 FOREIGN KEY constraint failed）
        const tk3 = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES ('SG3C-T3','SG3c任务3','target_achievement','manual','normal','','自动测试','draft',datetime('now'),datetime('now'))").run().lastInsertRowid;
        const ar3 = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, 'SG3CA', 'SG3c区', 0)").run(tk3).lastInsertRowid;
        const sg3 = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, 'SG3CS', 'SG3c工段', 0)").run(tk3, ar3).lastInsertRowid;
        const un3 = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, 'SG3CU', 'SG3c单元', 'reactor', 0)").run(tk3, sg3).lastInsertRowid;
        const ins = db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value) VALUES (?,?,?,?,?,?)`);
        [50, 90, 110].forEach(v => ins.run(tk3, sg3, un3, 'sg3c_temp_02', '测试温度2', v));
        const d = ccs.createDraft('SG3c 收紧 02', alice);
        ccs.addItem(d.id, { configuration_domain: 'INDUSTRIAL_LIMIT', target_key: 'sg3c_temp_02', after: { param_code: 'sg3c_temp_02', param_name: '测试温度2', min_value: 0, max_value: 100, unit: '℃' } }, alice);
        const imp = ccs.previewImpact(d.id);
        assertEq(imp.summary.flipped_batches, 1, '110 应由合规翻转为越界（1 条）');
        ccs.cancel(d.id, alice); // 本用例只验影响面计数；撤回释放对 sg3c_temp_02 的持有，避免与 SG3c-6（复用同目标）撞未终结冲突
      });

      await t('SG3c-4 影响面：字段分级松绑标记 security_sensitive', () => {
        db.prepare(`INSERT OR REPLACE INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,notes) VALUES ('sg3c_cls_01','process_metric','C',0,0,NULL)`).run();
        const d = ccs.createDraft('SG3c 分级松绑', alice);
        ccs.addItem(d.id, { configuration_domain: 'FIELD_CLASSIFICATION', target_key: 'sg3c_cls_01', after: { field_code: 'sg3c_cls_01', classification: 'C', external_send_allowed: 1, restore_whitelist: 0 } }, alice);
        const imp = ccs.previewImpact(d.id);
        assert(imp.summary.security_sensitive === true, '开启外发白名单必须标记安全敏感');
      });

      await t('SG3c-5 原子生效：写回真相表 + 版本 MAX+1 + 状态 APPLIED', () => {
        const id = global.__sg3c_d1;
        const applied = ccs.apply(id, carol);
        assertEq(applied.status, 'APPLIED'); assertNotNull(applied.configuration_version, '应分配配置版本');
        const row = db.prepare(`SELECT min_value,max_value FROM industrial_limits WHERE param_code='sg3c_temp_01'`).get();
        assertEq(row.max_value, 100, '真相表已按 after 写回');
        assertEq(ccs.currentConfigVersion(), applied.configuration_version, 'currentConfigVersion 反映最新版本');
      });

      await t('SG3c-6 基线漂移：复核后真相被他人改动 → apply 整包回滚、状态停 APPROVED', () => {
        const d = ccs.createDraft('SG3c 漂移', alice);
        ccs.addItem(d.id, { configuration_domain: 'INDUSTRIAL_LIMIT', target_key: 'sg3c_temp_02', after: { param_code: 'sg3c_temp_02', param_name: '测试温度2', min_value: 0, max_value: 80, unit: '℃' } }, alice);
        ccs.previewImpact(d.id); ccs.submitForReview(d.id, alice); authorizeFlow(d.id); ccs.approve(d.id, bob);
        db.prepare(`UPDATE industrial_limits SET max_value=999 WHERE param_code='sg3c_temp_02'`).run();
        throws(() => ccs.apply(d.id, carol), /漂移/);
        assertEq(ccs.getDetail(d.id).status, 'APPROVED', '漂移回滚后状态停在 APPROVED');
        assertEq(db.prepare(`SELECT max_value FROM industrial_limits WHERE param_code='sg3c_temp_02'`).get().max_value, 999, '真相表未被半包写回污染');
      });

      await t('SG3c-7 账套同属高风险域：强制四眼，发起人自审阻断', () => {
        const econOn = require(path.join(R, 'dist/shared/economics-flag')).isEconomicsEnabled();
        if (!econOn) {
          // 经济下线（默认关）：账套价格域整域拒收，不能再经变更集写 field_economics（Z1 装机普查）
          const d0 = ccs.createDraft('SG3c 账套改价（下线态）', alice);
          throws(() => ccs.addItem(d0.id, { configuration_domain: 'ECONOMIC_PRICE_BOOK', target_key: 'sg3c_price_01', after: { field_code: 'sg3c_price_01', value: 3.5, currency: 'CNY' } }, alice), /经济模块已下线/);
          assertEq(db.prepare(`SELECT COUNT(*) AS n FROM field_economics WHERE field_code='sg3c_price_01'`).get().n, 0, '下线态经济系数不得落库');
          ccs.cancel(d0.id, alice);
          return;
        }
        const d = ccs.createDraft('SG3c 账套改价', alice);
        ccs.addItem(d.id, { configuration_domain: 'ECONOMIC_PRICE_BOOK', target_key: 'sg3c_price_01', after: { field_code: 'sg3c_price_01', value: 3.5, currency: 'CNY' } }, alice);
        ccs.previewImpact(d.id);
        const s = ccs.submitForReview(d.id, alice); authorizeFlow(d.id);
        assertEq(s.requires_four_eyes, 1, '经济账套同样强制双人');
        throws(() => ccs.approve(d.id, alice), /发起/);
        ccs.approve(d.id, bob);
        const a = ccs.apply(d.id, carol);
        assertEq(a.status, 'APPLIED');
        assertEq(db.prepare(`SELECT value FROM field_economics WHERE field_code='sg3c_price_01'`).get().value, 3.5, '账套价格已写回');
      });

      // V6.4 R3（负责人 2026-08-13 裁定「高风险配置不走变更集」）：本用例原先守的是
      // "auto-applied 旁路稳定阻断"。裁定后直改是正式路径，registerAutoApplied 恢复为
      // **补记痕迹**。判据随之改向——守的能力从「拒绝」变成「留痕且不越权写真相表」。
      await t('SG3c-8 直改退化登记：留痕但不写真相表、不谎报复核', () => {
        const before = ccs.currentConfigVersion();
        const id = ccs.registerAutoApplied('INDUSTRIAL_LIMIT', 'sg3c_auto_01', null,
          { param_code: 'sg3c_auto_01', param_name: 'auto', min_value: 1, max_value: 2 }, 'alice');
        assert(id, '必须返回退化登记的变更集 id');
        const head = db.prepare('SELECT status, reviewed_by, review_note FROM configuration_change_sets WHERE id=?').get(id);
        assertEq(head.status, 'APPLIED');
        assertEq(head.reviewed_by, null, '退化登记不得谎报复核人');
        assert(String(head.review_note || '').includes('未经复核'), '须如实标注未经复核');
        assertEq(db.prepare(`SELECT 1 FROM industrial_limits WHERE param_code='sg3c_auto_01'`).get(), undefined,
          'registerAutoApplied 只登记痕迹，真相表必须由调用方自己写');
        assertEq(ccs.currentConfigVersion(), before + 1, '登记一次即推进一个配置版本');
      });

      if (runManifest) {
        await t('SG3c-9 闭环（方案 B 零补迁）：运行清单 settings_json 携带 config_version 指针', () => {
          const cur = ccs.currentConfigVersion();
          const m = runManifest.create({ entityType: 'whatif_snapshot', entityId: 987654, inputSnapshot: { a: 1 }, settings: { note: 'sg3c' } });
          const settings = JSON.parse(db.prepare(`SELECT settings_json FROM decision_run_manifests WHERE id=?`).get(m.id).settings_json);
          assertEq(settings.config_version, cur, '清单固化当时最新配置版本，供人类可读追溯');
        });
      } else { skip('SG3c-9 run-manifest-service 不可用'); }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
}

module.exports = { run };

