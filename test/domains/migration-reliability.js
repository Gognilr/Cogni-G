'use strict';

// Disposable synthetic copies only: remove dependent evidence triggers before
// deleting the columns they reference. The original guarded v119/118/117
// reversals still run separately; this helper never stamps user_version.
function reverseEvidenceFixturePacks(db, mig) {
  require('node:assert/strict').equal(db.pragma('user_version', { simple: true }), 132);
  db.transaction(() => {
    for (const version of [132, 131, 130, 129, 128, 127, 126, 125]) {
      db.exec(mig['V' + version + '_REVERSE_SQL']);
    }
  })();
}

/**
 * V6.3 Q1：迁移可靠性领域（SM2/SM3/SM4/SQ1/SQ4）。
 * 反向 SQL 常量由主运行器注入，确保迁移夹具仍使用同一共享版本契约。
 */
async function runMigrationReliability({
  R, path, testDir, fs, db, dbMod, crypto, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull,
  V42_REVERSE_SQL, V43_RECREATE_RETIRED_SQL, V47_REVERSE_SQL, V48_REVERSE_SQL,
  V49_REVERSE_SQL, V50_REVERSE_SQL, V51_REVERSE_SQL, V52_REVERSE_SQL,
  V53_REVERSE_SQL, V54_REVERSE_SQL, V55_REVERSE_SQL, V56_REVERSE_SQL, V57_REVERSE_SQL,
}) {
  // ══ SM2 迁移升级可靠性（V5.2 M2：升级前快照 + R-1 硬停）══════════════════════
  section('SM2 迁移升级可靠性 (M2)');
  {
    const mig = require(path.join(R,'dist/main/db-migrations'));
    const BetterSqlite = require('better-sqlite3');
    const LATEST = mig.LATEST_MIGRATION_VERSION;

    // —— 纯函数（dry-run 预览 D-1 / 版本常量 / 错误类型）——
    await t('LATEST_MIGRATION_VERSION ≥ 16 且为整数', ()=>assert(Number.isInteger(LATEST)&&LATEST>=16,`latest=${LATEST}`));
    await t('getMigrationPlan(latest)=空', ()=>assertEq(mig.getMigrationPlan(LATEST).length,0));
    await t('getMigrationPlan(latest-1) 恰含最新包', ()=>{ const p=mig.getMigrationPlan(LATEST-1); assertEq(p.length,1); assertEq(p[0].version,LATEST); });
    await t('getMigrationPlan(0) 覆盖全部 v2+ 且升序', ()=>{ const p=mig.getMigrationPlan(0); assertGt(p.length,0); assertEq(p[0].version,2); assertEq(p[p.length-1].version,LATEST); });
    await t('MigrationError 是 Error 子类且 name 正确', ()=>{ const e=new mig.MigrationError('x'); assert(e instanceof Error); assertEq(e.name,'MigrationError'); });

    // —— 主库应已迁到最新版，再次 finalize 幂等（no-op、不抛错、版本不变）——
    await t('主库 user_version = LATEST', ()=>assertEq(db.pragma('user_version',{simple:true}),LATEST));
    await t('finalizeMigrationBaseline 幂等', ()=>{ mig.finalizeMigrationBaseline(db); assertEq(db.pragma('user_version',{simple:true}),LATEST); });

    // 造 fixture：把主库 VACUUM INTO 出干净单文件（v=LATEST）
    const fixDir = path.join(testDir,'m2fix');
    fs.mkdirSync(fixDir,{recursive:true});
    const baseFix = path.join(fixDir,'base.db');
    db.exec(`VACUUM INTO '${baseFix.replace(/'/g,"''")}'`);

    // —— 场景1（B-1 升级前快照 + happy path 重迁）——
    // 回退到 LATEST-1 并删掉最新包的产物 → 存量库"待升级"态 → 重迁应回补产物。
    // ⚠ 每新增一个迁移版本包，必须在此登记该包的「可删产物 + 回补校验」，否则本段 loud 失败。
    const LATEST_PACK_ARTIFACTS = {
      132: {
        drop: mig.V132_REVERSE_SQL,
        check: "SELECT 1 WHERE (SELECT count(*) FROM sqlite_master WHERE "
          + "(type='table' AND name IN ('summary_table_imports','summary_table_import_rows','cdpr_auto_route_receipts')) OR "
          + "(type='index' AND name IN ('idx_summary_table_import_rows_batch','idx_cdpr_auto_route_receipts_task')))=5",
      },
      131: {
        drop: mig.V131_REVERSE_SQL,
        check: "SELECT 1 FROM sqlite_master WHERE tbl_name='scaleup_morris_runs' AND ("
          + "(type='table' AND name='scaleup_morris_runs') OR "
          + "(type='index' AND name='idx_scaleup_morris_task') OR "
          + "(type='trigger' AND name='trg_scaleup_morris_immutable')) GROUP BY tbl_name HAVING count(*)=3",
      },
      123:{drop:mig.V123_REVERSE_SQL,check:"SELECT 1 WHERE EXISTS(SELECT 1 FROM pragma_table_info('mapping_change_proposals') WHERE name='fields_json') AND (SELECT count(*) FROM sqlite_master WHERE tbl_name='mapping_change_proposals' AND type='trigger' AND name IN ('mapping_change_proposal_content','mapping_change_proposal_terminal'))=2 AND (SELECT count(*) FROM sqlite_master WHERE tbl_name='mapping_change_proposals' AND type='index' AND name IN ('idx_mapping_change_worklist','idx_mapping_change_profile'))=2"},
      122: {
        drop: require(path.join(R, 'dist/main/migrations/v122')).V122_REVERSE_SQL,
        check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_analysis_enrichments'",
      },
      121: {
        drop: require(path.join(R, 'dist/main/migrations/v121')).V121_REVERSE_SQL,
        check: "SELECT 1 WHERE EXISTS(SELECT 1 FROM pragma_table_info('recommendations') WHERE name='completion_truncated') AND EXISTS(SELECT 1 FROM pragma_table_info('decision_snapshots') WHERE name='completion_json')",
      },
      120: {
        drop: require(path.join(R, 'dist/main/migrations/v120')).V120_REVERSE_SQL,
        check: "SELECT 1 WHERE (SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_index_info('idx_op_cycles_node') ORDER BY seqno)) = 'node_id,started_at'",
      },
      119: {drop:d=>{
        const n=d.prepare('SELECT COUNT(*) n FROM historian_observations').get().n;
        if(n)require('assert').throws(()=>mig.reverseV119ForTest(d),/拒绝/);
        d.exec('DELETE FROM historian_observation_sources;DELETE FROM historian_observation_contributions;DELETE FROM historian_observations');
        mig.reverseV119ForTest(d);
      },check:"SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM sqlite_master WHERE name='historian_samples') AND EXISTS(SELECT 1 FROM pragma_table_info('historian_observations') WHERE name='sampled_second')"},
      118: { drop: d => {
        const n=d.prepare('SELECT COUNT(*) n FROM expert_experiences WHERE applicability_scope IS NOT NULL OR applicable_process_code IS NOT NULL').get().n;
        if(n) require('assert').throws(() => mig.reverseV118ForTest(d), /refusing data loss/);
        d.exec('UPDATE expert_experiences SET applicability_scope=NULL, applicable_process_code=NULL');
        mig.reverseV118ForTest(d);
      }, check: "SELECT 1 WHERE EXISTS(SELECT 1 FROM pragma_table_info('expert_experiences') WHERE name='applicability_scope') AND EXISTS(SELECT 1 FROM pragma_table_info('expert_experiences') WHERE name='applicable_process_code')" },
      117: { drop: d => {
        // 仅隔离迁移结构夹具：先验证有事实时反向脚本确实拒绝，再明确清空合成贡献。
        const n=d.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n;
        if(n) { require('assert').throws(() => mig.reverseV117ForTest(d), /refusing data loss/); }
        d.prepare('DELETE FROM historian_observation_contributions').run();
        // 结构升级演练不把孤儿历史裁决伪装成可反迁数据；原始副本和专门反向保护门另存。
        const orphan=d.prepare('SELECT COUNT(*) n FROM historian_observation_conflicts c WHERE NOT EXISTS(SELECT 1 FROM historian_import_batches b WHERE b.batch_id=c.incoming_batch) OR (c.existing_batch IS NOT NULL AND NOT EXISTS(SELECT 1 FROM historian_import_batches b WHERE b.batch_id=c.existing_batch))').get().n;
        if(orphan) require('assert').throws(() => mig.reverseV117ForTest(d), /cannot be restored/);
        d.prepare('DELETE FROM historian_observation_conflicts').run();
        mig.reverseV117ForTest(d);
      }, check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions')"
        + " AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_obs_contrib_batch')"
        + " AND (SELECT COUNT(*) FROM pragma_foreign_key_list('historian_observation_contributions'))=2"
        + " AND (SELECT COUNT(*) FROM pragma_foreign_key_list('historian_observation_conflicts'))=0" },
      116: { drop: mig.V116_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_corrected_windows')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('historian_corrected_windows') WHERE [table]='historian_rebind_jobs')" },
      115: { drop: mig.V115_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_profile_column_choices')"
                    + " AND (SELECT COUNT(*) FROM pragma_foreign_key_list('source_profile_column_choices'))=3" },
      // V6.9 I3：v114 建原值层四张表（原值块 / 绑定台账 / 重算作业 / 任务更正）、四个索引与两道只写不改触发器；
      // 产物＝四表都在、两条回执外键与任务外键在、四个索引与两道触发器都在。
      114: { drop: mig.V114_REVERSE_SQL,
             check: "SELECT 1 WHERE (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('historian_raw_blocks','historian_receipt_bindings','historian_rebind_jobs','task_binding_corrections'))=4"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('historian_raw_blocks') WHERE \"table\"='historian_import_batches')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('task_binding_corrections') WHERE \"table\"='analysis_tasks')"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_raw_blocks_batch_tag','idx_receipt_bindings_batch','idx_rebind_jobs_status','idx_task_binding_corrections_task'))=4"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_raw_blocks_immutable','trg_receipt_bindings_append_only'))=2" },
      // V6.8 H14：v113 建待确认经验草稿台账 experience_drafts、两个索引与两道状态校验触发器；
      // 产物＝表在、task 外键在、两个索引都在、两道触发器都在（只验一件，另一件没回补也会判通过）。
      113: { drop: mig.V113_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='experience_drafts')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('experience_drafts') WHERE \"table\"='analysis_tasks')"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_experience_drafts_status','idx_experience_drafts_task'))=2"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_experience_drafts_state_insert','trg_experience_drafts_state_update'))=2" },
      // V6.8 H18：v112 给约束规则表加结构化绑定两列（形态 / 内容）与两道校验触发器；
      // 产物＝两列都在、两道触发器都在（只验一件，另一件没回补也会判通过）。
      112: { drop: mig.V112_REVERSE_SQL,
             check: "SELECT 1 WHERE (SELECT COUNT(*) FROM pragma_table_info('constraint_rules') WHERE name IN ('binding_form','binding_json'))=2"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_constraint_rules_binding_insert','trg_constraint_rules_binding_update'))=2" },
      // V6.8 S4-2a：v111 建放大推演任务档案表 scaleup_deduction_tasks（放大倍数 / 映射快照 / 绝对放大依据只存本地）与两个索引；
      // 产物＝表在、task_id 引用 analysis_tasks、两个索引都在（只验一件，另一件没回补也会判通过）。
      111: { drop: mig.V111_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_deduction_tasks')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('scaleup_deduction_tasks') WHERE \"table\"='analysis_tasks')"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_scaleup_deduction_tasks_project','idx_scaleup_deduction_tasks_base'))=2" },
      // V6.8 S3-2（S3-c）：v110 给预测台账加用途（分析 / 影子）与影子 OOD 标记两列、两道用途校验触发器与用途索引；
      // 产物＝两列都在、两道触发器都在、索引在（只验一件，另一件没回补也会判通过）。
      110: { drop: mig.V110_REVERSE_SQL,
             check: "SELECT 1 WHERE (SELECT COUNT(*) FROM pragma_table_info('prediction_observations') WHERE name IN ('purpose','ood_flag'))=2"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_prediction_observations_purpose_insert','trg_prediction_observations_purpose_update'))=2"
                    + " AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_prediction_observations_purpose')" },
      // V6.8 S3-2（S3-b）：v109 建数据引擎系统账号（users.account_kind + 唯一系统账号行）、门槛预注册表（追加式）、引擎运行与状态表；
      // 产物＝列在、系统账号恰一行且 account_kind=system、三张引擎表在、预注册追加式触发器在。
      109: { drop: mig.V109_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM pragma_table_info('users') WHERE name='account_kind')"
                    + " AND (SELECT COUNT(*) FROM users WHERE account_kind='system' AND username='system.data-engine')=1"
                    + " AND (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('ml_engine_threshold_registrations','ml_engine_runs','ml_engine_state'))=3"
                    + " AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_ml_engine_threshold_registrations_frozen')" },
      // V6.8 S3-1：v108 给字段字典加化验方法重复性两列与两道正数校验触发器；产物＝两列都在且两道触发器都在。
      108: { drop: mig.V108_REVERSE_SQL,
             check: "SELECT 1 WHERE (SELECT COUNT(*) FROM pragma_table_info('field_dictionary') WHERE name IN ('repeatability_r','repeatability_note'))=2 AND (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_field_dictionary_repeatability_insert','trg_field_dictionary_repeatability_update'))=2" },
      // V6.8 Z1 R14：v107 重建正式衡算两道契约触发器，去掉发起人≠批准人；产物＝两道触发器在且不含该条件。
      107: { drop: mig.V107_REVERSE_SQL,
             check: "SELECT 1 WHERE (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN ('trg_reconciliation_v2_active_contract','trg_reconciliation_v2_update_contract') AND sql NOT LIKE '%requested_by_user_id=NEW.approved_by_user_id%')=2" },
      // V6.8 Z1 R13：v106 撤除模型治理三道职责分离触发器（单机不设第二审批人）；产物＝三道触发器不存在。
      106: { drop: mig.V106_REVERSE_SQL,
             check: "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name IN ('trg_model_trainer_not_validator','trg_model_trainer_not_activator','trg_governance_conflicting_model_duties'))" },
      // V6.8 B3 补：v105 记录操作员在映射确认时明确「不导入此列」的版本化忽略清单。
      105: { drop: mig.V105_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_profile_ignored_tags')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('source_profile_ignored_tags') WHERE \"table\"='source_profile_mapping_revisions')" },
      // V6.8 B5：v104 将导入回执与分析任务的幂等关联、来源种类和操作者写入可审计表。
      104: { drop: mig.V104_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_import_handoff_links')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_import_handoff_links') WHERE name='request_sha256')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('task_import_handoff_links') WHERE \"table\"='historian_import_batches')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('task_import_handoff_links') WHERE \"table\"='analysis_tasks')" },
      // V6.8 B4：v103 记录文件来源任务的批次对齐结果，并为歧义保留待复核队列。
      103: { drop: mig.V103_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_batch_alignment_reviews')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_batch_alignment_reviews') WHERE name='candidate_batch_ids_json')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_batch_alignment_reviews') WHERE name='confidence_basis')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('task_batch_alignment_reviews') WHERE \"table\"='analysis_tasks')" },
      // V6.8 B3：v102 建映射修订撤销主表及回执/任务影响标记表；
      // 升级重放必须恢复三表与对映射 revision 的外键边界。
      102: { drop: mig.V102_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_mapping_revision_revocations')"
                    + " AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_mapping_revision_revocation_receipts')"
                    + " AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_mapping_revision_revocation_tasks')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('source_mapping_revision_revocations') WHERE name='affected_tasks_sha256')"
                    + " AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('source_mapping_revision_revocations') WHERE \"table\"='source_profile_mapping_revisions')" },
      // V6.8 B2：v101 的产物是独立、恒 BLOCKED 的文件来源任务快照表；
      // 升级重放必须恢复回执/血缘快照边界与事实载荷列。
      101: { drop: mig.V101_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_file_evidence_snapshots')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_file_evidence_snapshots') WHERE name='source_file_sha256')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_file_evidence_snapshots') WHERE name='payload_json')"
                    + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_file_evidence_snapshots') WHERE name='evidence_status')" },
      // V6.7 J82：v100 的产物是 v2 生产证据删除触发器的开发态合成边界。
      // 反向脚本恢复 v99 的全量 C1 阻断；重迁后同时钉住 synthetic 例外、
      // runtime profile 判据与 C1 兜底文案，避免只恢复了触发器名称却丢了安全边界。
      100: { drop: mig.V100_REVERSE_SQL,
             check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_production_evidence_v2_delete_immutable' AND sql LIKE '%SYNTHETIC_DEMO%' AND sql LIKE '%system_runtime_profiles%' AND sql LIKE '%C1_SNAPSHOT_IMMUTABLE%')" },
      // V6.7 J58：v99 的产物是离线外发别名反查表 cdp_export_contexts。
      // check 必须连"钥匙列"一起验：只验表在，alias_map_json 没回补也会判通过，
      // 而缺了它，回包里的图谱别名就永远还原不回来（出境的只有别名）。
      99: { drop: mig.V99_REVERSE_SQL,
            check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='cdp_export_contexts')"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('cdp_export_contexts') WHERE name='alias_map_json')"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('cdp_export_contexts') WHERE name='input_manifest_sha256')"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('cdp_export_contexts') WHERE name='c5_context_json')" },
      // V6.7 J53：v98 的产物是中间产物值表上的来源与采样时刻两列。
      // check 必须两列一起验：只验一列，另一列没回补也会判通过，而缺任一列
      // 都会让这一层的化验回录丢证据（这正是 J53 照出的形态）。
      98: { drop: mig.V98_REVERSE_SQL,
            check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM pragma_table_info('task_stage_result_values') WHERE name='data_source')"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_stage_result_values') WHERE name='sampled_at')" },
      // V6.7 J49：v97 的产物是三张任务值表上的窗口标准差列。
      // check 必须三张一起验：只验一张，另两张没回补也会判通过，而 __std 缺任一层
      // 都会让模型特征恒缺（这正是 J49 的形态）。
      97: { drop: mig.V97_REVERSE_SQL,
            check: "SELECT 1 WHERE EXISTS (SELECT 1 FROM pragma_table_info('task_raw_material_metric_values') WHERE name='fluctuation_value')"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_product_result_values') WHERE name='fluctuation_value')"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('task_stage_result_values') WHERE name='fluctuation_value')" },
      // V6.7 J30：v96 的产物有两件——winfeat.v2 契约登记行，和 label_pairings 上的契约哈希列。
      // check 必须同时验这两件：只验其中一件，另一件没回补也会判通过（配对重做能力正是靠那一列）。
      96: { drop: mig.V96_REVERSE_SQL,
            check: "SELECT 1 FROM ml_window_feature_schemas WHERE version='winfeat.v2'"
                   + " AND EXISTS (SELECT 1 FROM pragma_table_info('label_pairings') WHERE name='window_feature_schema_hash')" },
      // V6.5 R42：v95 把 v1 生命周期哨兵从 BLOCKED 分离为 LEGACY_V1。
      95: { drop: mig.V95_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots' AND sql LIKE '%LEGACY_V1%'" },
      // V6.5 R43：v94 的产物是生产证据快照的阻断首因/维度只读投影列。
      94: { drop: mig.V94_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('production_evidence_snapshots') WHERE name='blocked_reason_code'" },
      // V6.5 R34：v93 的产物是建议表新增的「提出时刻权威当前值」三列。
      93: { drop: mig.V93_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('recommendations') WHERE name='current_value_at_proposal'" },
      // V6.5 R14：v92 的产物是驳回沉淀草稿的来源关联表（血缘从可编辑描述迁出）。
      92: { drop: mig.V92_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='constraint_rule_rejection_sources'" },
      // V6.5 S6/S8/S11：v91 的产物是演示来源列、readiness 配置表和 econ_prices 时态主键。
      91: { drop: mig.V91_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('econ_prices') WHERE name='effective_at'" },
      // V6.4 Q1：v90 的产物是 scaleup_runs 的跨装置口径披露两列。
      90: { drop: mig.V90_REVERSE_SQL.join('; '),
            check: "SELECT 1 FROM pragma_table_info('scaleup_runs') WHERE name='cross_scope_hash'" },
      // V6.4 Q1-B：v89 的产物是放大推演级别间字段映射表。
      89: { drop: mig.V89_REVERSE_SQL.join('; '),
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_field_mappings'" },
      // V6.4 D3：v88 的产物是字段语义枚举守卫触发器。
      88: { drop: mig.V88_REVERSE_SQL.join('; '),
            check: "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_field_dictionary_semantic_enum_update'" },
      // V6.4 D2：v87 的产物是 expression_rules.source 列。
      87: { drop: mig.V87_REVERSE_SQL.join('; '),
            check: "SELECT 1 FROM pragma_table_info('expression_rules') WHERE name='source'" },
      // V6.4 X2：v86 的产物是节点位号唯一索引。
      86: { drop: mig.V86_REVERSE_SQL.join('; '),
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_cp_graph_nodes_process_code_unique'" },
      // V6.4 B3：v85 的产物是 batch_genealogy 上的 kind CHECK 约束（回滚 SQL 建表重建去掉它）。
      85: { drop: mig.V85_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_genealogy' AND sql LIKE '%CHECK%'" },
      // V6.4 B2：v84 是**删列**包，产物是"该列不存在"，故 check 用 NOT EXISTS——
      // 沿用其它包的"查到即通过"写法会把删列包判成永远失败。
      84: { drop: mig.V84_REVERSE_SQL.join('; '),
            check: "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM pragma_table_info('outbound_security_audits') WHERE name='payload_cost_estimate')" },
      83: { drop: mig.V83_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_pipeline_run_events'" },
      82: { drop: mig.V82_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'" },
      79: { drop: mig.V79_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('recommendations') WHERE name='action_package_json'" },
      78: { drop: mig.V78_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='equipment_health_evidence'" },
      77: { drop: mig.V77_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_proof_receipts'" },
      76: { drop: mig.V76_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='steady_state_requirement_profiles'" },
      75: { drop: mig.V75_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name='measurement_status'" },
      74: { drop: mig.V74_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('production_evidence_snapshots') WHERE name='snapshot_contract_version'" },
      73: { drop: mig.V73_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('reconciliation_models') WHERE name='definition_v2_json'" },
      72: { drop: mig.V72_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'" },
      71: { drop: mig.V71_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='artifact_versions'" },
      70: { drop: mig.V70_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_semantic_revisions'" },
      69: { drop: mig.V69_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_delivery_reports'" },
      68: { drop: mig.V68_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_window_feature_schemas'" },
      67: { drop: mig.V67_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('analysis_tasks') WHERE name='evidence_window_start'" },
      66: { drop: mig.V66_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_observations'" },
      65: { drop: mig.V65_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_hist_batch_time'" },
      64: { drop: mig.V64_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_training_snapshots'" },
      63: { drop: mig.V63_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_access_scopes'" },
      62: { drop: mig.V62_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('historian_mapping_exceptions') WHERE name='fingerprint_sha256'" },
      61: { drop: mig.V61_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('historian_import_mapping_receipts') WHERE name='operator_user_id' AND \"notnull\"=0" },
      60: { drop: mig.V60_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_import_mapping_receipts'" },
      59: { drop: mig.V59_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('source_profile_mappings') WHERE name='raw_tag_normalized'" },
      58: { drop: mig.V58_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='users' AND sql LIKE '%CHECK(role IN (%'" },
      57: { drop: V57_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('conversion_formulas') WHERE name='created_by_user_id'" },
      56: { drop: V56_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('configuration_change_sets') WHERE name='requested_by_user_id'" },
      55: { drop: V55_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_batch_economic_results_run_type_insert'" },
      54: { drop: V54_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='causal_attribution_reports'" },
      53: { drop: V53_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='recommendation_effectiveness'" },
      52: { drop: V52_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='economic_calculation_runs'" },
      51: { drop: V51_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='prediction_observations'" },
      50: { drop: V50_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_qualifications'" },
      49: { drop: V49_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_foreign_key_list('data_quality_events') WHERE \"table\"='production_batches' AND \"from\"='batch_id'" },
      // v48（V6.0 G1）：产物 = historian_import_batches.source_declared_by / source_declared_at 两列。
      48: { drop: V48_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_table_info('historian_import_batches') WHERE name='source_declared_by'" },
      // v47（V6.0 F1 合包）：产物 = 批次最小集 4 表 + analysis_tasks 4 列 + 归宿列 2 个 +
      // 协调 2 表 + 工厂日历表 + data_lineage_records.batch_id 的 production_batches FK。
      // FK 补回不可逆（SQLite 无 DROP CONSTRAINT）→ drop 段用同一套建表重建法把
      // data_lineage_records 还原成 v46 无 FK 形态；随后按 索引→列→子表→父表 序清干净。
      47: { drop: V47_REVERSE_SQL,
            check: "SELECT 1 FROM pragma_foreign_key_list('data_lineage_records') WHERE \"table\"='production_batches' AND \"from\"='batch_id'" },
      // v46（V6.0 V45 合包）：产物 = field_dictionary 9 列 + 血缘 3 表 + 质量 2 表。
      46: { drop: "ALTER TABLE field_dictionary DROP COLUMN variable_type; ALTER TABLE field_dictionary DROP COLUMN variable_role; ALTER TABLE field_dictionary DROP COLUMN is_manipulable; ALTER TABLE field_dictionary DROP COLUMN can_ml_input; ALTER TABLE field_dictionary DROP COLUMN can_econ_input; ALTER TABLE field_dictionary DROP COLUMN normal_range_min; ALTER TABLE field_dictionary DROP COLUMN normal_range_max; ALTER TABLE field_dictionary DROP COLUMN max_step_change; ALTER TABLE field_dictionary DROP COLUMN metadata_version; DROP TABLE IF EXISTS data_lineage_records; DROP TABLE IF EXISTS data_transformations; DROP TABLE IF EXISTS data_usage_links; DROP TABLE IF EXISTS data_quality_assessments; DROP TABLE IF EXISTS data_quality_events",
            check: "SELECT 1 FROM pragma_table_info('field_dictionary') WHERE name='metadata_version'" },
      // v45（V6.0 QW1 审计仅追加）：产物 = audit_logs 上两只 BEFORE 守卫触发器。
      45: { drop: 'DROP TRIGGER IF EXISTS trg_audit_logs_append_only_update; DROP TRIGGER IF EXISTS trg_audit_logs_append_only_delete',
            check: "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_audit_logs_append_only_delete'" },
      // v44（V6.0 A1 运行模式）：产物 = system_runtime_profiles 表 + 唯一 active 部分索引。
      44: { drop: 'DROP TABLE IF EXISTS system_runtime_profiles',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_runtime_profile_one_active'" },
      // v43 是纯 DROP（退役 16 表）。其“反向产物”= 把 16 表重建回来（→ 回退成 v42 态）；
      // 重迁 v43 后 check 断言退役表确已再次删除（NOT EXISTS 命中返回 1）。
      43: { drop: V43_RECREATE_RETIRED_SQL,
            check: "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_records')" },
      42: { drop: V42_REVERSE_SQL,
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_training_runs'" },
      18: { drop: 'DROP INDEX IF EXISTS idx_task_metric_values_field_value',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_task_metric_values_field_value'" },
      19: { drop: 'DROP TABLE IF EXISTS expression_rules',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='expression_rules'" },
      20: { drop: 'ALTER TABLE hazop_studies DROP COLUMN guideword_coverage_json',
            check: "SELECT 1 FROM pragma_table_info('hazop_studies') WHERE name='guideword_coverage_json'" },
      21: { drop: 'ALTER TABLE causal_edges DROP COLUMN field_code',
            check: "SELECT 1 FROM pragma_table_info('causal_edges') WHERE name='field_code'" },
      22: { drop: 'DROP TABLE IF EXISTS mechanism_correlations; ALTER TABLE scaleup_runs DROP COLUMN family_tag; ALTER TABLE scaleup_runs DROP COLUMN mechanism_json; ALTER TABLE distillation_corpus DROP COLUMN quality_score; ALTER TABLE distillation_corpus DROP COLUMN quality_scored_at',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='mechanism_correlations'" },
      23: { drop: 'DROP TABLE IF EXISTS workflow_action_logs; DROP TABLE IF EXISTS experiment_feedback_candidates; DROP TABLE IF EXISTS experiment_attachments; ALTER TABLE experiment_measurements DROP COLUMN reviewed_by_user_id; ALTER TABLE experiment_measurements DROP COLUMN reviewed_by_name; ALTER TABLE experiment_measurements DROP COLUMN reviewed_at; ALTER TABLE experiment_measurements DROP COLUMN review_note; DROP TABLE IF EXISTS experiment_measurements; DROP TABLE IF EXISTS experiment_samples; DROP TABLE IF EXISTS experiment_assignments; DROP TABLE IF EXISTS experiment_records; DROP TABLE IF EXISTS decision_run_manifests; DROP TABLE IF EXISTS whatif_runs; ALTER TABLE hazop_rows DROP COLUMN reviewed_by_user_id; ALTER TABLE hazop_rows DROP COLUMN reviewed_by_name; ALTER TABLE hazop_rows DROP COLUMN reviewed_at; ALTER TABLE hazop_studies DROP COLUMN version_no; ALTER TABLE hazop_studies DROP COLUMN parent_study_id; ALTER TABLE hazop_studies DROP COLUMN approved_by_user_id; ALTER TABLE hazop_studies DROP COLUMN approved_by_name; ALTER TABLE hazop_studies DROP COLUMN approved_at; ALTER TABLE hazop_studies DROP COLUMN content_sha256; DROP INDEX IF EXISTS idx_sop_documents_parent; ALTER TABLE sop_documents DROP COLUMN parent_sop_id; ALTER TABLE sop_documents DROP COLUMN issued_by_user_id; ALTER TABLE sop_documents DROP COLUMN issued_by_name; ALTER TABLE sop_documents DROP COLUMN issued_at; ALTER TABLE sop_documents DROP COLUMN content_sha256; ALTER TABLE moc_requests DROP COLUMN requester_user_id; ALTER TABLE moc_requests DROP COLUMN approver_user_id; ALTER TABLE moc_requests DROP COLUMN self_approval_exception; ALTER TABLE scaleup_projects DROP COLUMN completed_at; ALTER TABLE scaleup_projects DROP COLUMN completed_by_user_id; ALTER TABLE scaleup_projects DROP COLUMN completed_by_name; ALTER TABLE scaleup_projects DROP COLUMN archived_at; ALTER TABLE scaleup_projects DROP COLUMN archived_by_user_id; ALTER TABLE scaleup_projects DROP COLUMN archived_by_name',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_records'" },
      24: { drop: "ALTER TABLE experiment_measurements DROP COLUMN review_mode; ALTER TABLE moc_requests DROP COLUMN review_mode; ALTER TABLE sop_documents DROP COLUMN review_mode; ALTER TABLE sop_documents DROP COLUMN created_by_user_id; ALTER TABLE sop_documents DROP COLUMN created_by_name",
            check: "SELECT 1 FROM pragma_table_info('experiment_measurements') WHERE name='review_mode'" },
      25: { drop: 'DROP TABLE IF EXISTS audit_archive_anchors',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_archive_anchors'" },
      26: { drop: 'DROP TABLE IF EXISTS decision_run_snapshots',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_run_snapshots'" },
      27: { drop: 'ALTER TABLE scaleup_runs DROP COLUMN run_snapshot_json',
            check: "SELECT 1 FROM pragma_table_info('scaleup_runs') WHERE name='run_snapshot_json'" },
      28: { drop: "DROP TABLE IF EXISTS doe_campaign_constraints; DROP TABLE IF EXISTS doe_campaign_factors; ALTER TABLE doe_runs DROP COLUMN random_order; ALTER TABLE doe_runs DROP COLUMN design_type",
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='doe_campaign_factors'" },
      29: { drop: "DROP TABLE IF EXISTS experiment_sample_events; ALTER TABLE experiment_records DROP COLUMN protocol_snapshot_json; ALTER TABLE experiment_records DROP COLUMN acceptance_criteria_json; ALTER TABLE experiment_records DROP COLUMN acceptance_result_json; ALTER TABLE experiment_records DROP COLUMN deviation_json; ALTER TABLE experiment_records DROP COLUMN method_version; ALTER TABLE experiment_records DROP COLUMN instrument_calibration_status",
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_sample_events'" },
      30: { drop: "DROP TABLE IF EXISTS experiment_training_jobs; DROP TABLE IF EXISTS training_staging_items; ALTER TABLE doe_runs DROP COLUMN source_measurement_id; ALTER TABLE doe_runs DROP COLUMN source_type; ALTER TABLE doe_runs DROP COLUMN source_operator_name; ALTER TABLE doe_runs DROP COLUMN source_reason",
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='training_staging_items'" },
      31: { drop: 'DROP TABLE IF EXISTS report_registry',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='report_registry'" },
      32: { drop: 'DROP TABLE IF EXISTS batch_lineage_events',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_lineage_events'" },
      35: { drop: 'DROP TABLE IF EXISTS ml_model_cards',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ml_model_cards'" },
      36: { drop: 'DROP TABLE IF EXISTS process_pack_scaleup_templates',
            check: "SELECT 1 FROM sqlite_master WHERE type='table' AND name='process_pack_scaleup_templates'" },
      37: { drop: 'ALTER TABLE econ_field_links DROP COLUMN required_for_formal_calc',
            check: "SELECT 1 FROM pragma_table_info('econ_field_links') WHERE name='required_for_formal_calc'" },
      38: { drop: "ALTER TABLE econ_field_links DROP COLUMN measurement_role; ALTER TABLE econ_field_links DROP COLUMN pricing_eligibility",
            check: "SELECT 1 FROM pragma_table_info('econ_field_links') WHERE name='measurement_role'" },
      39: { drop: 'DROP INDEX IF EXISTS idx_audit_logs_target_time; DROP INDEX IF EXISTS idx_audit_logs_time',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_target_time'" },
      41: { drop: 'DROP INDEX IF EXISTS idx_audit_logs_target_time; DROP INDEX IF EXISTS idx_audit_logs_time',
            check: "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_target_time'" },
    };
    const latestArtifact = LATEST_PACK_ARTIFACTS[LATEST];
    const s1 = path.join(fixDir,'s1.db');
    fs.copyFileSync(baseFix,s1);
    let s1snapOk=false, s1err=null;
    if(!latestArtifact){
      s1err=new Error(`SM2 场景1 未登记 v${LATEST} 迁移包产物，请在 LATEST_PACK_ARTIFACTS 补登记`);
    }else{
      { const d=new BetterSqlite(s1);
        if(typeof latestArtifact.drop==='function') latestArtifact.drop(d); else d.exec(latestArtifact.drop);
        d.pragma(`user_version = ${LATEST-1}`); d.close(); }
      try{
        dbMod.initDatabase(s1);                 // 触发升级前快照 + 重迁到 LATEST
        const d2=dbMod.getDatabase();
        const ver=d2.pragma('user_version',{simple:true});
        const snapDir=path.join(fixDir,'db-snapshots');
        const snaps=fs.existsSync(snapDir)?fs.readdirSync(snapDir):[];
        const pre=snaps.filter(f=>f.startsWith(`pre-upgrade-v${LATEST-1}-to-v${LATEST}-`)&&f.endsWith('.db'));
        const artifactBack=d2.prepare(latestArtifact.check).get();
        s1snapOk = ver===LATEST && pre.length===1 && !!artifactBack;
      }catch(e){ s1err=e; }
    }
    await t('场景1 升级前快照已生成(pre-upgrade-*)且重迁至 LATEST',()=>{ if(s1err) throw s1err; assert(s1snapOk,'期望快照生成+版本达标+产物回补'); });

    await t('v102 中途失败整包回滚并保持 user_version=101',()=>{
      const p=path.join(fixDir,'v102-malformed.db'); fs.copyFileSync(baseFix,p);
      const d=new BetterSqlite(p); d.exec(mig.V102_REVERSE_SQL);
      d.exec('CREATE TABLE source_mapping_revision_revocations (revocation_id TEXT PRIMARY KEY)');
      d.pragma('user_version = 101'); d.close();
      let error=null; try{ dbMod.initDatabase(p); }catch(e){ error=e; }
      try{ dbMod.closeDatabase(); }catch(_e){}
      assertNotNull(error,'畸形同名 v102 表必须使迁移失败'); assertEq(error.name,'MigrationError');
      const check=new BetterSqlite(p);
      assertEq(check.pragma('user_version',{simple:true}),101,'失败不得推进 user_version');
      assertEq(check.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('source_mapping_revision_revocation_receipts','source_mapping_revision_revocation_tasks')").get().n,0,
        '失败不得残留同包新建的子表');
      assertEq(check.prepare('PRAGMA table_info(source_mapping_revision_revocations)').all().map(x=>x.name).join(','),'revocation_id',
        '迁移失败不得改写预存的畸形表');
      check.close();
    });

    await t('v103 中途失败整包回滚并保持 user_version=102',()=>{
      const p=path.join(fixDir,'v103-malformed.db'); fs.copyFileSync(baseFix,p);
      const d=new BetterSqlite(p); d.exec(mig.V103_REVERSE_SQL);
      d.exec('CREATE TABLE task_batch_alignment_reviews (review_id TEXT PRIMARY KEY)');
      d.pragma('user_version = 102'); d.close();
      let error=null; try{ dbMod.initDatabase(p); }catch(e){ error=e; }
      try{ dbMod.closeDatabase(); }catch(_e){}
      assertNotNull(error,'畸形同名 v103 表必须使迁移失败'); assertEq(error.name,'MigrationError');
      const check=new BetterSqlite(p);
      assertEq(check.pragma('user_version',{simple:true}),102,'失败不得推进 user_version');
      assertEq(check.prepare('PRAGMA table_info(task_batch_alignment_reviews)').all().map(x=>x.name).join(','),'review_id',
        '迁移失败不得改写预存的畸形表');
      check.close();
    });

    // —— 场景1b（A1-F 同轮）：升级前快照必须自成一池轮转，且不得误伤滚动池 ——
    // 原行为是**永不清理**（V5.2 B-1 刻意如此），实测一个月攒 97 MB 且仍在涨。改为按
    // PRE_UPGRADE_SNAPSHOT_KEEP 轮转后，必须钉死三件事，否则下次有人调回"永不清理"或
    // 把两个池子写串了都没人知道：
    //   ① 超出上限的旧升级前快照会被清掉（否则等于没改）；
    //   ② **新生成的那份必须还在**——先删后建会让"迁移前一定有备份"这条失效；
    //   ③ 滚动池 snapshot-* 不得被这次轮转误伤（两池靠前缀互斥）。
    let s1bErr=null, s1bKept=null, s1bRollingKept=null, s1bNewestKept=false;
    try{
      const snapDir=path.join(fixDir,'db-snapshots');
      const KEEP=dbMod.PRE_UPGRADE_SNAPSHOT_KEEP;
      assert(Number.isInteger(KEEP)&&KEEP>0,'PRE_UPGRADE_SNAPSHOT_KEEP 必须导出为正整数，门才能守住它');
      // 场景1已在同一临时目录生成过滚动快照。先清掉旧的 test-only rolling pool，
      // 避免 guardDatabaseHealth 的正常 DB_SNAPSHOT_KEEP 轮转与本项要测的升级前池隔离互相干扰。
      for (const f of fs.readdirSync(snapDir).filter(name => name.startsWith('snapshot-'))) {
        fs.unlinkSync(path.join(snapDir, f));
      }
      // 造 KEEP+3 份"陈旧"的升级前快照（mtime 依次更老），外加 2 份滚动池快照。
      fs.mkdirSync(snapDir,{recursive:true});
      for(let i=0;i<KEEP+3;i++){
        const f=path.join(snapDir,`pre-upgrade-v1-to-v2-stale-${i}.db`);
        fs.writeFileSync(f,'STALE');
        const old=Date.now()-(i+10)*86400000;
        fs.utimesSync(f,new Date(old),new Date(old));
      }
      for(let i=0;i<2;i++){
        const f=path.join(snapDir,`snapshot-rolling-${i}.db`);
        fs.writeFileSync(f,'ROLL');
        const old=Date.now()-(i+50)*86400000;
        fs.utimesSync(f,new Date(old),new Date(old));
      }
      // 再跑一次升级 → 触发一份新的升级前快照 + 轮转
      const s1b=path.join(fixDir,'s1b.db');
      fs.copyFileSync(baseFix,s1b);
      { const d=new BetterSqlite(s1b); if(typeof latestArtifact.drop==='function') latestArtifact.drop(d); else d.exec(latestArtifact.drop);
        d.pragma(`user_version = ${LATEST-1}`); d.close(); }
      dbMod.initDatabase(s1b);
      const after=fs.readdirSync(snapDir);
      s1bKept=after.filter(f=>f.startsWith('pre-upgrade-')&&f.endsWith('.db'));
      // 滚动池数量不是常数：initDatabase 每次都会给健康库补一份 snapshot-*，
      // 所以只能按**文件名**钉死"我造的那两份还在"，不能断言总数。
      s1bRollingKept=['snapshot-rolling-0.db','snapshot-rolling-1.db'].filter(f=>after.includes(f));
      s1bNewestKept=s1bKept.some(f=>!f.includes('stale-'));
    }catch(e){ s1bErr=e; }
    await t('场景1b 升级前快照自成一池按上限轮转，保住新生成的那份且不误伤滚动池',()=>{
      if(s1bErr) throw s1bErr;
      assertEq(s1bKept.length,dbMod.PRE_UPGRADE_SNAPSHOT_KEEP,
        `升级前快照应轮转至上限 ${dbMod.PRE_UPGRADE_SNAPSHOT_KEEP} 份，实际 ${s1bKept.length} 份：`
        +'数量不减说明轮转没生效（回到无上限增长），数量更少说明连新生成的也删了');
      assert(s1bNewestKept,
        '本次新生成的升级前快照被轮掉了——先删后建会让"迁移前一定有备份"这条验收失效');
      assertEq(s1bRollingKept.length,2,
        `滚动池 snapshot-* 被升级前轮转误伤：预置的 2 份只剩 ${s1bRollingKept.length} 份（${s1bRollingKept.join('、')}）`);
    });

    // —— 场景2（R-1 硬停）——
    // 显式钉死 v16→v17：回退到 16 但保留 v17 已加的 scaleup_runs 列 → 重迁 v17 ALTER 撞
    // "duplicate column" → MigrationError。历史包已冻结（v17 永远是该 ALTER 包），本场景对
    // 后续新增迁移版本永久稳定（失败发生在 v17，走不到 v18+）。
    const s2 = path.join(fixDir,'s2.db');
    fs.copyFileSync(baseFix,s2);
    { const d=new BetterSqlite(s2); d.pragma('user_version = 16'); d.close(); }
    const fallbackFile=path.join(process.cwd(),'chemical-decision.db');
    const fallbackPre=fs.existsSync(fallbackFile);
    let threw=null;
    try{ dbMod.initDatabase(s2); }catch(e){ threw=e; }
    await t('场景2 迁移失败抛 MigrationError（不落 fallback 空库）',()=>{
      assertNotNull(threw,'应抛错而非静默 fallback');
      assertEq(threw.name,'MigrationError','错误类型');
      assert(fallbackPre || !fs.existsSync(fallbackFile),'不得在 cwd 新建 fallback 空库');
    });
    await t('场景2 失败后 fixture user_version 未前进（整包回滚）',()=>{
      const d=new BetterSqlite(s2); const v=d.pragma('user_version',{simple:true}); d.close();
      assertEq(v,16,'版本应仍为回退值 16（v17 整包回滚）');
    });

    // 复原主库单例（前两次 initDatabase 已把全局 db 指向 fixture / 关闭）
    try{ db = dbMod.initDatabase(path.join(testDir,'gongzhice.db')); }catch(e){ console.log(`${C.yellow}⚠ SM2 复原主库失败: ${e.message}${C.reset}`); }
  }

  // ══ SM3 迁移后校验（V5.2 M3：integrity/哨兵表/版本终检）══════════════════════
  section('SM3 迁移后校验 (M3)');
  {
    const mig = require(path.join(R,'dist/main/db-migrations'));
    const BetterSqlite = require('better-sqlite3');
    const LATEST = mig.LATEST_MIGRATION_VERSION;
    const PENDING_KEY = 'migration_pending__unique_idx_node_metrics_field';

    // 健康主库：两种模式均通过（appliedAny=true 含 integrity_check）
    await t('verifyPostMigration(db,false) 健康库通过', ()=>{ mig.verifyPostMigration(db,false); });
    await t('verifyPostMigration(db,true) 健康库通过(含 integrity_check)', ()=>{ mig.verifyPostMigration(db,true); });
    await t('主库唯一索引已建立且无 pending 标记（v3 净数据 happy path）', ()=>{
      const idx=db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_node_metrics_field'").get();
      assertNotNull(idx,'唯一索引应存在');
      const row=db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(PENDING_KEY);
      assert(!row,'不应有 pending 标记');
    });

    const fx=path.join(testDir,'m3fix'); fs.mkdirSync(fx,{recursive:true});
    const base=path.join(fx,'base.db'); db.exec(`VACUUM INTO '${base.replace(/'/g,"''")}'`);

    await t('哨兵表缺失 → 抛 MigrationError', ()=>{
      // V6.0 Q4：moc_requests 已随 v43 退役、不再是哨兵；改用仍在册的哨兵表 whatif_runs 验证缺失阻断。
      const p=path.join(fx,'nosentinel.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.exec('DROP TABLE whatif_runs');
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'应抛错'); assertEq(e.name,'MigrationError');
    });
    await t('user_version < LATEST → 抛 MigrationError', ()=>{
      const p=path.join(fx,'lowver.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma(`user_version = ${LATEST-1}`);
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'应抛错'); assertEq(e.name,'MigrationError');
    });
    await t('user_version > LATEST → fail-closed 阻断旧程序写入', ()=>{
      const p=path.join(fx,'hiver.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma(`user_version = ${LATEST+1}`);
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'高版本库必须阻断'); assertEq(e.name,'MigrationError');
    });
    await t('v59 同名畸形来源档案表必须整包回滚并停在 v58', ()=>{
      const p=path.join(fx,'v59-malformed.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      reverseEvidenceFixturePacks(d, mig); require('../helpers/reverse-v117-fixture')(d,mig); d.exec(mig.V60_REVERSE_SQL + mig.V59_REVERSE_SQL);
      d.exec('CREATE TABLE source_profiles (profile_id TEXT PRIMARY KEY)');
      d.pragma('user_version = 58');
      let e=null; try{ mig.finalizeMigrationBaseline(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true});
      const cols=d.prepare('PRAGMA table_info(source_profiles)').all().map(x=>x.name).join(',');
      const siblings=d.prepare(`SELECT COUNT(*) AS n FROM sqlite_master
        WHERE type='table' AND name IN ('source_profile_operations','source_profile_mapping_revisions','source_profile_mappings')`).get().n;
      d.close();
      assertNotNull(e,'v59 畸形同名表必须阻断'); assertEq(e.name,'MigrationError');
      assertEq(ver,58,'v59 失败后必须停在 v58');
      assertEq(cols,'profile_id','畸形表必须原样保留');
      assertEq(siblings,0,'失败不得残留半包来源档案表');
    });
    await t('foreign_key_check 具名历史豁免仅告警不阻断（decision_snapshots）', ()=>{
      // decision_snapshots 是显式历史兼容白名单；其它表不得继承此豁免。
      const p=path.join(fx,'orphan.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.prepare("INSERT INTO decision_snapshots(snapshot_id,task_id) VALUES('SM3-orphan',9999999)").run();
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assert(!e,'具名历史表孤儿应仅告警');
    });
    await t('foreign_key_check 正式事实表孤儿在无迁移启动也必须阻断', ()=>{
      const p=path.join(fx,'formal-orphan.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.prepare(`INSERT INTO recommendation_effectiveness
        (recommendation_id,task_id,updated_at) VALUES (-990001,-990002,?)`).run(new Date().toISOString());
      let e=null; try{ mig.verifyPostMigration(d,false); }catch(x){ e=x; } d.close();
      assertNotNull(e,'正式事实表 FK 孤儿必须阻断'); assertEq(e.name,'MigrationError');
    });
    await t('v3 遇跨节点重复 field_code 整包回滚且不推进版本', ()=>{
      const p=path.join(fx,'v3-duplicate.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      // A raw connection to a head snapshot needs the same v125 UDFs as initDatabase.
      require(path.join(R, 'dist/main/migrations/v125')).bindEvidenceDefinitionFunctions(d);
      d.exec('DROP INDEX idx_node_metrics_field');
      const sample=d.prepare('SELECT field_code FROM cp_graph_node_metrics LIMIT 1').get();
      d.prepare(`INSERT INTO cp_graph_nodes(node_id,node_type,display_name,x,y)
        VALUES ('SM3-v3-duplicate-node','unit','v3 duplicate fixture',0,0)`).run();
      d.prepare(`INSERT INTO cp_graph_node_metrics(node_id,field_code)
        VALUES ('SM3-v3-duplicate-node',?)`).run(sample.field_code);
      d.pragma('user_version = 2');
      let e=null; try{ mig.finalizeMigrationBaseline(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true}); d.close();
      assertNotNull(e,'重复 field_code 必须阻断 v3'); assertEq(e.name,'MigrationError');
      assertEq(ver,2,'v3 失败后 user_version 必须保持 v2');
    });
    // ── R64：legacy 基线「这是不是 v1 之前的老库」判据 ─────────────────────────
    // 2026-09-09 现场事故：原判据是"sqlite_master 里表数 > 0 即老库"，于是**任何在 stamp v1
    // 之前被打断的现代库**都会被拿去 ALTER 早已 DROP 的 process_metric_definitions，缺表被判
    // 成非幂等错误 → 硬停 → 永不自愈（现场连续 8 次启动同一错误）。
    // ⚠ 下面第二条原名「legacy 基线非幂等错误必须抛出且不得 stamp v1」，夹具把
    // property_correlations 打成畸形表——但实测逼红它的一直是 process_metric_definitions
    // 那条（在数组里排得更前），**把破坏动作整行删掉报错一字不变**。它从来没走过自己声称
    // 要守的路径，反而一直踩在把现场打砖的那条路径上通过。这里就地升级，不是刷掉。
    await t('R64-A① isLegacySchemaDatabase 只认老 schema 哨兵表，不看表数', ()=>{
      const legacyBaseline = require(path.join(R,'dist/main/migrations/legacy-baseline'));
      const sentinels = legacyBaseline.LEGACY_SCHEMA_SENTINEL_TABLES;
      const p=path.join(fx,'r64-sentinel-probe.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p);
      const tables=d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
      const stillModern=sentinels.filter(name=>
        d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
      const before=legacyBaseline.isLegacySchemaDatabase(d);
      d.exec('CREATE TABLE device_area_templates (id INTEGER PRIMARY KEY)');
      const after=legacyBaseline.isLegacySchemaDatabase(d);
      d.close();
      assertGt(sentinels.length,0,'哨兵清单为空 = 判据恒假 = 老库严格模式被静默摘除');
      assertGt(tables,100,'夹具前提：base 必须是表数远大于 0 的现代库');
      assertEq(stillModern.length,0,
        `哨兵表必须是现代 schema 不再建的表，否则判据恒真；实际仍存在：${stillModern.join('、')}`);
      assertEq(before,false,'表数 178 的现代库不得被判成 legacy 存量库');
      assertEq(after,true,'出现任一老 schema 哨兵表即必须判为 legacy 存量库');
    });
    await t('R64-A② legacy 存量库的畸形表必须抛出且不得 stamp v1', ()=>{
      const p=path.join(fx,'legacy-malformed.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      // 造一个**真的**老库：带齐基线要 ALTER 的三张老 schema 表（否则红在缺表上，与本条无关）。
      for (const tbl of ['process_metric_definitions','stage_result_definitions','product_quality_metric_definitions']) {
        d.exec(`CREATE TABLE ${tbl} (id INTEGER PRIMARY KEY)`);
      }
      d.exec('DROP TABLE property_correlations; CREATE TABLE property_correlations(id INTEGER PRIMARY KEY)');
      d.pragma('user_version = 0');
      let e=null; try{ mig.migrateOldTables(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true}); d.close();
      assertNotNull(e,'畸形存量表不得被 legacy 基线吞错'); assertEq(e.name,'MigrationError');
      assertEq(ver,0,'legacy 基线失败不得推进版本');
      // 这条断言才是本测试的全部意义：必须红在夹具真正破坏的那张表上。
      assert(/no such column: fluid/.test(e.message),
        `必须红在畸形的 property_correlations 上（建索引时缺 fluid 列），实际：${e.message}`);
    });
    await t('R64-A③ legacy 存量库缺老 schema 表仍必须硬失败（严格模式一字未放宽）', ()=>{
      const p=path.join(fx,'legacy-missing-table.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.exec('CREATE TABLE device_area_templates (id INTEGER PRIMARY KEY)'); // 哨兵在 → 判为老库
      d.pragma('user_version = 0');
      let e=null; try{ mig.migrateOldTables(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true}); d.close();
      assertNotNull(e,'老库缺表必须硬失败'); assertEq(e.name,'MigrationError');
      assert(/no such table: process_metric_definitions/.test(e.message),`实际：${e.message}`);
      assertEq(ver,0,'失败不得推进版本');
    });
    await t('R64-A④ stamp v1 之前被打断的现代库必须自愈到 LATEST', ()=>{
      const schema = require(path.join(R,'dist/main/db-schema'));
      const p=path.join(fx,'interrupted-fresh.db');
      for (const s of ['','-wal','-shm']) { try{ fs.unlinkSync(p+s); }catch(_ignored){ /* 首次运行没有残留 */ } }
      // 造"首启被打断"的库：主 schema 已建、user_version 仍是 0——createCoreSchema 的每条
      // CREATE 各自提交，崩溃/强杀/只拷走主库丢下 -wal 都会落在这个形态上。
      let d=new BetterSqlite(p); d.pragma('journal_mode = WAL'); schema.createCoreSchema(d);
      const tablesBefore=d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
      const verBefore=d.pragma('user_version',{simple:true});
      d.close();
      // createAllTables 的迁移核心三步（种子与运行模式档案不在本条守备范围）
      d=new BetterSqlite(p); d.pragma('foreign_keys = ON');
      let e=null;
      try { mig.migrateOldTables(d); schema.createCoreSchema(d); mig.finalizeMigrationBaseline(d); }
      catch(x){ e=x; }
      const verAfter=d.pragma('user_version',{simple:true});
      const tablesAfter=d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
      d.close();
      assertGt(tablesBefore,0,'夹具前提：被打断的库必须已经有表');
      assertEq(verBefore,0,'夹具前提：必须尚未 stamp');
      assert(!e,`被打断的现代库必须自愈，实际抛出：${e&&e.message}`);
      assertEq(verAfter,LATEST,'自愈后必须一路迁到 LATEST');
      assertGt(tablesAfter,tablesBefore,'自愈必须补齐 v2+ 的表');
    });
    await t('v53 同名畸形表必须回滚并停在 v52', ()=>{
      const p=path.join(fx,'v53-malformed.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.exec(V55_REVERSE_SQL);
      d.exec(V54_REVERSE_SQL);
      d.exec(V53_REVERSE_SQL);
      d.exec(`CREATE TABLE recommendation_effectiveness(
        recommendation_id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, updated_at TEXT NOT NULL)`);
      d.pragma('user_version = 52');
      let e=null; try{ mig.finalizeMigrationBaseline(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true});
      const cols=d.prepare('PRAGMA table_info(recommendation_effectiveness)').all().map(x=>x.name).join(',');
      d.close();
      assertNotNull(e,'v53 畸形表必须阻断'); assertEq(e.name,'MigrationError');
      assertEq(ver,52,'v53 失败后必须停在 v52'); assertEq(cols,'recommendation_id,task_id,updated_at');
    });
    await t('v54 同名畸形表必须回滚并停在 v53', ()=>{
      const p=path.join(fx,'v54-malformed.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.exec(V55_REVERSE_SQL);
      d.exec(V54_REVERSE_SQL);
      d.exec(`CREATE TABLE causal_attribution_reports(
        id TEXT PRIMARY KEY, task_id INTEGER NOT NULL, created_at TEXT NOT NULL)`);
      d.pragma('user_version = 53');
      let e=null; try{ mig.finalizeMigrationBaseline(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true});
      const cols=d.prepare('PRAGMA table_info(causal_attribution_reports)').all().map(x=>x.name).join(',');
      d.close();
      assertNotNull(e,'v54 畸形表必须阻断'); assertEq(e.name,'MigrationError');
      assertEq(ver,53,'v54 失败后必须停在 v53'); assertEq(cols,'id,task_id,created_at');
    });
    await t('v55 迁移前发现批次经济孤儿必须回滚并保留原行', ()=>{
      const p=path.join(fx,'v55-orphan.db'); fs.copyFileSync(base,p);
      const d=new BetterSqlite(p); d.pragma('foreign_keys = OFF');
      d.exec(V55_REVERSE_SQL);
      d.prepare(`INSERT INTO batch_economic_results
        (id,batch_id,created_at,updated_at) VALUES ('SM3-v55-orphan','missing-batch',?,?)`)
        .run(new Date().toISOString(),new Date().toISOString());
      d.pragma('user_version = 54');
      let e=null; try{ mig.finalizeMigrationBaseline(d); }catch(x){ e=x; }
      const ver=d.pragma('user_version',{simple:true});
      const kept=!!d.prepare("SELECT 1 FROM batch_economic_results WHERE id='SM3-v55-orphan'").get();
      d.close();
      assertNotNull(e,'v55 存量孤儿必须阻断'); assertEq(e.name,'MigrationError');
      assertEq(ver,54,'v55 失败后必须停在 v54'); assertEq(kept,true,'失败不得删除原始孤儿行');
    });
  }

  // ══ SM4 存量库升级演练（V5.2 M4：fixture + dry-run）══════════════════════
  section('SM4 存量库升级演练 (M4)');
  {
    const { runMigrationDrill } = require(path.join(R,'scripts/migration-drill'));
    const drill = runMigrationDrill({ workDir: path.join(testDir,'m4fix'), writeReport: false, keep: true });
    const byName = Object.fromEntries(drill.scenarios.map(s => [s.name, s]));

    await t('M4 clean-v1-to-current：v1 fixture 升至 LATEST 且哨兵结构齐全', ()=>{
      const s = byName['clean-v1-to-current'];
      assertNotNull(s, '应有 clean-v1-to-current 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.before.version, 1, '起点应为 v1');
      assertEq(s.after.version, drill.latest, '终点应为 LATEST');
      assertEq(s.after.retiredTablesGone, true, 'v43 退役表（moc/doe/experiment）升级后应不存在');
      assertEq(s.after.hasModelTrainingRuns, true, 'model_training_runs 应落地');
      assertEq(s.after.graphSnapshotsPrevSha, true, 'graph_snapshots.prev_sha256 应落地');
    });

    await t('M4 missing-index-v2：缺索引 fixture 经 v3 补唯一索引', ()=>{
      const s = byName['missing-index-v2'];
      assertNotNull(s, '应有 missing-index-v2 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.before.nodeMetricsIndexExists, false, '起点应缺 idx_node_metrics_field');
      assertEq(s.after.nodeMetricsIndexUnique, true, '终点应为唯一索引');
      assert(!s.after.pendingUniqueIndex, '干净数据不应留下 pending 标记');
    });

    await t('M4 duplicate-field-code-v2：重复 field_code 阻断 v3 且原库不推进', ()=>{
      const s = byName['duplicate-field-code-v2'];
      assertNotNull(s, '应有 duplicate-field-code-v2 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.after.version, 2, '脏数据必须停在 v2，禁止假成功推进版本');
      assertEq(s.after.nodeMetricsIndexUnique, false, '阻断后应保留原非唯一索引与原数据');
      assert(!s.after.pendingUniqueIndex, '阻断式迁移不再用 pending 标记伪装约束已落地');
      assert(/field_code/.test(s.error || ''), '错误应点名 field_code 唯一性冲突');
    });

    await t('M4 dry-run-plan：getMigrationPlan 只预览不推进 user_version', ()=>{
      const s = byName['dry-run-plan'];
      assertNotNull(s, '应有 dry-run-plan 场景');
      assertEq(s.ok, true, s.error || '场景应通过');
      assertEq(s.before.version, 2, '起点应为 v2');
      assertEq(s.after.version, 2, 'dry-run 不应修改 user_version');
      assertEq(s.plan[0].version, 3, 'v2 后第一包应为 v3');
      assertEq(s.plan[s.plan.length-1].version, drill.latest, '预览末尾应到 LATEST');
    });
  }

  // ══ SQ1 v42 训练解耦迁移（V6.0 Q1）——v43 退役后不再独立可测，覆盖并入 SQ4 ══════════
  // v43（Q4）退役并删除了 experiment_* 系表，而 SQ1 依赖“init 到 head 后再向 experiment_* 表插入”
  // 构造 v42 前态——该路径在 head=v43 下必然崩溃（表已删）。v42 迁移本身未改动（已 Fable 评审入 main），
  // 其“证据连续性 + 孤儿 job 不迁 + 中途失败回滚”已由 SQ4 的 v41→v42→v43 真实升级链等价覆盖（更贴近生产升级路径）。
  section('SQ1 v42 训练解耦迁移 (Q1)');
  {
    for (let _i = 0; _i < 10; _i++) skip('SQ1 已并入 SQ4（v43 退役 experiment_* 表后无法独立构造 v42 前态）');
  }

  // ══ SQ4 v43 非核心模块退役删表（V6.0 Q4：TC-SAFE-005 五副本 + 证据连续性）══════════
  section('SQ4 v43 退役删表 (Q4)');
  {
    const BetterSqlite = require('better-sqlite3');
    const mig = require(path.join(R,'dist/main/db-migrations'));
    const registry = require(path.join(R,'dist/services/model-registry-service')).modelRegistryService;
    const cards = require(path.join(R,'dist/services/model-card-service')).modelCardService;
    const LATEST = mig.LATEST_MIGRATION_VERSION;
    const fxDir = path.join(testDir,'sq4'); fs.mkdirSync(fxDir,{recursive:true});
    const RETIRED = ['doe_campaign_constraints','doe_campaign_factors','doe_runs','doe_campaigns','experiment_training_jobs','training_staging_items','experiment_sample_events','experiment_feedback_candidates','experiment_attachments','experiment_measurements','experiment_samples','experiment_assignments','experiment_records','hazop_rows','hazop_studies','moc_requests'];
    const hasTable = (d,n)=>!!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n);

    // —— 副本① 空库全量建到 head：无退役表残留 ——
    await t('SQ4-1 空库全量建到 head：退役表零残留 + user_version=LATEST + fk_check=0', ()=>{
      const p=path.join(fxDir,'fresh.db'); dbMod.initDatabase(p); const d=dbMod.getDatabase();
      assertEq(d.pragma('user_version',{simple:true}), LATEST, 'user_version 应=LATEST');
      const residual = RETIRED.filter(n=>hasTable(d,n));
      assertEq(residual.length, 0, '退役表应零残留：'+residual.join(','));
      assert(hasTable(d,'sop_documents'),'sop_documents 应保留');
      assert(hasTable(d,'model_training_runs'),'model_training_runs 应保留');
      assertEq(d.pragma('foreign_key_check').length, 0, 'fk_check 应=0');
      dbMod.closeDatabase();
    });

    // —— 副本② v42 库 Demo 清理后专属表全空 → 完整删除、共享/SOP/核心数据不变 ——
    await t('SQ4-2 v42 专属表全空 → v43 完整删除；共享表/SOP/核心数据不变', ()=>{
      const p=path.join(fxDir,'empty42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      d.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('sq4u2','SQ4 U2','x','admin')").run();
      d.prepare("INSERT INTO sop_documents (title,process_code,content_json,status) VALUES ('SQ4 保留 SOP','SQ4_PC','{}','draft')").run();
      const usersBefore = d.prepare("SELECT COUNT(*) AS n FROM users").get().n;
      reverseEvidenceFixturePacks(d, mig); require('../helpers/reverse-v117-fixture')(d,mig); d.exec(mig.V60_REVERSE_SQL + mig.V59_REVERSE_SQL);
      d.exec(V43_RECREATE_RETIRED_SQL); d.pragma('user_version = 42'); dbMod.closeDatabase();
      dbMod.initDatabase(p); d=dbMod.getDatabase();
      assertEq(d.pragma('user_version',{simple:true}), LATEST, '应升到 LATEST');
      assertEq(RETIRED.filter(n=>hasTable(d,n)).length, 0, '退役表应删净');
      assert(hasTable(d,'sop_documents'),'sop_documents 表应保留');
      assertEq(d.prepare("SELECT COUNT(*) AS n FROM sop_documents WHERE title='SQ4 保留 SOP'").get().n, 1, 'SOP 数据应不变');
      assertEq(d.prepare("SELECT COUNT(*) AS n FROM users").get().n, usersBefore, '核心用户数据应不变');
      assertEq(d.pragma('foreign_key_check').length, 0, '删表后 fk_check 应=0');
      dbMod.closeDatabase();
    });

    // —— 副本③ 专属表仍有未迁移记录 → 迁移阻断、schema 与数据不变 ——
    await t('SQ4-3 专属表仍有未迁移记录（stray experiment_records）→ v43 阻断、结构与数据不变', ()=>{
      const p=path.join(fxDir,'stray42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      reverseEvidenceFixturePacks(d, mig); require('../helpers/reverse-v117-fixture')(d,mig); d.exec(mig.V60_REVERSE_SQL + mig.V59_REVERSE_SQL);
      d.exec(V43_RECREATE_RETIRED_SQL);
      d.prepare("INSERT INTO experiment_records (code,title,process_code,status) VALUES ('SQ4-STRAY','stray','SQ4_PC','completed')").run();
      d.pragma('user_version = 42'); dbMod.closeDatabase();
      let err=null; try{ dbMod.initDatabase(p); }catch(e){ err=e; }
      try{ dbMod.closeDatabase(); }catch(_e){ /* 失败 init 可能未持有单例 */ }
      assertNotNull(err,'应抛 MigrationError'); assertEq(err.name,'MigrationError');
      const c=new BetterSqlite(p);
      assertEq(c.pragma('user_version',{simple:true}), 42, '失败应停在 v42（整包回滚）');
      assert(hasTable(c,'experiment_records'),'experiment_records 应仍在（未删）');
      assertEq(c.prepare("SELECT COUNT(*) AS n FROM experiment_records WHERE code='SQ4-STRAY'").get().n, 1, 'stray 行应原样保留');
      c.close();
    });

    // —— 副本④ 存在模型训练外键引用（Q1 空表豁免面）：experiment_records 已清空，
    //     但 experiment_training_jobs/training_staging_items 保留已被 model_training_runs 引用的迁移行 → v43 放行删表、证据保留。
    await t('SQ4-4 已迁移训练证据（豁免面）→ v43 放行删表、model_training_runs 保留', ()=>{
      const p=path.join(fxDir,'migrated42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      reverseEvidenceFixturePacks(d, mig); require('../helpers/reverse-v117-fixture')(d,mig); d.exec(mig.V60_REVERSE_SQL + mig.V59_REVERSE_SQL);
      d.exec(V43_RECREATE_RETIRED_SQL);
      d.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('sq4mig','FEEDBACK','feedback:mig','{}','abc','consumed','SQ4')").run();
      d.prepare("INSERT INTO model_training_runs (candidate_id,process_code,source_type,source_reference,training_run_id,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name) VALUES (1,'sq4mig','LEGACY_MIGRATED','legacy:experiment_training_jobs:1','sq4mig-run','{}','abc','{}','{}','{}','validated','SQ4')").run();
      d.prepare("INSERT INTO training_staging_items (id,candidate_id,experiment_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (1,1,1,'sq4mig','consumed','{}','abc','SQ4')").run();
      d.prepare("INSERT INTO experiment_training_jobs (id,staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (1,1,'sq4mig','validated','{}','abc','SQ4')").run();
      d.pragma('user_version = 42'); dbMod.closeDatabase();
      dbMod.initDatabase(p); d=dbMod.getDatabase();
      assertEq(d.pragma('user_version',{simple:true}), LATEST, '已迁移证据应放行到 head');
      assertEq(RETIRED.filter(n=>hasTable(d,n)).length, 0, '退役表（含被引用 job/staging）应删净');
      assertEq(d.prepare('SELECT COUNT(*) AS n FROM model_training_runs').get().n, 1, '已迁移训练证据应保留');
      assertEq(d.pragma('foreign_key_check').length, 0, '删表后 fk_check 应=0');
      dbMod.closeDatabase();
    });

    // —— 副本④b 真实升级链（v41→v42→v43，等价覆盖 SQ1 证据连续性）：
    //     v41 建完整注册链（含 experiment_* 业务数据）→ 升级到 head：v42 迁移训练证据成功（证据连续），
    //     v43 因 experiment_records 等仍有业务数据（未做 Demo 清理）而安全阻断、整包回滚停在 v42。
    const snap = JSON.stringify({ schema_version:1, measurements:[{ sample_id:1, field_code:'feed_density', value_number:1.2 }, { sample_id:1, field_code:'quality', value_number:97.5 }] });
    const sha = crypto.createHash('sha256').update(snap).digest('hex');
    const trainRunId = 'sq4-run-1';
    const paths = { snapshot_path:'/real/ml/version_snapshots/sq4.json', artifact_paths:{ model_meta:'/real/ml/model_meta.json', scaler:'/real/ml/scaler.pkl', models:['/real/ml/sq4.pkl'] } };
    // V6.7 J31 起，注册闸要求指标自报**验证口径**：`validation_available!==true` 一律拒绝
    // （没有交叉验证的 r2 可能只是训练集内指标，拿它放行等于自己考自己）。
    // 本段测的是迁移可靠性，不是资格闸——夹具按当前契约如实声明口径即可。
    const metrics = { status:{ quality:{ r2:0.9, validation_available:true, validation_mode:'kfold_random', skill_score:0.9 } }, version:{ version_id:701, training_run_id:trainRunId, sample_count:1, target_count:1, snapshot_path:paths.snapshot_path, artifact_paths:paths.artifact_paths } };
    const validation = { receipt_type:'dataset_validation', passed:true, dataset_sha256:sha };
    const cfg = { feature_field_codes:['feed_density'], target_field_codes:['quality'], model_type:'xgboost' };
    const chain = path.join(fxDir,'chain.db');
    dbMod.initDatabase(chain); let cdb = dbMod.getDatabase();
    cdb.exec(V43_RECREATE_RETIRED_SQL); // head=v43 已删 experiment_*，先建回以复刻 v42 前态
    const adminId = Number(cdb.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('sq4-admin','SQ4 Admin','x','admin')").run().lastInsertRowid);
    const validatorId = Number(cdb.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('sq4-validator','SQ4 Validator','x','admin')").run().lastInsertRowid);
    const actor = { userId: adminId, name: 'SQ4 Admin', role: 'admin' };
    const validatorActor = { userId: validatorId, name: 'SQ4 Validator', role: 'admin' };
    const governance = require(path.join(R, 'dist/services/governance-service')).governanceService;
    governance.grantAccess(actor, adminId, 'MODEL_TRAINER', {
      action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'sq4_pc' },
    });
    const expId = Number(cdb.prepare("INSERT INTO experiment_records (code,title,process_code,status,owner_user_id,owner_name) VALUES ('SQ4-EXP','SQ4','sq4_pc','completed',?,'SQ4 Admin')").run(adminId).lastInsertRowid);
    const fbId = Number(cdb.prepare("INSERT INTO experiment_feedback_candidates (experiment_id,candidate_type,status,reason,created_by_name,training_eligible) VALUES (?,'model_calibration_candidate','confirmed','SQ4','SQ4 Admin',1)").run(expId).lastInsertRowid);
    const stagingId = Number(cdb.prepare("INSERT INTO training_staging_items (candidate_id,experiment_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (?,?,'sq4_pc','consumed',?,?, 'SQ4 Admin')").run(fbId, expId, snap, sha).lastInsertRowid);
    const jobId = Number(cdb.prepare(`INSERT INTO experiment_training_jobs (staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,model_version,validation_json,created_by_name,training_config_json,training_run_id,execution_status,training_metrics_json,artifact_paths_json)
      VALUES (?,'sq4_pc','validated',?,?,NULL,?,'SQ4 Admin',?,?,'succeeded',?,?)`).run(stagingId, snap, sha, JSON.stringify(validation), JSON.stringify(cfg), trainRunId, JSON.stringify(metrics), JSON.stringify(paths)).lastInsertRowid);
    const candId = Number(cdb.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('sq4_pc','FEEDBACK','feedback:sq4',?,?,'consumed','SQ4 Admin')").run(snap, sha).lastInsertRowid);
    const runEvId = Number(cdb.prepare(`INSERT INTO model_training_runs (candidate_id,process_code,source_type,source_reference,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
      VALUES (?,'sq4_pc','LEGACY_MIGRATED',?,?,?,?,?,?,?,?, 'validated',?,'SQ4 Admin')`).run(candId, 'legacy:experiment_training_jobs:'+jobId, trainRunId, JSON.stringify(cfg), snap, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), adminId).lastInsertRowid);
    const reg = registry.registerCandidate(runEvId, actor);
    const regId = reg.id; const evidenceSha = reg.evidence_sha256;
    governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
      action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(regId), scope: {},
    });
    governance.grantAccess(actor, validatorId, 'MODEL_VALIDATOR', {
      action: 'APPROVE', resource_type: 'MODEL_VALIDATION', resource_id: String(regId), scope: {},
    });
    cdb.prepare('UPDATE experiment_training_jobs SET model_version=? WHERE id=?').run(reg.model_version, jobId);
    registry.validate(regId, validatorActor); registry.approve(regId, 'SQ4 审批', validatorActor); cards.generate(regId, validatorActor);
    dbMod.closeDatabase();
    // 反向到 v41（drop 新表 + 还原 registry 结构 + 回填 training_job_id；experiment_* 业务行保留）
    { const d=new BetterSqlite(chain); reverseEvidenceFixturePacks(d, mig); require('../helpers/reverse-v117-fixture')(d,mig); d.exec(mig.V60_REVERSE_SQL + mig.V59_REVERSE_SQL); d.exec(V42_REVERSE_SQL); d.pragma('user_version = 41'); d.close(); }
    // 真实升级链 v41 → v42（成功） → v43（因 experiment 业务数据阻断）
    let chainErr=null; try{ dbMod.initDatabase(chain); }catch(e){ chainErr=e; }
    try{ dbMod.closeDatabase(); }catch(_e){ /* 失败 init 可能未持有单例 */ }
    await t('SQ4-4b 升级链：v42 迁移证据落地（证据连续）+ v43 因 experiment 业务数据安全阻断（停 v42）', ()=>{
      assertNotNull(chainErr,'v43 应因 experiment_records 未清理而阻断'); assertEq(chainErr.name,'MigrationError');
      const c=new BetterSqlite(chain);
      assertEq(c.pragma('user_version',{simple:true}), 42, 'v42 已提交、v43 回滚 → 停在 v42');
      const row=c.prepare("SELECT evidence_sha256, training_run_evidence_id FROM ml_model_registry WHERE id=?").get(regId);
      assertNotNull(row,'注册行应存在'); assertEq(row.evidence_sha256, evidenceSha,'v42 后 evidence_sha256 应不变（证据连续）');
      assertNotNull(row.training_run_evidence_id,'应改指 training_run_evidence_id');
      assertEq(c.prepare("SELECT COUNT(*) AS n FROM model_training_runs").get().n, 1, 'v42 应迁移出 1 条训练证据');
      const cardJoin=c.prepare("SELECT c2.id FROM ml_model_cards c2 JOIN ml_model_registry reg ON reg.id=c2.model_registry_id WHERE c2.model_registry_id=?").get(regId);
      assertNotNull(cardJoin,'模型卡外键应可 JOIN 重建后的 registry');
      assert(hasTable(c,'experiment_records'),'v43 阻断后 experiment_records 应仍在（未删）');
      c.close();
    });

    // —— 副本⑤ 迁移中途失败（orphan job，未迁移记录触发豁免面外阻断）→ 整包回滚 + 迁移前备份可恢复 ——
    await t('SQ4-5 orphan job 触发 v43 阻断 → 整包回滚 + 升级前备份存在且可恢复', ()=>{
      // 独立子目录，隔离 db-snapshots（避免其他副本的升级前快照混入本副本的备份断言）
      const odir=path.join(fxDir,'orphan'); fs.mkdirSync(odir,{recursive:true});
      const p=path.join(odir,'orphan42.db'); dbMod.initDatabase(p); let d=dbMod.getDatabase();
      reverseEvidenceFixturePacks(d, mig); require('../helpers/reverse-v117-fixture')(d,mig); d.exec(mig.V60_REVERSE_SQL + mig.V59_REVERSE_SQL);
      d.exec(V43_RECREATE_RETIRED_SQL);
      // orphan job：无对应 model_training_runs.source_reference（fresh 库 model_training_runs 为空）
      d.prepare("INSERT INTO experiment_training_jobs (staging_item_id,process_code,status,dataset_snapshot_json,dataset_sha256,created_by_name) VALUES (1,'sq4_pc','validated','{}','deadbeef','SQ4')").run();
      d.pragma('user_version = 42'); dbMod.closeDatabase();
      let err=null; try{ dbMod.initDatabase(p); }catch(e){ err=e; }
      try{ dbMod.closeDatabase(); }catch(_e){ /* 失败 init 可能未持有单例 */ }
      assertNotNull(err,'应抛 MigrationError'); assertEq(err.name,'MigrationError');
      const c=new BetterSqlite(p);
      assertEq(c.pragma('user_version',{simple:true}), 42, '失败应停在 v42（整包回滚）');
      assert(hasTable(c,'experiment_training_jobs'),'experiment_training_jobs 应未删（回滚）');
      c.close();
      // 迁移前备份（M2 pre-upgrade 快照）应已生成且可恢复为 v42 前态
      const snapDir = path.join(odir,'db-snapshots');
      // 快照名含「目标版本=当前 LATEST」，故只钉起点 v42，目标版本随迁移阶梯推进不写死
      const snaps = fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter(f=>f.startsWith('pre-upgrade-v42-to-v')&&f.endsWith('.db')) : [];
      assertGt(snaps.length, 0, '应生成升级前快照');
      const bk = new BetterSqlite(path.join(snapDir, snaps[snaps.length-1]));
      assertEq(bk.pragma('user_version',{simple:true}), 42, '备份应为迁移前 v42 态');
      assert(hasTable(bk,'experiment_training_jobs'),'备份应含退役前的 experiment_training_jobs');
      assertEq(bk.prepare("SELECT COUNT(*) AS n FROM experiment_training_jobs").get().n, 1, '备份应保留 orphan 记录（可恢复）');
      bk.close();
    });

    // 复原主库单例
    try{ db = dbMod.initDatabase(path.join(testDir,'gongzhice.db')); }catch(e){ console.log(`${C.yellow}⚠ SQ4 复原主库失败: ${e.message}${C.reset}`); }
  }
  return { db };
}

module.exports = { run: runMigrationReliability, reverseEvidenceFixturePacks };
