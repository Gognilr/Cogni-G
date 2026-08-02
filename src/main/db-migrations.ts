import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { makeLogger } from './logger';
import {
  WINDOW_FEATURE_SCHEMA_VERSION,
  WINDOW_FEATURE_SCHEMA_V1_JSON,
  WINDOW_FEATURE_SCHEMA_V1_HASH,
} from '../shared/ml/window-feature-schema';

const log = makeLogger('Migration');

// ── W1-1 迁移机制（2026-07-02 重构）──────────────────────────────────────────
// PRAGMA user_version 单调版本化：
//   v0 → v1：legacy 基线（runLegacyBaseline 内的 migrations 数组，幂等，整包一个事务，
//            每库只跑一次，不再每次启动重复执行+吞错）
//   v1 → vN：VERSIONED_MIGRATIONS 注册表，每包独立事务，错误不吞、失败回滚并抛出
// ⚠ 追加新迁移的唯一入口 = VERSIONED_MIGRATIONS（legacy 数组已冻结，勿再追加——
//   已 stamp 到 v1 的库不会重跑该数组，追加进去的语句在升级库上会被静默跳过）。
const LEGACY_BASELINE_VERSION = 1;

interface VersionedMigration {
  version: number;   // 必须从 LEGACY_BASELINE_VERSION+1 起连续递增
  label: string;     // 一句话描述，进启动日志
  statements: string[];
  // 可选：需条件逻辑的迁移（如加唯一约束前先探测/去重、按存量数据分支），在同一事务内、
  // statements 之后执行；抛错则整包回滚。纯 DDL 迁移不用填。
  run?: (db: Database.Database) => void;
}

const VERSIONED_MIGRATIONS: VersionedMigration[] = [
  {
    version: 2,
    label: 'V4.0 A1 经济核算快照表',
    statements: [
      `CREATE TABLE IF NOT EXISTS econ_calc_snapshots (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id         INTEGER NOT NULL,
        book_id         INTEGER,
        raw_cost        REAL NOT NULL,
        energy_cost     REAL NOT NULL,
        product_revenue REAL NOT NULL,
        gross_margin    REAL NOT NULL,
        breakdown_json  TEXT NOT NULL,
        sha256          TEXT NOT NULL,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_econ_snap_task ON econ_calc_snapshots(task_id, created_at)`,
    ],
  },
  {
    version: 3,
    label: 'W3-7 field_code 全局唯一 DB 约束（cp_graph_node_metrics backstop）',
    statements: [],
    run: (db) => {
      // 铁律#8：field_code 在 cp_graph_node_metrics 中全系统全局唯一（一字段仅绑一节点，
      // 跨工艺同名由 pc__ 命名空间前缀解决）。原表仅 UNIQUE(node_id, field_code)（每节点级）+
      // 非唯一 idx_node_metrics_field，全局唯一此前只靠应用层 graph:bindMetric 阻断式校验。
      // 本迁移把它固化为 DB 层唯一索引 backstop（替换同名非唯一索引，兼顾唯一约束 + field_code 查找）。
      //
      // 存量库若存在历史跨节点重复，必须阻断且整包回滚；不能在唯一约束未成立时推进 user_version。
      const dups = db.prepare(
        `SELECT field_code, COUNT(DISTINCT node_id) AS nodes
         FROM cp_graph_node_metrics
         GROUP BY field_code HAVING COUNT(DISTINCT node_id) > 1`
      ).all() as Array<{ field_code: string; nodes: number }>;
      if (dups.length > 0) {
        throw new MigrationError(
          `[DB Migration v3] field_code 全局唯一性不成立，检测到 ${dups.length} 个跨节点重复：`
          + dups.map(d => `${d.field_code}(${d.nodes} 节点)`).join('、')
          + '。请先解绑重复绑定后重试迁移。'
        );
      }
      db.exec('DROP INDEX IF EXISTS idx_node_metrics_field');
      db.exec('CREATE UNIQUE INDEX idx_node_metrics_field ON cp_graph_node_metrics(field_code)');
      _setMigrationSetting(db, PENDING_UNIQUE_INDEX_SETTING, null); // 索引已建，清除待办标记
    },
  },
  {
    version: 4,
    label: 'V4.0 A5 原料替代候选表',
    statements: [
      `CREATE TABLE IF NOT EXISTS econ_material_alternatives (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        item_code    TEXT NOT NULL,
        alt_name     TEXT NOT NULL,
        unit_price   REAL NOT NULL,
        quality_json TEXT,
        note         TEXT,
        updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_econ_material_alt_item ON econ_material_alternatives(item_code, updated_at)`,
    ],
  },
  {
    version: 5,
    label: 'V4.0 A8 碳排因子表',
    statements: [
      `CREATE TABLE IF NOT EXISTS econ_carbon_factors (
        energy_type            TEXT PRIMARY KEY,
        factor_kgco2_per_unit  REAL NOT NULL,
        unit                   TEXT NOT NULL,
        source                 TEXT,
        updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_econ_carbon_factors_updated ON econ_carbon_factors(updated_at)`,
    ],
  },
  {
    version: 6,
    label: 'V4.0 D1 沙盘培训会话表',
    statements: [
      `CREATE TABLE IF NOT EXISTS training_sessions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        trainee       TEXT,
        case_ref      TEXT,
        scenario_json TEXT,
        actions_json  TEXT,
        score_json    TEXT,
        report_json   TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_training_sessions_created ON training_sessions(created_at)`,
    ],
  },
  {
    version: 7,
    label: 'V4.0 B3 放大推演落工况点（风险敏感度复算依据）',
    statements: [
      // scaleup_runs 在 legacy 基线（已冻结）建表时无此列。B3 风险量化的参数敏感度段
      // 需复算推演时的目标工况点（±5% 扰动），故把 operating_point 随 run 落库，
      // 令 assessRisk(runId) 自足可复现，不依赖前端重新传参。
      `ALTER TABLE scaleup_runs ADD COLUMN operating_point_json TEXT`,
    ],
  },
  {
    version: 8,
    label: 'V4.0 D2 经济条目/字段绑定/碳因子 pack_id 溯源列（行业包经济段）',
    statements: [
      // 行业包 economics 段导入的经济条目/字段绑定/碳因子需打 pack_id 溯源标记（NULL=本厂自建），
      // 与其他知识表口径一致。红线：econ_prices/econ_price_books（价格账套=C 级机密）不加入包、不加此列。
      `ALTER TABLE econ_items ADD COLUMN pack_id TEXT`,
      `ALTER TABLE econ_field_links ADD COLUMN pack_id TEXT`,
      `ALTER TABLE econ_carbon_factors ADD COLUMN pack_id TEXT`,
    ],
  },
  {
    version: 9,
    label: 'V5.0 速赢项：historian 映射模板、批次谱系、SOP 文档',
    statements: [
      `CREATE TABLE IF NOT EXISTS historian_mapping_templates (
        template_id    INTEGER PRIMARY KEY AUTOINCREMENT,
        template_name  TEXT NOT NULL,
        header_sig     TEXT NOT NULL,
        mapping_json   TEXT NOT NULL DEFAULT '[]',
        source_hint    TEXT,
        process_code   TEXT,
        enabled        INTEGER NOT NULL DEFAULT 1,
        created_at     TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at   TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_hist_map_sig ON historian_mapping_templates(header_sig, enabled)`,
      `CREATE TABLE IF NOT EXISTS batch_genealogy (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_kind  TEXT NOT NULL,
        parent_code  TEXT NOT NULL,
        child_kind   TEXT NOT NULL,
        child_code   TEXT NOT NULL,
        task_id      INTEGER,
        source       TEXT NOT NULL DEFAULT 'auto',
        note         TEXT,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(parent_kind, parent_code, child_kind, child_code)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_genealogy_parent ON batch_genealogy(parent_kind, parent_code)`,
      `CREATE INDEX IF NOT EXISTS idx_genealogy_child ON batch_genealogy(child_kind, child_code)`,
      `CREATE TABLE IF NOT EXISTS sop_documents (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        title          TEXT NOT NULL,
        process_code   TEXT NOT NULL,
        golden_task_id INTEGER,
        content_json   TEXT NOT NULL,
        version        INTEGER NOT NULL DEFAULT 1,
        status         TEXT NOT NULL DEFAULT 'draft',
        created_at     TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at     TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sop_documents_process ON sop_documents(process_code, status)`,
      `CREATE INDEX IF NOT EXISTS idx_sop_documents_golden ON sop_documents(golden_task_id)`,
    ],
  },
  {
    version: 10,
    label: 'V5.0 V5-4 DOE 实验战役与轮次表',
    statements: [
      `CREATE TABLE IF NOT EXISTS doe_campaigns (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        name          TEXT NOT NULL,
        process_code  TEXT NOT NULL,
        objective     TEXT NOT NULL,
        sense         TEXT NOT NULL DEFAULT 'maximize',
        status        TEXT NOT NULL DEFAULT 'active',
        note          TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_doe_campaigns_process ON doe_campaigns(process_code, status)`,
      `CREATE TABLE IF NOT EXISTS doe_runs (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id    INTEGER NOT NULL,
        round_no       INTEGER NOT NULL,
        suggested_json TEXT NOT NULL,
        acquisition    TEXT,
        status         TEXT NOT NULL DEFAULT 'suggested',
        result_json    TEXT,
        result_note    TEXT,
        created_at     TEXT NOT NULL DEFAULT (datetime('now')),
        done_at        TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_doe_runs_campaign ON doe_runs(campaign_id, round_no)`,
    ],
  },
  {
    version: 11,
    label: 'V5.0 V5-7 异常诊断会话日志表',
    statements: [
      // 轻量会话日志（免 token 写，口径=decision_snapshots）：记录用户勾选的症状 +
      // 反向 BFS 排序后的根因结果，供事后追溯诊断历史。纯审计增益，非高危写。
      `CREATE TABLE IF NOT EXISTS diagnosis_sessions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        symptoms_json TEXT NOT NULL,
        results_json  TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_diagnosis_sessions_created ON diagnosis_sessions(created_at)`,
    ],
  },
  {
    version: 12,
    label: 'V5.0 V5-1 HAZOP 研究与分析行表',
    statements: [
      // HAZOP 辅助分析底稿：研究主表 + 节点×参数×引导词行表。定位=辅助生成底稿，
      // 专家补偏差后果与建议，分析结论以专家评审会为准。ai_prefilled=1 系统预填行，
      // 专家改后置 0 留痕"人已复核"。
      `CREATE TABLE IF NOT EXISTS hazop_studies (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        title        TEXT NOT NULL,
        process_code TEXT NOT NULL,
        area_code    TEXT,
        status       TEXT NOT NULL DEFAULT 'draft',
        created_at   TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS hazop_rows (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        study_id       INTEGER NOT NULL,
        node_code      TEXT NOT NULL,
        parameter      TEXT NOT NULL,
        guideword      TEXT NOT NULL,
        deviation      TEXT,
        causes         TEXT,
        consequences   TEXT,
        safeguards     TEXT,
        recommendation TEXT,
        risk_rank      TEXT,
        ai_prefilled   INTEGER NOT NULL DEFAULT 1,
        updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_hazop_rows_study ON hazop_rows(study_id, node_code)`,
    ],
  },
  {
    version: 13,
    label: 'V5.0 V5-2 MOC 变更管理：图谱快照 + 变更单表',
    statements: [
      // 图谱全量快照（graphRepository.listAll 范式序列化：节点+边+测点绑定），
      // MOC 发起自动拍改前快照、影响分析拍改后快照，sha256 防篡改，作变更证据链锚点。
      `CREATE TABLE IF NOT EXISTS graph_snapshots (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        process_code  TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        sha256        TEXT NOT NULL,
        reason        TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_graph_snapshots_process ON graph_snapshots(process_code, created_at)`,
      // 变更单：状态机 draft→assessed→approved/rejected→implemented（单向）。
      // before/after_snapshot_id → graph_snapshots.id；diff/规则重检/经济影响以 JSON 落库。
      `CREATE TABLE IF NOT EXISTS moc_requests (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        title              TEXT NOT NULL,
        process_code       TEXT NOT NULL,
        requester          TEXT NOT NULL,
        reason             TEXT,
        before_snapshot_id INTEGER,
        after_snapshot_id  INTEGER,
        diff_json          TEXT,
        rule_check_json    TEXT,
        econ_impact_json   TEXT,
        status             TEXT NOT NULL DEFAULT 'draft',
        approver           TEXT,
        approved_at        TEXT,
        approve_note       TEXT,
        created_at         TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_moc_requests_process ON moc_requests(process_code, status)`,
    ],
  },
  {
    version: 14,
    label: 'V5.0 V5-9 离线协作包交换台账表',
    statements: [
      // .cgxpack 导出/导入台账：sha256=完整性散列，hmac_verified=口令 HMAC 真实性
      // 校验结果（1/0/NULL=未提供口令），result_json=各段 新增/跳过/覆盖 计数。
      `CREATE TABLE IF NOT EXISTS collab_exchange_log (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        direction   TEXT NOT NULL,
        pack_uuid   TEXT NOT NULL,
        machine_label TEXT,
        kinds_json  TEXT,
        sha256      TEXT NOT NULL,
        hmac_verified INTEGER,
        result_json TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_collab_exchange_created ON collab_exchange_log(created_at)`,
    ],
  },
  {
    version: 15,
    label: 'V4/V5 整改 O1：四张业务主表补业务单据号 code（PREFIX-YYYYMMDD-NNN）',
    statements: [
      // 审查报告 2.3：moc_requests/hazop_studies/sop_documents/doe_campaigns 仅有自增 id，
      // 缺可引用的业务单据号（审批/追溯/外部审计索引键）。本迁移补 code 列 + 唯一索引，
      // 存量行按 created_at 回填 PREFIX-YYYYMMDD-序号（见 run）；新建行由服务层生成器（G8）
      // 按同一 canonical 格式落号——迁移在此定义唯一格式契约，服务层须复用不得另起一套。
      // 唯一索引可与"存量先 NULL 后回填"并存：SQLite 视多个 NULL 为互异。
      `ALTER TABLE moc_requests  ADD COLUMN code TEXT`,
      `ALTER TABLE hazop_studies ADD COLUMN code TEXT`,
      `ALTER TABLE sop_documents ADD COLUMN code TEXT`,
      `ALTER TABLE doe_campaigns ADD COLUMN code TEXT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_moc_requests_code  ON moc_requests(code)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_hazop_studies_code ON hazop_studies(code)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sop_documents_code ON sop_documents(code)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_doe_campaigns_code ON doe_campaigns(code)`,
    ],
    run: (db) => {
      // 存量回填：PREFIX-YYYYMMDD-NNN（NNN=当日第 N 张，跨天从 001 重置）。
      // 与服务层生成器（G8）共用同一格式——两处一旦分叉即出现两套编号真相源。
      const backfill = (table: string, prefix: string): void => {
        const rows = db.prepare(
          `SELECT id, created_at FROM ${table} WHERE code IS NULL ORDER BY datetime(created_at) ASC, id ASC`
        ).all() as Array<{ id: number; created_at: string | null }>;
        const perDay: Record<string, number> = {};
        const upd = db.prepare(`UPDATE ${table} SET code = ? WHERE id = ?`);
        for (const r of rows) {
          const day = String(r.created_at || '').slice(0, 10).replace(/-/g, '') || '00000000';
          perDay[day] = (perDay[day] || 0) + 1;
          upd.run(`${prefix}-${day}-${String(perDay[day]).padStart(3, '0')}`, r.id);
        }
      };
      backfill('moc_requests', 'MOC');
      backfill('hazop_studies', 'HAZOP');
      backfill('sop_documents', 'SOP');
      backfill('doe_campaigns', 'DOE');
    },
  },
  {
    version: 16,
    label: 'V4/V5 整改 O1：graph_snapshots 补 prev_sha256 哈希链（MOC 快照防篡改，报告第十节#4）',
    statements: [
      // 与 decision_snapshots 同理：每张快照锚定"同工艺上一张快照的 sha256"，形成单向哈希链，
      // 快照序列被删/改可被检出。genesis（每工艺首张）prev_sha256=NULL。
      // 落库写入在 moc-service.takeSnapshot（本迁移仅补列 + 回填存量链）。
      `ALTER TABLE graph_snapshots ADD COLUMN prev_sha256 TEXT`,
    ],
    run: (db) => {
      // 存量回填：按 process_code 分组、id 升序，prev_sha256 = 前一张 sha256（首张=NULL）。
      const rows = db.prepare(
        `SELECT id, process_code, sha256 FROM graph_snapshots ORDER BY process_code ASC, id ASC`
      ).all() as Array<{ id: number; process_code: string; sha256: string }>;
      const upd = db.prepare(`UPDATE graph_snapshots SET prev_sha256 = ? WHERE id = ?`);
      let curProc: string | null = null;
      let prev: string | null = null;
      for (const r of rows) {
        if (r.process_code !== curProc) { curProc = r.process_code; prev = null; }
        upd.run(prev, r.id);
        prev = r.sha256;
      }
    },
  },
  {
    version: 17,
    label: 'V5.3 T1/T2 推演溯源与实测回录列',
    statements: [
      // T1 推演溯源：scaleup_runs 事后须能还原"以哪个基准任务/哪版模型/哪套 CI 与外推参数推演"。
      // 旧库三处以 ORDER BY id DESC LIMIT 1 隐式取最近任务作特征载体，不落基准，事后不可还原。
      `ALTER TABLE scaleup_runs ADD COLUMN basis_task_id INTEGER`,
      `ALTER TABLE scaleup_runs ADD COLUMN model_version TEXT`,
      `ALTER TABLE scaleup_runs ADD COLUMN ci_k_used REAL`,
      `ALTER TABLE scaleup_runs ADD COLUMN extrapolation_limit_used REAL`,
      // T2 实测回录（本包按合包纪律随 T1 落列，T2 只用不再开新版；本任务不写入这两列）。
      `ALTER TABLE scaleup_runs ADD COLUMN actual_json TEXT`,
      `ALTER TABLE scaleup_runs ADD COLUMN verified_at TEXT`,
    ],
  },
  {
    version: 18,
    label: 'V5.3 X2 经济全表聚合覆盖索引',
    statements: [],
    run: (db) => {
      // P2 慢查询的全表 rollup：GROUP BY field_code + AVG(actual_value)。既有 field_code
      // 单列索引仍需回表取得 actual_value；复合索引令该只读聚合走覆盖扫描，SQL/经济口径不变。
      // M4 的最小 v1 夹具不含任务测点表，故仅在真实表已存在时建索引；正常库缺索引仍会抛错回滚。
      const hasMetricValues = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_process_metric_values'"
      ).get();
      if (hasMetricValues) db.exec('CREATE INDEX IF NOT EXISTS idx_task_metric_values_field_value ON task_process_metric_values(field_code, actual_value)');
    },
  },
  {
    version: 19,
    label: 'V5.3 E1 规则引擎 2.0 表达式约束规则表（跨字段关系 AST）',
    statements: [
      // 规则引擎 2.0：跨字段关系约束（A>B、A-B≥Δ、条件联锁）。既有 constraint_rules 是
      // 单字段/单量程 + rule_code/trigger_expression/bounds 形态，与 AST 表达式语义不同形，
      // 故新建独立表（最小侵入，既有单字段区间规则行为零变化）。
      //   expr_json  = 受限布尔 AST（JSON.parse + 递归结构/类型校验，无任何动态执行）
      //   process_code NULL = 全局规则（对所有任务生效）；非空 = 仅该工艺任务生效
      //   severity   hard = 违规翻 passed=false；soft = 仅告警不翻
      `CREATE TABLE IF NOT EXISTS expression_rules (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        process_code TEXT,
        expr_json    TEXT NOT NULL,
        severity     TEXT NOT NULL DEFAULT 'hard',
        enabled      INTEGER NOT NULL DEFAULT 1,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at   TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_expression_rules_scope ON expression_rules(process_code, enabled)`,
    ],
  },
  {
    version: 20,
    label: 'V5.3 W1 HAZOP 引导词覆盖范围快照',
    statements: [
      // 每份研究应可复现地说明实际评估过的「参数类 × 引导词」组合；不能在导出时读取当前全局配置，
      // 否则配置变更会篡改历史报告的覆盖范围。
      `ALTER TABLE hazop_studies ADD COLUMN guideword_coverage_json TEXT`,
    ],
  },
  {
    version: 21,
    label: 'V5.3 X1 诊断症状关联字段',
    statements: [],
    run: (db) => {
      // M4 的极简 v1/v2 演练夹具不含该历史表，跳过即可；真实库若有表但 ALTER 失败仍整包回滚硬停。
      const hasCausalEdges = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='causal_edges'"
      ).get();
      if (hasCausalEdges) {
        // 旧边仅有自由文本标签；保持可空以兼容历史数据，由只读对齐建议辅助人工补齐。
        db.exec('ALTER TABLE causal_edges ADD COLUMN field_code TEXT');
      }
    },
  },
  {
    version: 22,
    label: 'V5.4 M2 机理关联式库及推演和反哺扩展列',
    statements: [
      `CREATE TABLE IF NOT EXISTS mechanism_correlations (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        name          TEXT NOT NULL,
        description   TEXT,
        process_code  TEXT,
        expr_json     TEXT NOT NULL,
        binding_json  TEXT,
        placeholder_labels_json TEXT,
        criterion_type TEXT NOT NULL DEFAULT 'ratio',
        deviation_pct REAL,
        range_lo REAL, range_hi REAL,
        severity      TEXT NOT NULL DEFAULT 'soft',
        builtin       INTEGER NOT NULL DEFAULT 0,
        pack_id       TEXT,
        enabled       INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_mech_corr_scope ON mechanism_correlations(process_code, enabled)`,
    ],
    // 全新库的 db-schema.ts 可能已带 F1 列；迁移仍须兼容 v21 存量库，故在同一原子包内按实况补列。
    run: (db) => {
      const addIfMissing = (table: string, column: string, ddl: string): void => {
        const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
        if (!tableExists) return; // M4 极简历史夹具不含该业务表；真实 v21 库均有，缺表不应阻断演练升级。
        const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
        if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      };
      addIfMissing('scaleup_runs', 'family_tag', 'family_tag TEXT');
      addIfMissing('scaleup_runs', 'mechanism_json', 'mechanism_json TEXT');
      addIfMissing('distillation_corpus', 'quality_score', 'quality_score REAL');
      addIfMissing('distillation_corpus', 'quality_scored_at', 'quality_scored_at TEXT');
    },
  },
  {
    version: 23,
    label: 'V5.5 W1/W3/E1/R1 工作流、HAZOP、实验记录与运行清单底座',
    statements: [
      // 任何研究级状态变化都必须在同一事务内写入此表；不能以 UI 状态替代可审计的事实记录。
      `CREATE TABLE IF NOT EXISTS workflow_action_logs (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type        TEXT NOT NULL,
        entity_id          INTEGER NOT NULL,
        action             TEXT NOT NULL,
        from_status        TEXT,
        to_status          TEXT NOT NULL,
        actor_user_id      INTEGER,
        actor_name         TEXT NOT NULL,
        actor_role         TEXT,
        note               TEXT,
        content_sha256     TEXT,
        created_at         TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_workflow_action_logs_entity
         ON workflow_action_logs(entity_type, entity_id, created_at, id)`,
      `CREATE INDEX IF NOT EXISTS idx_workflow_action_logs_actor
         ON workflow_action_logs(actor_user_id, created_at, id)`,
      // E1：轻量 ELN/LIMS 连接层。附件仅保存元数据、路径和 hash，禁止把二进制大文件塞进 SQLite。
      `CREATE TABLE IF NOT EXISTS experiment_records (
        id                     INTEGER PRIMARY KEY AUTOINCREMENT,
        code                   TEXT NOT NULL UNIQUE,
        title                  TEXT NOT NULL,
        process_code           TEXT NOT NULL,
        status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_progress', 'completed', 'void')),
        owner_user_id          INTEGER,
        owner_name             TEXT,
        linked_task_id         INTEGER,
        linked_doe_campaign_id INTEGER,
        linked_doe_run_id      INTEGER,
        linked_scaleup_run_id  INTEGER,
        linked_batch_code      TEXT,
        protocol_name          TEXT,
        protocol_version       TEXT,
        started_at             TEXT,
        completed_at           TEXT,
        void_reason            TEXT,
        created_at             TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at             TEXT,
        FOREIGN KEY (linked_task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY (linked_doe_campaign_id) REFERENCES doe_campaigns(id),
        FOREIGN KEY (linked_doe_run_id) REFERENCES doe_runs(id),
        FOREIGN KEY (linked_scaleup_run_id) REFERENCES scaleup_runs(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_records_scope ON experiment_records(process_code, status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_records_owner ON experiment_records(owner_user_id, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS experiment_assignments (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        experiment_id     INTEGER NOT NULL,
        user_id           INTEGER NOT NULL,
        user_name         TEXT NOT NULL,
        assigned_by_user_id INTEGER,
        assigned_by_name  TEXT,
        created_at        TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(experiment_id, user_id),
        FOREIGN KEY (experiment_id) REFERENCES experiment_records(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_assignments_user ON experiment_assignments(user_id, experiment_id)`,
      `CREATE TABLE IF NOT EXISTS experiment_samples (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        experiment_id     INTEGER NOT NULL,
        sample_code       TEXT NOT NULL UNIQUE,
        parent_sample_id  INTEGER,
        batch_code        TEXT,
        sample_type       TEXT,
        collected_at      TEXT,
        collected_by      TEXT,
        storage_condition TEXT,
        status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'void')),
        created_at        TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
        FOREIGN KEY (parent_sample_id) REFERENCES experiment_samples(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_samples_experiment ON experiment_samples(experiment_id, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS experiment_measurements (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        experiment_id         INTEGER NOT NULL,
        sample_id             INTEGER,
        field_code            TEXT NOT NULL,
        value_number          REAL,
        value_text            TEXT,
        unit                  TEXT,
        method_code           TEXT,
        method_version        TEXT,
        instrument_code       TEXT,
        reagent_lot           TEXT,
        measured_at           TEXT,
        measured_by_user_id   INTEGER,
        measured_by_name      TEXT,
        source_task_id        INTEGER,
        source_measurement_type TEXT,
        source_measurement_id INTEGER,
        status                TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'void')),
        created_at            TEXT NOT NULL DEFAULT (datetime('now')),
        CHECK (value_number IS NOT NULL OR value_text IS NOT NULL),
        FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
        FOREIGN KEY (sample_id) REFERENCES experiment_samples(id),
        FOREIGN KEY (source_task_id) REFERENCES analysis_tasks(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_measurements_record ON experiment_measurements(experiment_id, status, measured_at)`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_measurements_sample ON experiment_measurements(sample_id, field_code)`,
      `CREATE TABLE IF NOT EXISTS experiment_attachments (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        experiment_id   INTEGER NOT NULL,
        sample_id       INTEGER,
        file_name       TEXT NOT NULL,
        local_path      TEXT NOT NULL,
        file_sha256     TEXT NOT NULL,
        mime_type       TEXT,
        file_size       INTEGER,
        attachment_type TEXT,
        created_by      TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
        FOREIGN KEY (sample_id) REFERENCES experiment_samples(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_attachments_record ON experiment_attachments(experiment_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS experiment_feedback_candidates (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        experiment_id      INTEGER NOT NULL,
        candidate_type     TEXT NOT NULL CHECK (candidate_type IN ('golden_batch_candidate', 'model_calibration_candidate')),
        status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
        reason             TEXT NOT NULL,
        created_by_user_id INTEGER,
        created_by_name    TEXT NOT NULL,
        created_at         TEXT NOT NULL DEFAULT (datetime('now')),
        decided_by_user_id INTEGER,
        decided_by_name    TEXT,
        decided_at         TEXT,
        decision_note      TEXT,
        golden_batch_id    INTEGER,
        training_eligible  INTEGER NOT NULL DEFAULT 0,
        UNIQUE(experiment_id, candidate_type),
        FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
        FOREIGN KEY (golden_batch_id) REFERENCES golden_batches(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_feedback_candidates_scope ON experiment_feedback_candidates(experiment_id, status, candidate_type)`,
      // R1：多态实体不可用普通 FK 表达，因此用 entity_type/entity_id + 唯一约束防止同一运行重复签封。
      `CREATE TABLE IF NOT EXISTS decision_run_manifests (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type           TEXT NOT NULL,
        entity_id             INTEGER NOT NULL,
        task_id               INTEGER,
        input_snapshot_sha256 TEXT NOT NULL,
        model_version         TEXT,
        model_pool_sha256     TEXT,
        graph_snapshot_id     INTEGER,
        graph_sha256          TEXT,
        rule_set_sha256       TEXT,
        unit_set_sha256       TEXT,
        settings_json         TEXT NOT NULL,
        algorithm_version     TEXT,
        manifest_sha256       TEXT NOT NULL,
        source_manifest_id    INTEGER,
        created_at            TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(entity_type, entity_id),
        FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY (graph_snapshot_id) REFERENCES graph_snapshots(id),
        FOREIGN KEY (source_manifest_id) REFERENCES decision_run_manifests(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_decision_run_manifests_task ON decision_run_manifests(task_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS whatif_runs (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id        INTEGER NOT NULL,
        overrides_json TEXT NOT NULL,
        result_json    TEXT NOT NULL,
        book_id        INTEGER,
        created_at     TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_whatif_runs_task ON whatif_runs(task_id, created_at)`,
    ],
    run: (db) => {
      const addIfMissing = (table: string, column: string, ddl: string): void => {
        const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
        if (!tableExists) return;
        const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
        if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      };
      addIfMissing('hazop_studies', 'version_no', 'version_no INTEGER NOT NULL DEFAULT 1');
      addIfMissing('hazop_studies', 'parent_study_id', 'parent_study_id INTEGER');
      addIfMissing('hazop_studies', 'approved_by_user_id', 'approved_by_user_id INTEGER');
      addIfMissing('hazop_studies', 'approved_by_name', 'approved_by_name TEXT');
      addIfMissing('hazop_studies', 'approved_at', 'approved_at TEXT');
      addIfMissing('hazop_studies', 'content_sha256', 'content_sha256 TEXT');
      addIfMissing('hazop_rows', 'reviewed_by_user_id', 'reviewed_by_user_id INTEGER');
      addIfMissing('hazop_rows', 'reviewed_by_name', 'reviewed_by_name TEXT');
      addIfMissing('hazop_rows', 'reviewed_at', 'reviewed_at TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_hazop_studies_status ON hazop_studies(status, created_at, id)');
      // W4：签发后的 SOP 为不可变版本；修订必须派生新 draft，不覆盖历史正文或签发证据。
      addIfMissing('sop_documents', 'parent_sop_id', 'parent_sop_id INTEGER');
      addIfMissing('sop_documents', 'issued_by_user_id', 'issued_by_user_id INTEGER');
      addIfMissing('sop_documents', 'issued_by_name', 'issued_by_name TEXT');
      addIfMissing('sop_documents', 'issued_at', 'issued_at TEXT');
      addIfMissing('sop_documents', 'content_sha256', 'content_sha256 TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sop_documents_parent ON sop_documents(parent_sop_id, created_at)');
      // W5：以稳定用户主键落实 MOC 发起/审批职责分离；显示名仍保留为历史快照。
      addIfMissing('moc_requests', 'requester_user_id', 'requester_user_id INTEGER');
      addIfMissing('moc_requests', 'approver_user_id', 'approver_user_id INTEGER');
      addIfMissing('moc_requests', 'self_approval_exception', 'self_approval_exception INTEGER NOT NULL DEFAULT 0');
      // W5：放大项目生命周期责任快照，status=active/completed/archived。
      addIfMissing('scaleup_projects', 'completed_at', 'completed_at TEXT');
      addIfMissing('scaleup_projects', 'completed_by_user_id', 'completed_by_user_id INTEGER');
      addIfMissing('scaleup_projects', 'completed_by_name', 'completed_by_name TEXT');
      addIfMissing('scaleup_projects', 'archived_at', 'archived_at TEXT');
      addIfMissing('scaleup_projects', 'archived_by_user_id', 'archived_by_user_id INTEGER');
      addIfMissing('scaleup_projects', 'archived_by_name', 'archived_by_name TEXT');
      // R4：测量必须显式人工复核后才能生成黄金批次/模型校准候选。
      addIfMissing('experiment_measurements', 'reviewed_by_user_id', 'reviewed_by_user_id INTEGER');
      addIfMissing('experiment_measurements', 'reviewed_by_name', 'reviewed_by_name TEXT');
      addIfMissing('experiment_measurements', 'reviewed_at', 'reviewed_at TEXT');
      addIfMissing('experiment_measurements', 'review_note', 'review_note TEXT');
    },
  },
  {
    version: 24,
    label: 'V1.1.5.6 F1 单机专家复核语义',
    statements: [],
    run: (db) => {
      const addIfMissing = (table: string, column: string, ddl: string): void => {
        const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
        if (!tableExists) return;
        const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
        if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      };
      addIfMissing('experiment_measurements', 'review_mode', "review_mode TEXT CHECK (review_mode IN ('self_check', 'independent_review'))");
      addIfMissing('moc_requests', 'review_mode', "review_mode TEXT CHECK (review_mode IN ('self_check', 'independent_review'))");
      addIfMissing('sop_documents', 'review_mode', "review_mode TEXT CHECK (review_mode IN ('self_check', 'independent_review'))");
      addIfMissing('sop_documents', 'created_by_user_id', 'created_by_user_id INTEGER');
      addIfMissing('sop_documents', 'created_by_name', 'created_by_name TEXT');
    },
  },
  {
    version: 25,
    label: 'V1.1.5.6 F4 审计归档跨库锚点',
    statements: [
      `CREATE TABLE IF NOT EXISTS audit_archive_anchors (
        id INTEGER PRIMARY KEY AUTOINCREMENT, archive_first_id INTEGER NOT NULL, archive_last_id INTEGER NOT NULL,
        archive_last_hash TEXT NOT NULL, main_first_id INTEGER, main_first_prev_hash TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
    ],
  },
  {
    version: 26,
    label: 'V1.1.5.6 R1 运行清单内容快照',
    statements: [
      `CREATE TABLE IF NOT EXISTS decision_run_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        manifest_id INTEGER NOT NULL UNIQUE,
        schema_version INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        encryption_mode TEXT NOT NULL DEFAULT 'none',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (manifest_id) REFERENCES decision_run_manifests(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_decision_run_snapshots_manifest ON decision_run_snapshots(manifest_id)`,
    ],
  },
  {
    version: 27,
    label: 'V1.1.5.6 P3 放大运行固化快照',
    statements: [],
    run: (db) => {
      const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_runs'").get();
      if (!table) return;
      const column = db.prepare("SELECT 1 FROM pragma_table_info('scaleup_runs') WHERE name='run_snapshot_json'").get();
      if (!column) db.exec('ALTER TABLE scaleup_runs ADD COLUMN run_snapshot_json TEXT');
    },
  },
  {
    version: 28,
    label: 'V1.1.5.6 P5 DOE 战役因子与随机设计',
    statements: [
      `CREATE TABLE IF NOT EXISTS doe_campaign_factors (
        id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL, field_code TEXT NOT NULL,
        factor_type TEXT NOT NULL CHECK (factor_type IN ('continuous','integer','categorical')),
        low REAL, high REAL, levels_json TEXT, unit TEXT, fixed INTEGER NOT NULL DEFAULT 0,
        constraint_json TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
        UNIQUE(campaign_id, field_code), FOREIGN KEY (campaign_id) REFERENCES doe_campaigns(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_doe_campaign_factors_campaign ON doe_campaign_factors(campaign_id, sort_order, id)`,
      `CREATE TABLE IF NOT EXISTS doe_campaign_constraints (
        id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL, expression_json TEXT NOT NULL,
        description TEXT, enabled INTEGER NOT NULL DEFAULT 1, FOREIGN KEY (campaign_id) REFERENCES doe_campaigns(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_doe_campaign_constraints_campaign ON doe_campaign_constraints(campaign_id, enabled)`,
    ],
    run: (db) => {
      const col = (name: string, ddl: string) => {
        const exists = db.prepare("SELECT 1 FROM pragma_table_info('doe_runs') WHERE name=?").get(name);
        if (!exists) db.exec(`ALTER TABLE doe_runs ADD COLUMN ${ddl}`);
      };
      col('random_order', 'random_order INTEGER');
      col('design_type', "design_type TEXT NOT NULL DEFAULT 'adaptive'");
    },
  },
  {
    version: 29,
    label: 'V1.1.5.6 P8 受控实验与样品流转',
    statements: [
      `CREATE TABLE IF NOT EXISTS experiment_sample_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER NOT NULL, sample_id INTEGER,
        event_type TEXT NOT NULL CHECK (event_type IN ('received','moved','split','merged','consumed','void')),
        quantity REAL, unit TEXT, location TEXT, related_sample_ids_json TEXT, reason TEXT,
        actor_user_id INTEGER, actor_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (experiment_id) REFERENCES experiment_records(id), FOREIGN KEY (sample_id) REFERENCES experiment_samples(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_sample_events_scope ON experiment_sample_events(experiment_id, sample_id, created_at, id)`,
    ],
    run: (db) => {
      const add = (name: string, ddl: string) => {
        const exists = db.prepare("SELECT 1 FROM pragma_table_info('experiment_records') WHERE name=?").get(name);
        if (!exists) db.exec(`ALTER TABLE experiment_records ADD COLUMN ${ddl}`);
      };
      add('protocol_snapshot_json', 'protocol_snapshot_json TEXT');
      add('acceptance_criteria_json', 'acceptance_criteria_json TEXT');
      add('acceptance_result_json', 'acceptance_result_json TEXT');
      add('deviation_json', 'deviation_json TEXT');
      add('method_version', 'method_version TEXT');
      add('instrument_calibration_status', 'instrument_calibration_status TEXT');
    },
  },
  {
    version: 30,
    label: 'V1.1.5.6 P6/P7 训练暂存与实测来源',
    statements: [
      `CREATE TABLE IF NOT EXISTS training_staging_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_id INTEGER NOT NULL UNIQUE, experiment_id INTEGER NOT NULL,
        process_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','consumed','rejected')),
        dataset_snapshot_json TEXT NOT NULL, dataset_sha256 TEXT NOT NULL, created_by_user_id INTEGER, created_by_name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), consumed_at TEXT,
        FOREIGN KEY(candidate_id) REFERENCES experiment_feedback_candidates(id), FOREIGN KEY(experiment_id) REFERENCES experiment_records(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_training_staging_scope ON training_staging_items(process_code, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS experiment_training_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, staging_item_id INTEGER NOT NULL, process_code TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','validated','failed')),
        dataset_snapshot_json TEXT NOT NULL, dataset_sha256 TEXT NOT NULL, model_version TEXT, validation_json TEXT,
        created_by_user_id INTEGER, created_by_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        started_at TEXT, finished_at TEXT, FOREIGN KEY(staging_item_id) REFERENCES training_staging_items(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_training_jobs_scope ON experiment_training_jobs(staging_item_id, status, created_at)`,
    ],
    run: (db) => {
      for (const [name, ddl] of [['source_measurement_id', 'source_measurement_id INTEGER'], ['source_type', 'source_type TEXT'], ['source_operator_name', 'source_operator_name TEXT'], ['source_reason', 'source_reason TEXT']]) {
        if (!db.prepare("SELECT 1 FROM pragma_table_info('doe_runs') WHERE name=?").get(name)) db.exec(`ALTER TABLE doe_runs ADD COLUMN ${ddl}`);
      }
    },
  },
  {
    version: 31,
    label: 'V1.1.5.6 R3 报告注册表',
    statements: [
      `CREATE TABLE IF NOT EXISTS report_registry (
        id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, manifest_id INTEGER,
        report_type TEXT NOT NULL, content_sha256 TEXT NOT NULL, generated_by_user_id INTEGER, generated_by_name TEXT,
        generated_at TEXT NOT NULL DEFAULT (datetime('now')), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','revoked')),
        supersedes_report_id INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}',
        FOREIGN KEY(manifest_id) REFERENCES decision_run_manifests(id), FOREIGN KEY(supersedes_report_id) REFERENCES report_registry(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_report_registry_entity ON report_registry(entity_type, entity_id, generated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_report_registry_manifest ON report_registry(manifest_id)`,
    ],
  },
  {
    version: 32,
    label: 'V1.1.5.6 R4 批次谱系事件',
    statements: [
      `CREATE TABLE IF NOT EXISTS batch_lineage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL CHECK(event_type IN ('material','product','rework','split','merge','package','scrap')),
        task_id INTEGER, occurred_at TEXT NOT NULL DEFAULT (datetime('now')), actor_user_id INTEGER, actor_name TEXT,
        payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY(task_id) REFERENCES analysis_tasks(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_batch_lineage_events_task_time ON batch_lineage_events(task_id, occurred_at, id)`,
    ],
  },
  {
    version: 33,
    label: 'V5.7 M2 实验训练适配执行收据',
    statements: [
      `ALTER TABLE experiment_training_jobs ADD COLUMN training_config_json TEXT`,
      `ALTER TABLE experiment_training_jobs ADD COLUMN training_run_id TEXT`,
      `ALTER TABLE experiment_training_jobs ADD COLUMN execution_status TEXT NOT NULL DEFAULT 'not_started' CHECK(execution_status IN ('not_started','running','succeeded','failed'))`,
      `ALTER TABLE experiment_training_jobs ADD COLUMN training_log_json TEXT`,
      `ALTER TABLE experiment_training_jobs ADD COLUMN training_metrics_json TEXT`,
      `ALTER TABLE experiment_training_jobs ADD COLUMN artifact_paths_json TEXT`,
      `ALTER TABLE experiment_training_jobs ADD COLUMN failure_reason TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_experiment_training_jobs_run ON experiment_training_jobs(training_run_id)`,
    ],
  },
  {
    version: 34,
    label: 'V5.7 M3 可追溯模型注册表',
    statements: [
      `CREATE TABLE IF NOT EXISTS ml_model_registry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_version TEXT NOT NULL UNIQUE,
        process_code TEXT NOT NULL,
        training_job_id INTEGER NOT NULL UNIQUE,
        training_run_id TEXT NOT NULL UNIQUE,
        dataset_sha256 TEXT NOT NULL,
        evidence_sha256 TEXT NOT NULL UNIQUE,
        training_metrics_json TEXT NOT NULL,
        validation_json TEXT NOT NULL,
        artifact_paths_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','approved','active','retired')),
        created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        validated_by_user_id INTEGER, validated_by_name TEXT, validated_at TEXT,
        approved_by_user_id INTEGER, approved_by_name TEXT, approved_at TEXT, approval_note TEXT,
        activated_by_user_id INTEGER, activated_by_name TEXT, activated_at TEXT,
        retired_at TEXT, retired_reason TEXT,
        FOREIGN KEY(training_job_id) REFERENCES experiment_training_jobs(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ml_model_registry_process_status ON ml_model_registry(process_code, status, created_at DESC)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_registry_one_active_process ON ml_model_registry(process_code) WHERE status = 'active'`,
    ],
  },
  {
    version: 35,
    label: 'V5.7 M6 模型卡与工业验证证据门',
    statements: [
      `CREATE TABLE IF NOT EXISTS ml_model_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_registry_id INTEGER NOT NULL UNIQUE,
        model_version TEXT NOT NULL,
        process_code TEXT NOT NULL,
        card_json TEXT NOT NULL,
        card_sha256 TEXT NOT NULL,
        industrial_validation_json TEXT NOT NULL DEFAULT '{}',
        generated_by_user_id INTEGER,
        generated_by_name TEXT NOT NULL,
        generated_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY(model_registry_id) REFERENCES ml_model_registry(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ml_model_cards_process ON ml_model_cards(process_code, updated_at DESC)`,
    ],
  },
  {
    version: 36,
    label: 'V5.6 I1 工艺包放大模板按工艺隔离',
    statements: [
      `CREATE TABLE IF NOT EXISTS process_pack_scaleup_templates (
        process_code TEXT NOT NULL,
        pack_id TEXT NOT NULL,
        template_json TEXT NOT NULL,
        template_sha256 TEXT NOT NULL,
        source_version TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (process_code, pack_id),
        FOREIGN KEY (process_code) REFERENCES process_defs(process_code)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_process_pack_scaleup_templates_process
         ON process_pack_scaleup_templates(process_code, updated_at DESC)`,
    ],
  },
  {
    version: 37,
    label: 'V5.8 B1 经济字段正式核算必填标记',
    statements: [
      // 旧绑定保持非必填，避免在缺少适用范围配置时把跨工艺历史数据误判为缺失；
      // 新建/复核后的绑定由界面显式标记，才进入正式核算完整性闸门。
      `ALTER TABLE econ_field_links ADD COLUMN required_for_formal_calc INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 38,
    label: 'V5.8 B3 经济字段角色与计价资格契约',
    statements: [
      // 历史绑定统一标识为 unreviewed，不再以字段名或单位启发式作为正式计价放行依据。
      `ALTER TABLE econ_field_links ADD COLUMN measurement_role TEXT NOT NULL DEFAULT 'unreviewed'`,
      `ALTER TABLE econ_field_links ADD COLUMN pricing_eligibility TEXT NOT NULL DEFAULT 'blocked'`,
      // 既有绑定是已上线的计价配置，迁移时保留其直接计价语义；新建/复核绑定须显式选择。
      `UPDATE econ_field_links SET measurement_role = 'quantity', pricing_eligibility = 'direct' WHERE measurement_role = 'unreviewed'`,
    ],
  },
  {
    version: 39,
    label: 'V5.8 R13 审计日志查询索引',
    statements: [],
    run: (db) => {
      // 少数早期/裁剪 fixture 的 audit_logs 尚不含完整审计目标列；不能让纯索引升级
      // 反向 brick 这些库。完整表在建表阶段会补齐，后续启动仍可安全重试建索引。
      const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('audit_logs')").all() as Array<{ name: string }>).map(r => r.name));
      if (columns.has('action_target_type') && columns.has('action_target_id') && columns.has('created_at')) {
        db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_target_time ON audit_logs(action_target_type, action_target_id, created_at)`);
        db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(created_at)`);
      } else {
        log.warn('[DB Migration v39] audit_logs 为历史裁剪结构，跳过索引；完整 schema 初始化后会补齐');
      }
    },
  },
  {
    version: 40,
    label: 'V5.8 R5 规则检查不确定状态审计',
    statements: [],
    run: (db) => {
      const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rule_check_logs'").get();
      if (!exists) {
        db.exec(`CREATE TABLE rule_check_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id INTEGER NOT NULL,
          check_stage TEXT NOT NULL,
          passed INTEGER NOT NULL DEFAULT 0,
          determinate INTEGER NOT NULL DEFAULT 1,
          summary TEXT NOT NULL DEFAULT '',
          violations_json TEXT,
          checked_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
        )`);
        return;
      }
      const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('rule_check_logs')").all() as Array<{ name: string }>).map(r => r.name));
      if (!columns.has('determinate')) db.exec(`ALTER TABLE rule_check_logs ADD COLUMN determinate INTEGER NOT NULL DEFAULT 1`);
      if (!columns.has('summary')) db.exec(`ALTER TABLE rule_check_logs ADD COLUMN summary TEXT NOT NULL DEFAULT ''`);
    },
  },
  {
    version: 41,
    label: 'V5.8 R13 历史裁剪审计表索引补偿',
    statements: [],
    run: (db) => {
      const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('audit_logs')").all() as Array<{ name: string }>).map(r => r.name));
      if (!columns.has('action_target_type')) db.exec(`ALTER TABLE audit_logs ADD COLUMN action_target_type TEXT NOT NULL DEFAULT 'legacy'`);
      if (!columns.has('action_target_id')) db.exec(`ALTER TABLE audit_logs ADD COLUMN action_target_id INTEGER NOT NULL DEFAULT 0`);
      if (!columns.has('created_at')) {
        db.exec(`ALTER TABLE audit_logs ADD COLUMN created_at TEXT`);
        db.exec(`UPDATE audit_logs SET created_at = datetime('now') WHERE created_at IS NULL`);
      }
      db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_target_time ON audit_logs(action_target_type, action_target_id, created_at)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(created_at)`);
    },
  },
  {
    // V6.0 Q1（Wave 0）：训练能力从 DOE/实验中心解耦为通用训练候选/训练证据两表，
    // 并把 ml_model_registry 的 training_job_id 外键改指向 model_training_runs（training_run_evidence_id）。
    // 设计源 = docs/V6.0/Q1_v42迁移设计.md（Fable 定稿：扩列保证据哈希可重算 / 逐行保 id 护 ml_model_cards 外键 /
    // legacy_alter_table 改名法在事务内 FK=ON 下安全重建父表）。
    // experiment_training_jobs / training_staging_items 本包只复制不删除（随 v43/Q4 删表消亡）。
    version: 42,
    label: 'V6.0 Q1 训练解耦：通用训练候选/训练证据两表 + ml_model_registry 重建',
    statements: [
      `CREATE TABLE IF NOT EXISTS model_training_candidates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        process_code TEXT NOT NULL,
        source_type TEXT NOT NULL CHECK(source_type IN ('FEEDBACK','IMPORTED_DATASET','MANUAL_SELECTION')),
        source_reference TEXT,
        dataset_snapshot_json TEXT NOT NULL,
        dataset_sha256 TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','consumed','rejected')),
        reviewed_by TEXT, reviewed_at TEXT, review_note TEXT,
        created_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(process_code, dataset_sha256)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_model_training_candidates_scope ON model_training_candidates(process_code, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS model_training_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_id INTEGER,
        process_code TEXT NOT NULL,
        source_type TEXT NOT NULL CHECK(source_type IN ('LOCAL_TRAINING','IMPORTED_MODEL','LEGACY_MIGRATED')),
        source_reference TEXT,
        training_run_id TEXT UNIQUE,
        training_config_json TEXT,
        dataset_snapshot_json TEXT NOT NULL,
        dataset_sha256 TEXT NOT NULL,
        training_metrics_json TEXT NOT NULL,
        validation_json TEXT NOT NULL,
        artifact_paths_json TEXT NOT NULL,
        training_log_json TEXT, failure_reason TEXT,
        status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','failed','retired')),
        created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        started_at TEXT, finished_at TEXT,
        FOREIGN KEY (candidate_id) REFERENCES model_training_candidates(id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_model_training_runs_scope ON model_training_runs(process_code, status, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_model_training_runs_candidate ON model_training_runs(candidate_id)`,
    ],
    run: (db) => {
      migrateV42TrainingDecoupling(db);
    },
  },
  {
    // V6.0 Q4（Wave 0）：非核心模块退役——DROP 16 张 DOE/实验/HAZOP/MOC 专属表。
    // 规格源 = DB 改造清单 §十九「非核心模块退役迁移」+ Q1_v42迁移设计 §6（给 Q4 的两条前置裁定）。
    // 纯 DROP（无父表重建）。删除序严格子→父（作双保险）；预检保证除已迁移训练收据外全表 0 行，
    // 故隐式 DELETE 不触发外键违例。前置代码解耦（scaleup↔experiment、entity-guard、哨兵表）
    // 已随本波次同批提交。事务提交前后 foreign_key_check 均须为 0。
    version: 43,
    label: 'V6.0 Q4 非核心模块退役：DROP 16 张 DOE/实验/HAZOP/MOC 专属表',
    statements: [],
    run: (db) => {
      migrateV43RetireNonCore(db);
    },
  },
  {
    // V6.0 A1（Wave 0）：运行模式档案表（DEMO / DEVELOPMENT / PRODUCTION）。
    // 规格源 = DB 改造清单 §3.1（其 "v43 production_runtime_mode" 编号已作废，本战线迁移阶梯为 v44）。
    // 纯建表 + 唯一 active 部分索引；**不塞数据**——默认 active 档案由
    // runtime-mode-service.ensureRuntimeProfile 在启动时幂等补种（新库/升级库同一条路径）。
    version: 44,
    label: 'V6.0 A1 运行模式：system_runtime_profiles（唯一 active 部分索引）',
    // DDL 放在 run 内（成例见 v3）而非 statements：框架契约是「run 在 statements **之后**执行」，
    // 若把建表留在 statements，则 run 里的 "fkBefore" 实测于 DDL 之后，与 fkAfter 恒等——
    // 全局裁定 2 要求的「前后 foreign_key_check」会退化成永不触发的装饰性断言。
    statements: [],
    run: (db) => {
      // 全局裁定 2：包内前后各执行一次 foreign_key_check。前值仅记录（存量库可能自带历史孤儿，
      // 不由本包负责），后值必须不劣于前值。本包为纯新增表（零外键），预期两值相等。
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

      db.exec(`CREATE TABLE IF NOT EXISTS system_runtime_profiles (
        id INTEGER PRIMARY KEY,
        mode TEXT NOT NULL CHECK(mode IN ('DEMO','DEVELOPMENT','PRODUCTION')),
        is_active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        created_by TEXT,
        activated_at TEXT,
        activated_by TEXT
      )`);
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_runtime_profile_one_active
         ON system_runtime_profiles(is_active) WHERE is_active = 1`);

      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) {
        throw new MigrationError(`[v44] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
      }
      const ok = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_runtime_profile_one_active'"
      ).get();
      if (!ok) throw new MigrationError('[v44] 唯一 active 部分索引未建立');
      log.info(`[v44] system_runtime_profiles 就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 QW1（快赢·哈希链审计）：把「审计仅追加」从**约定**升级为 **DB 层强制**。
    //
    // 既有 H2 哈希链（prev_hash/entry_hash + audit-repository.verifyChain）不动、不重建、不新增第二套实现；
    // 本包只加两只 BEFORE 触发器封住会让 verifyChain 报断裂的**改/删**面：
    //
    //  ① trg_audit_logs_append_only_update：UPDATE 仅在 OLD.entry_hash IS NULL 时放行。
    //     豁免面（经逐条核实的三条合法写路径，均只动尚未封链的行）：
    //       · audit-repository.writeAuditLog：INSERT 后回填 entry_hash（哈希含 id，必须先插后算）
    //       · database.ts backfillAuditChain：回填存量行（WHERE entry_hash IS NULL）
    //       · db-migrations v41：legacy created_at 修补（WHERE created_at IS NULL，此类行必然尚未封链）
    //     已封链行的任何一列被改动 → 立即 ABORT（此前只能事后由 verifyChain 发现，且无法定位改动者）。
    //
    //  ② trg_audit_logs_append_only_delete：DELETE 仅在该行**已被归档锚点覆盖**时放行。
    //     豁免面 = archive-maintenance-service.archiveOldAuditLogs 的唯一合法删除路径：它在同一事务内
    //     先 INSERT audit_archive_anchors(archive_first_id, archive_last_id, …) 再 DELETE，故触发器在
    //     删除时能看到锚点（同事务可见性已实测）；其余任何删除（如「清除备份历史」曾经的挖行）一律 ABORT。
    //     锚点表由 v25 建立，本包版本号在其之后，依赖顺序由迁移阶梯保证。
    //
    // 说明：不加 INSERT 守卫——链是"先插后算哈希"结构，INSERT 时 entry_hash 必为 NULL，无法在 INSERT
    // 期判定合法性；未封链的孤儿行由启动期 backfillAuditChain 兜底补链。
    version: 45,
    label: 'V6.0 QW1 审计仅追加强制：audit_logs UPDATE/DELETE 触发器守卫',
    // DDL 放在 run 内（成例见 v3/v44）而非 statements：框架契约是「run 在 statements **之后**执行」，
    // 若把 DDL 留在 statements，run 里的 fkBefore 实测于 DDL 之后 → 前后 fk_check 断言恒真空转。
    statements: [],
    run: (db) => {
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

      db.exec(`CREATE TRIGGER IF NOT EXISTS trg_audit_logs_append_only_update
        BEFORE UPDATE ON audit_logs
        FOR EACH ROW WHEN OLD.entry_hash IS NOT NULL
        BEGIN
          SELECT RAISE(ABORT, 'audit_logs 仅追加：已封链行（entry_hash 已生成）不可修改');
        END`);

      db.exec(`CREATE TRIGGER IF NOT EXISTS trg_audit_logs_append_only_delete
        BEFORE DELETE ON audit_logs
        FOR EACH ROW WHEN NOT EXISTS (
          SELECT 1 FROM audit_archive_anchors
           WHERE OLD.id BETWEEN archive_first_id AND archive_last_id
        )
        BEGIN
          SELECT RAISE(ABORT, 'audit_logs 仅追加：仅归档（已写 audit_archive_anchors 锚点）可删除审计行');
        END`);

      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) {
        throw new MigrationError(`[v45] 建触发器后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
      }
      const names = (db.prepare(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_audit_logs_append_only_%'"
      ).all() as Array<{ name: string }>).map(r => r.name);
      if (names.length !== 2) {
        throw new MigrationError(`[v45] 仅追加守卫触发器应为 2 只，实为 ${names.length}（${names.join(',')}）`);
      }
      log.info(`[v45] audit_logs 仅追加守卫就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 V45 合包（Wave 1 前置）：field_dictionary 9 列扩展 + 数据血缘 3 表 + 数据质量 2 表。
    // 规格源 = DB 改造清单 §4.1（字段字典扩展）/ §6（数据血缘）/ §7（数据质量）。纯新增，
    // 零对既有表数据破坏。historian_import_batches 是 legacy 基线已冻结的表
    // （db-migrations.ts:2655，对所有库先建），v46 跑时它必然存在，其 FK 无需担心。
    // production_batches 则要到 Wave 2 才建——协调裁定（2026-07-24）：SQLite 在
    // foreign_keys=ON 下，父表压根不存在时会拒绝子表任何 INSERT（即便被引用列传 NULL
    // 也不豁免），若原样保留该 FK 会导致 Wave 1 的 C1/H1 写不进 data_lineage_records /
    // data_quality_events，故 v46 暂不建 batch_id→production_batches 这两处 FK
    // （batch_id 列本身保留，降级为普通可空列）。
    // 欠账已于 v47（Wave 2 · F1）清偿：data_lineage_records.batch_id 由建表重建法补回真 FK；
    // data_quality_events.batch_id 经取舍改 app 层约束（H1 已把该列用作自由文本批次标识），
    // 理由与后续升级路径见 v47 包内 ⑥ 段注释。
    version: 46,
    label: 'V6.0 V45 合包：field_dictionary 9 列 + 血缘 3 表 + 质量 2 表',
    // DDL 放在 run 内（成例见 v44/v45）而非 statements：框架契约是「run 在 statements
    // **之后**执行」，若把 DDL 留在 statements，run 里的 fkBefore 实测于 DDL 之后 →
    // 前后 fk_check 断言恒真空转。
    statements: [],
    run: (db) => {
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

      // ① field_dictionary 加 9 列（§4.1）
      // ALTER TABLE ADD COLUMN 无 IF NOT EXISTS 语法——存量库场景（如 SQ4/SA1 测试模式：
      // 先整链迁到 LATEST 再回退 user_version 但不回退 schema、重迁）会撞
      // "duplicate column name"，逐列查 table_info 后再加，成例见 v14 一带（rule_check_logs/audit_logs）。
      {
        const fdCols = new Set(
          (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name)
        );
        const addCol = (name: string, ddl: string) => {
          if (!fdCols.has(name)) db.exec(`ALTER TABLE field_dictionary ADD COLUMN ${ddl}`);
        };
        addCol('variable_type', 'variable_type TEXT');
        addCol('variable_role', 'variable_role TEXT');
        addCol('is_manipulable', 'is_manipulable INTEGER NOT NULL DEFAULT 0');
        addCol('can_ml_input', 'can_ml_input INTEGER NOT NULL DEFAULT 1');
        addCol('can_econ_input', 'can_econ_input INTEGER NOT NULL DEFAULT 0');
        addCol('normal_range_min', 'normal_range_min REAL');
        addCol('normal_range_max', 'normal_range_max REAL');
        addCol('max_step_change', 'max_step_change REAL');
        addCol('metadata_version', 'metadata_version INTEGER NOT NULL DEFAULT 1');
      }

      // ② 数据血缘 3 表（§6）
      db.exec(`CREATE TABLE IF NOT EXISTS data_lineage_records (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        field_code TEXT,
        value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
        acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
        verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
        quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
        source_system TEXT,
        source_tag TEXT,
        source_record_id TEXT,
        source_file_sha256 TEXT,
        source_locator TEXT,
        import_batch_id INTEGER,
        source_declared_by TEXT,
        source_declared_at TEXT,
        verified_by TEXT,
        verified_at TEXT,
        verification_note TEXT,
        original_value_json TEXT,
        current_value_json TEXT,
        unit TEXT,
        timestamp TEXT,
        quality_code TEXT,
        batch_id TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
        FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
        CHECK (
          acquisition_source <> 'FILE'
          OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL
              AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL
              AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)
        ),
        CHECK (
          acquisition_source <> 'MANUAL'
          OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL)
        )
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_entity ON data_lineage_records(entity_type, entity_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_import_batch ON data_lineage_records(import_batch_id)`);

      db.exec(`CREATE TABLE IF NOT EXISTS data_transformations (
        id TEXT PRIMARY KEY,
        input_lineage_id TEXT NOT NULL,
        output_lineage_id TEXT NOT NULL,
        transformation_type TEXT NOT NULL,
        formula_id TEXT,
        parameters_json TEXT,
        performed_by TEXT,
        performed_at TEXT NOT NULL
      )`);

      db.exec(`CREATE TABLE IF NOT EXISTS data_usage_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lineage_id TEXT NOT NULL,
        consumer_type TEXT NOT NULL,
        consumer_id TEXT NOT NULL,
        purpose TEXT,
        created_at TEXT NOT NULL
      )`);

      // ③ 数据质量 2 表（§7）
      db.exec(`CREATE TABLE IF NOT EXISTS data_quality_assessments (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        batch_id TEXT,
        grade TEXT NOT NULL,
        completeness_score REAL,
        consistency_score REAL,
        range_score REAL,
        timing_score REAL,
        balance_score REAL,
        overall_score REAL,
        gate_status TEXT NOT NULL,
        rule_version TEXT,
        assessed_at TEXT NOT NULL,
        assessed_by TEXT
      )`);

      db.exec(`CREATE TABLE IF NOT EXISTS data_quality_events (
        id TEXT PRIMARY KEY,
        assessment_id TEXT,
        batch_id TEXT,
        field_code TEXT,
        event_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL,
        raw_value_json TEXT,
        resolved INTEGER NOT NULL DEFAULT 0,
        resolved_by TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (assessment_id) REFERENCES data_quality_assessments(id),
        FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
      )`);

      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) {
        throw new MigrationError(`[v46] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
      }

      const expectedTables = [
        'data_lineage_records',
        'data_transformations',
        'data_usage_links',
        'data_quality_assessments',
        'data_quality_events',
      ];
      for (const tbl of expectedTables) {
        const ok = db.prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
        ).get(tbl);
        if (!ok) throw new MigrationError(`[v46] 表 ${tbl} 未建立`);
      }
      const cols = (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>)
        .map(c => c.name);
      if (!cols.includes('metadata_version')) {
        throw new MigrationError('[v46] field_dictionary.metadata_version 列未建立（9 列扩展未生效）');
      }
      log.info(`[v46] field_dictionary 9 列 + 血缘 3 表 + 质量 2 表就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 F1（Wave 2 地基）：生产批次事实链最小集 + 既有对象归宿列 + 数据协调 2 表 + 工厂日历。
    // 规格源 = DB 改造清单 §5.1–5.4（批次最小集）/ §8（协调）/ §14（analysis_tasks 4 列）/ §17（索引），
    // 工厂日历 DDL 无独立章节，按跃迁书 §G2 + DF1 §3.3 calendar 配置形状落地（G2t 的存储底座）。
    //
    // ⚑ 必办欠账（2026-07-24 V45 裁定）：v46 建血缘/质量表时因父表 production_batches 未建，
    // 暂缓了 data_lineage_records.batch_id / data_quality_events.batch_id → production_batches(id)
    // 两条 FK。本包建完 production_batches 后处理，取舍见下方 ⑥ 段注释（一条建表重建法补回，
    // 一条明确改 app 层约束并说明理由，不静默跳过）。
    version: 47,
    label: 'V6.0 F1 合包：批次最小集 4 表 + analysis_tasks 4 列 + 归宿列 + 协调 2 表 + 工厂日历',
    // DDL 放在 run 内（成例见 v44/v45/v46）而非 statements：框架契约是「run 在 statements
    // **之后**执行」，若把 DDL 留在 statements，run 里的 fkBefore 实测于 DDL 之后 →
    // 全局裁定 2 要求的前后 foreign_key_check 会退化成恒真空转。
    statements: [],
    run: (db) => {
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

      // ── ① 批次最小集 4 表（§5.1–5.4，逐列照抄清单 DDL）──────────────────────
      db.exec(`CREATE TABLE IF NOT EXISTS material_lots (
        id TEXT PRIMARY KEY,
        material_code TEXT NOT NULL,
        material_name TEXT NOT NULL,
        supplier_id TEXT,
        supplier_lot_no TEXT,
        received_at TEXT,
        quantity REAL,
        quantity_unit TEXT,
        storage_location TEXT,
        source_system TEXT,
        source_record_id TEXT,
        quality_grade TEXT,
        created_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_material_lots_code ON material_lots(material_code, received_at)`);

      db.exec(`CREATE TABLE IF NOT EXISTS production_batches (
        id TEXT PRIMARY KEY,
        process_code TEXT NOT NULL,
        batch_type TEXT NOT NULL,
        batch_no TEXT NOT NULL UNIQUE,
        parent_batch_id TEXT,
        start_time TEXT,
        end_time TEXT,
        status TEXT NOT NULL,
        product_code TEXT,
        source_system TEXT,
        source_record_id TEXT,
        data_quality_grade TEXT,
        locked_at TEXT,
        locked_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (parent_batch_id) REFERENCES production_batches(id)
      )`);
      // §17 必建索引
      db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_time ON production_batches(start_time, end_time)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_process ON production_batches(process_code)`);

      db.exec(`CREATE TABLE IF NOT EXISTS batch_material_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id TEXT NOT NULL,
        material_lot_id TEXT NOT NULL,
        relation_type TEXT NOT NULL,
        quantity REAL,
        unit TEXT,
        ratio REAL,
        source_type TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (batch_id) REFERENCES production_batches(id),
        FOREIGN KEY (material_lot_id) REFERENCES material_lots(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_material_links_batch ON batch_material_links(batch_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_material_links_lot ON batch_material_links(material_lot_id)`);

      // steady_state_window_id → steady_state_windows(window_id) / equipment_node_id → cp_graph_nodes(id)：
      // 两张父表均为 legacy 基线表（对所有库先建），本包版本在其后，父表必然存在。
      db.exec(`CREATE TABLE IF NOT EXISTS batch_process_windows (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        process_code TEXT NOT NULL,
        equipment_node_id TEXT,
        window_start TEXT NOT NULL,
        window_end TEXT NOT NULL,
        window_type TEXT NOT NULL,
        steady_state_window_id INTEGER,
        confidence REAL,
        alignment_method TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (batch_id) REFERENCES production_batches(id),
        -- cp_graph_nodes 主键是 node_id TEXT（不是 id），列类型随之为 TEXT
        FOREIGN KEY (equipment_node_id) REFERENCES cp_graph_nodes(node_id),
        FOREIGN KEY (steady_state_window_id) REFERENCES steady_state_windows(window_id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_process_windows_batch ON batch_process_windows(batch_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_process_windows_time ON batch_process_windows(window_start, window_end)`);

      // ── ② analysis_tasks 4 列（§14）───────────────────────────────────────────
      // ALTER TABLE ADD COLUMN 无 IF NOT EXISTS，逐列查 table_info 后再加（成例见 v46）。
      // 四列均按 §14 DDL 原样为裸列（不加 REFERENCES）：一是清单 DDL 即权威且未给 FK；
      // 二是 SQLite 的 ALTER TABLE DROP COLUMN 不允许删「被外键定义引用的列」，给 ALTER 加出来的
      // 列挂 FK 会让本包的反向脚本（SM2 串行纪律要求）只能靠重建 analysis_tasks 才能回退。
      // 「生产模式下 production_batch_id 必填」按 §14 属服务层规则（证据门），不是 DB 约束。
      {
        const atCols = new Set(
          (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
        );
        const addCol = (name: string, ddl: string) => {
          if (!atCols.has(name)) db.exec(`ALTER TABLE analysis_tasks ADD COLUMN ${ddl}`);
        };
        addCol('production_batch_id', 'production_batch_id TEXT');
        addCol('runtime_mode', 'runtime_mode TEXT');
        addCol('evidence_status', 'evidence_status TEXT');
        addCol('data_quality_grade', 'data_quality_grade TEXT');
        db.exec(`CREATE INDEX IF NOT EXISTS idx_analysis_tasks_prod_batch ON analysis_tasks(production_batch_id)`);
      }

      // ── ③ 既有对象归宿列（可行性报告风险 5 裁定：不废弃、不双写，只补关联）────────
      // 同 ② 的理由：ALTER 加出来的关联列取裸列 + 索引，关联完整性由 F4 服务层保证
      // （SQLite DROP COLUMN 不允许删被外键引用的列 → 挂 FK 会让反向脚本不可行）。
      {
        // ⚠ 归宿宿主表可能尚未存在：M4 的 v1/v2 老 fixture 升级链里，这两张表由建表 DDL 阶段
        // 创建，迁移阶段还看不到它们（PRAGMA table_info 对不存在的表返回空数组而非报错，
        // 直接 ALTER 会以 "no such table" 整包炸掉）。宿主表缺席时跳过即可——它随后由
        // db-schema 的 CREATE TABLE 建出（含本列），归宿关联对不存在的对象本就无意义。
        const tableExists = (name: string): boolean =>
          !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);

        if (tableExists('batch_lineage_events')) {
          const bleCols = new Set(
            (db.prepare('PRAGMA table_info(batch_lineage_events)').all() as Array<{ name: string }>).map(c => c.name)
          );
          if (!bleCols.has('batch_id')) {
            db.exec(`ALTER TABLE batch_lineage_events ADD COLUMN batch_id TEXT`);
          }
          db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_lineage_events_batch ON batch_lineage_events(batch_id)`);
        }

        if (tableExists('golden_batches')) {
          const gbCols = new Set(
            (db.prepare('PRAGMA table_info(golden_batches)').all() as Array<{ name: string }>).map(c => c.name)
          );
          if (!gbCols.has('production_batch_id')) {
            db.exec(`ALTER TABLE golden_batches ADD COLUMN production_batch_id TEXT`);
          }
          db.exec(`CREATE INDEX IF NOT EXISTS idx_golden_batches_prod_batch ON golden_batches(production_batch_id)`);
        }
      }

      // ── ④ 数据协调 2 表（§8）────────────────────────────────────────────────
      // 清单 DDL 未给 FK（model_id/batch_id 为裸列），此处照抄不擅自加 FK：I1 协调引擎会
      // 对未实体化的批次（数据工厂/临时协调场景）落 run，加硬 FK 会与已定稿的数学规格冲突。
      // 关联完整性由 I1 服务层保证；此处只补检索索引。
      db.exec(`CREATE TABLE IF NOT EXISTS reconciliation_models (
        id TEXT PRIMARY KEY,
        process_code TEXT NOT NULL,
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        input_definition_json TEXT NOT NULL,
        output_definition_json TEXT NOT NULL,
        inventory_definition_json TEXT,
        loss_definition_json TEXT,
        tolerance REAL,
        status TEXT NOT NULL,
        approved_by TEXT,
        approved_at TEXT,
        created_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_models_process ON reconciliation_models(process_code, status)`);

      db.exec(`CREATE TABLE IF NOT EXISTS reconciliation_runs (
        id TEXT PRIMARY KEY,
        model_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        raw_balance_error REAL,
        reconciled_balance_error REAL,
        status TEXT NOT NULL,
        residuals_json TEXT,
        adjusted_values_json TEXT,
        created_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_model ON reconciliation_runs(model_id, created_at)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_batch ON reconciliation_runs(batch_id)`);

      // ── ⑤ 工厂日历（跃迁书 §G2「工厂时间语义一等公民」的存储底座，供 Wave 2 G2t）────
      // 一表一工艺一版本：生产日切日时刻 + 班次制度 + 检修窗 + 周期坐标基准。
      // shift_pattern_json / maintenance_windows_json 为结构化配置载体（G2t 的 UI 按 Rule 14
      // 做结构化行编辑，不得裸 JSON 面向业务用户）。
      db.exec(`CREATE TABLE IF NOT EXISTS plant_calendars (
        id TEXT PRIMARY KEY,
        process_code TEXT NOT NULL,
        name TEXT NOT NULL,
        production_day_start TEXT NOT NULL,
        timezone TEXT,
        shift_pattern_json TEXT,
        maintenance_windows_json TEXT,
        cycle_basis TEXT,
        effective_from TEXT,
        effective_to TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_plant_calendars_process ON plant_calendars(process_code, status)`);

      // ── ⑥ ⚑ v46 欠账：batch_id → production_batches(id) 两条 FK ────────────────
      //
      // (a) data_lineage_records.batch_id：**建表重建法真补 FK**。前置守卫=零孤儿预检
      //     （非空即中止，成例 v43），保数据/保 id/保既有索引与两条 CHECK。
      // (b) data_quality_events.batch_id：**明确改 app 层约束，不建 FK**。理由（工程取舍，
      //     不是遗忘）：Wave 1 已交付的 H1 质量门把该列当作**自由文本批次标识**（质量看板
      //     按它分组、含「未绑定批次」桶），现网/测试均存在 production_batches 中不存在的
      //     批次标识；强上 FK 会立刻阻断 H1 既有写入路径，且修正需要改 data-quality-gate-service
      //     （批次实体化属 F2/G4 范围）。故此处只补 §17 要求的检索索引，关联完整性由服务层
      //     保证；待 F2/G4 把批次实体化、H1 改写为引用 production_batches.id 之后，再由后续
      //     迁移包用同一套重建法升级为硬 FK。
      migrateV47AddLineageBatchFk(db);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_quality_batch ON data_quality_assessments(batch_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_quality_events_batch ON data_quality_events(batch_id)`);

      // ── 收尾断言 ──────────────────────────────────────────────────────────────
      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) {
        throw new MigrationError(`[v47] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
      }

      const expectedTables = [
        'material_lots',
        'production_batches',
        'batch_material_links',
        'batch_process_windows',
        'reconciliation_models',
        'reconciliation_runs',
        'plant_calendars',
      ];
      for (const tbl of expectedTables) {
        const ok = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
        if (!ok) throw new MigrationError(`[v47] 表 ${tbl} 未建立`);
      }
      const hasCol = (tbl: string, col: string): boolean =>
        (db.prepare(`PRAGMA table_info(${tbl})`).all() as Array<{ name: string }>).some(c => c.name === col);
      for (const [tbl, col] of [
        ['analysis_tasks', 'production_batch_id'],
        ['analysis_tasks', 'runtime_mode'],
        ['analysis_tasks', 'evidence_status'],
        ['analysis_tasks', 'data_quality_grade'],
      ] as Array<[string, string]>) {
        if (!hasCol(tbl, col)) throw new MigrationError(`[v47] 列 ${tbl}.${col} 未建立`);
      }
      // 归宿列只在宿主表存在时断言（老 fixture 升级链里宿主表尚未建出，见 ③ 的说明）
      for (const [tbl, col] of [
        ['batch_lineage_events', 'batch_id'],
        ['golden_batches', 'production_batch_id'],
      ] as Array<[string, string]>) {
        const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
        if (exists && !hasCol(tbl, col)) throw new MigrationError(`[v47] 列 ${tbl}.${col} 未建立`);
      }
      // 血缘 batch FK 只在前置父表齐备时断言（老库升级路径会跳过重建，见 migrateV47AddLineageBatchFk）
      const lineagePrereqOk = ['data_lineage_records', 'historian_import_batches', 'field_dictionary'].every(
        t => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)
      );
      const lineageFk = (db.prepare('PRAGMA foreign_key_list(data_lineage_records)').all() as Array<{
        table: string; from: string;
      }>).some(f => f.table === 'production_batches' && f.from === 'batch_id');
      if (lineagePrereqOk && !lineageFk) {
        throw new MigrationError('[v47] data_lineage_records.batch_id → production_batches(id) FK 未补回');
      }
      log.info(`[v47] 批次事实链地基就位：批次最小集 4 表 + 协调 2 表 + 工厂日历 + 血缘 batch FK（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 G1（Wave 2 · 文件适配器统一）：`historian_import_batches` 补来源声明两列。
    //
    // 为什么必须落在回执表上：G1 已把「来源声明人/声明时间」列为一切离线导入的准入条件
    // （缺声明人即阻断，见 import-receipt-service.normalizeSourceDeclaration）。在此之前
    // 声明值只持久化在 `data_lineage_records` 的同名列上（C1 口径），回执侧校验通过却无处
    // 落库——批次列表看不到"谁为这份文件的出处负责"，而回执才是文件与库内数据之间的凭证。
    //
    // 两段动作：
    //  ① 加列（TEXT 可空；存量行不臆造声明人——"未知"占位比空值更有害）。
    //  ② 存量回填：同批次的聚合级血缘行里已经有声明，把它**搬**进回执列（同一事实换个位置，
    //     不是编造）。同一批次出现互相矛盾的声明人 → 阻断整包并点名批次：回执只能有一个
    //     声明人，矛盾必须人工裁定后再升级（成例=v47 零孤儿预检，宁可整包回滚也不静默取一个）。
    version: 48,
    label: 'V6.0 G1：historian_import_batches 补 source_declared_by/source_declared_at + 存量回填',
    statements: [],
    run: (db) => {
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
      const tableExists = (name: string): boolean =>
        !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

      // ⚠ 血的教训（F1）：`PRAGMA table_info(不存在的表)` 返回空数组而非报错——ALTER 前
      // 必须先查 sqlite_master 确认宿主表在（老 fixture 升级链里很多表还没建出来）。
      if (!tableExists('historian_import_batches')) {
        log.info('[v48] 宿主表 historian_import_batches 缺席，跳过来源声明两列（老库升级路径，待建表后由重开补齐）');
      } else {
        // ① 加列（逐列查 table_info 后再加：存量库回退 user_version 重迁时不撞 duplicate column，
        //    成例 v46 的 field_dictionary 9 列）
        const cols = new Set(
          (db.prepare('PRAGMA table_info(historian_import_batches)').all() as Array<{ name: string }>).map(c => c.name)
        );
        if (!cols.has('source_declared_by')) db.exec('ALTER TABLE historian_import_batches ADD COLUMN source_declared_by TEXT');
        if (!cols.has('source_declared_at')) db.exec('ALTER TABLE historian_import_batches ADD COLUMN source_declared_at TEXT');

        // ② 存量回填（仅当血缘表已建出；无血缘表的库没有声明可搬，留空即可）
        if (tableExists('data_lineage_records')) {
          const conflicts = db.prepare(`
            SELECT import_batch_id AS bid, COUNT(DISTINCT source_declared_by) AS n
              FROM data_lineage_records
             WHERE import_batch_id IS NOT NULL AND source_declared_by IS NOT NULL
             GROUP BY import_batch_id
            HAVING n > 1
          `).all() as Array<{ bid: number; n: number }>;
          if (conflicts.length > 0) {
            const sample = conflicts.slice(0, 5).map(c => `#${c.bid}(${c.n} 人)`).join('、');
            throw new MigrationError(
              `[v48] ${conflicts.length} 个导入批次的血缘记录存在互相矛盾的来源声明人（${sample}），` +
              '回执只能记一个声明人，自动取一个等于替人做主，已中止。请先在血缘记录中统一该批次的声明人后重启。'
            );
          }
          db.exec(`
            UPDATE historian_import_batches
               SET source_declared_by = (
                     SELECT l.source_declared_by FROM data_lineage_records l
                      WHERE l.import_batch_id = historian_import_batches.batch_id
                        AND l.source_declared_by IS NOT NULL LIMIT 1),
                   source_declared_at = (
                     SELECT MIN(l.source_declared_at) FROM data_lineage_records l
                      WHERE l.import_batch_id = historian_import_batches.batch_id
                        AND l.source_declared_by IS NOT NULL)
             WHERE source_declared_by IS NULL
               AND EXISTS (SELECT 1 FROM data_lineage_records l
                            WHERE l.import_batch_id = historian_import_batches.batch_id
                              AND l.source_declared_by IS NOT NULL)
          `);
        }

        // 收尾断言
        const after = (db.prepare('PRAGMA table_info(historian_import_batches)').all() as Array<{ name: string }>).map(c => c.name);
        for (const col of ['source_declared_by', 'source_declared_at']) {
          if (!after.includes(col)) throw new MigrationError(`[v48] 列 historian_import_batches.${col} 未建立`);
        }
        if (tableExists('data_lineage_records')) {
          const leftover = (db.prepare(`
            SELECT COUNT(*) AS n FROM historian_import_batches b
             WHERE b.source_declared_by IS NULL
               AND EXISTS (SELECT 1 FROM data_lineage_records l
                            WHERE l.import_batch_id = b.batch_id AND l.source_declared_by IS NOT NULL)
          `).get() as { n: number }).n;
          if (leftover > 0) throw new MigrationError(`[v48] 仍有 ${leftover} 个批次的血缘声明未回填到回执`);
        }
      }

      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) {
        throw new MigrationError(`[v48] 加列后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
      }
      log.info(`[v48] 导入回执来源声明两列就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 F2：H1 的 data_quality_events.batch_id 从自由文本升级为生产批次实体 FK。
    // 存量自由文本不可猜测映射；发现任一未实体化值即整包回滚，交由组装台人工处理。
    version: 49,
    label: 'V6.0 F2：data_quality_events 批次实体化并补 production_batches 外键',
    statements: [],
    run: (db) => {
      const exists = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      for (const name of ['data_quality_events', 'data_quality_assessments', 'field_dictionary', 'production_batches']) {
        if (!exists(name)) throw new MigrationError(`[v49] 前置表 ${name} 缺席，不能升级质量例外批次外键`);
      }
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
      const already = (db.prepare('PRAGMA foreign_key_list(data_quality_events)').all() as Array<{ table: string; from: string }>)
        .some(f => f.table === 'production_batches' && f.from === 'batch_id');
      if (already) return;
      const invalid = db.prepare(`SELECT batch_id,COUNT(*) AS n FROM data_quality_events
        WHERE batch_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM production_batches b WHERE b.id=data_quality_events.batch_id)
        GROUP BY batch_id ORDER BY n DESC, batch_id LIMIT 8`).all() as Array<{ batch_id: string; n: number }>;
      if (invalid.length) throw new MigrationError(`[v49] data_quality_events 存在未实体化的自由文本批次标识：${invalid.map(x => `${x.batch_id}(${x.n})`).join('、')}；请先在批次组装中完成绑定，迁移不会静默清空或猜测映射。`);
      const before = (db.prepare('SELECT COUNT(*) AS n FROM data_quality_events').get() as { n: number }).n;
      // SQLite 每次 schema 变更会重解析所有触发器。M4 的最小旧库可带 audit_logs 的
      // 早期缺列形态，v45 守卫触发器虽已存在却会在重解析时以 OLD 报错，阻断完全无关的
      // 表重建。先原样缓存/摘下两只守卫，重建后仅在 audit_logs 仍具所需列时原样恢复。
      const auditGuards = db.prepare(`SELECT name,sql FROM sqlite_master WHERE type='trigger'
        AND name IN ('trg_audit_logs_append_only_update','trg_audit_logs_append_only_delete')`).all() as Array<{ name: string; sql: string }>;
      for (const guard of auditGuards) db.exec(`DROP TRIGGER IF EXISTS ${guard.name}`);
      // 某些历史最小 fixture 带有与本表无关、但已损坏的 audit 触发器；SQLite 默认
      // ALTER RENAME 会全局重解析它们而使无关的批次 FK 升级失败。此表没有 view/trigger
      // 依赖，故仅在本次 rename 期间启用 legacy 行为，避免重写无关审计对象。
      db.pragma('legacy_alter_table = ON');
      db.exec(`CREATE TABLE _v49_data_quality_events_new (
        id TEXT PRIMARY KEY, assessment_id TEXT, batch_id TEXT, field_code TEXT,
        event_type TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL, raw_value_json TEXT,
        resolved INTEGER NOT NULL DEFAULT 0, resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL,
        FOREIGN KEY (assessment_id) REFERENCES data_quality_assessments(id),
        FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
        FOREIGN KEY (batch_id) REFERENCES production_batches(id)
      )`);
      const cols = 'id,assessment_id,batch_id,field_code,event_type,severity,message,raw_value_json,resolved,resolved_by,resolved_at,created_at';
      db.exec(`INSERT INTO _v49_data_quality_events_new (${cols}) SELECT ${cols} FROM data_quality_events`);
      db.exec('DROP TABLE data_quality_events');
      db.exec('ALTER TABLE _v49_data_quality_events_new RENAME TO data_quality_events');
      db.pragma('legacy_alter_table = OFF');
      db.exec('CREATE INDEX IF NOT EXISTS idx_quality_events_batch ON data_quality_events(batch_id)');
      const auditCols = exists('audit_logs') ? new Set((db.prepare('PRAGMA table_info(audit_logs)').all() as Array<{ name: string }>).map(x => x.name)) : new Set<string>();
      if (auditCols.has('entry_hash')) for (const guard of auditGuards) db.exec(guard.sql);
      const after = (db.prepare('SELECT COUNT(*) AS n FROM data_quality_events').get() as { n: number }).n;
      if (after !== before) throw new MigrationError(`[v49] data_quality_events 重建后行数 ${after} ≠ ${before}`);
      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) throw new MigrationError(`[v49] foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}`);
    },
  },
  {
    // V6.0 K1（Wave 4 地基）：模型资格、正式证据快照与配置变更集的持久化底座。
    // 规格源 = DB 改造清单 §10（资格三表）/ §13（production_evidence_snapshots）+
    // list.md K1（配置变更集表）。资格状态不反写 ml_model_registry.status：注册表仍是
    // 生命周期/Champion 的唯一事实源；engineering_complete 与 evidence_complete 也必须分列，
    // 不允许用一个“已完成”标志掩盖工程验证与生产证据的差别。
    version: 50,
    label: 'V6.0 K1 合包：模型资格 3 表 + 生产证据快照 + 配置变更集',
    statements: [],
    run: (db) => {
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
      const tableExists = (name: string): boolean =>
        !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      for (const parent of ['ml_model_registry', 'analysis_tasks', 'recommendations', 'production_batches']) {
        if (!tableExists(parent)) throw new MigrationError(`[v50] 前置表 ${parent} 缺席，不能建立 K1 资格与证据外键`);
      }

      db.exec(`CREATE TABLE IF NOT EXISTS model_qualifications (
        id TEXT PRIMARY KEY,
        model_registry_id INTEGER NOT NULL,
        qualification_status TEXT NOT NULL CHECK(qualification_status IN ('DEVELOPMENT','VALIDATED','QUALIFIED','SUSPENDED','RETIRED')),
        engineering_complete INTEGER NOT NULL DEFAULT 0 CHECK(engineering_complete IN (0,1)),
        evidence_complete INTEGER NOT NULL DEFAULT 0 CHECK(evidence_complete IN (0,1)),
        training_batch_count INTEGER,
        validation_batch_count INTEGER,
        training_time_start TEXT,
        training_time_end TEXT,
        validation_time_start TEXT,
        validation_time_end TEXT,
        raw_material_domain_json TEXT,
        operating_domain_json TEXT,
        engineering_tolerance_json TEXT,
        validation_metrics_json TEXT,
        ood_metrics_json TEXT,
        shadow_metrics_json TEXT,
        qualified_by TEXT,
        qualified_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_model_qualifications_registry
        ON model_qualifications(model_registry_id, qualification_status, updated_at)`);

      db.exec(`CREATE TABLE IF NOT EXISTS model_validation_runs (
        id TEXT PRIMARY KEY,
        model_registry_id INTEGER NOT NULL,
        validation_type TEXT NOT NULL CHECK(validation_type IN ('TIME_HOLDOUT','BATCH_HOLDOUT','OOD','ENGINEERING_TOLERANCE','SHADOW')),
        dataset_snapshot_id TEXT,
        metrics_json TEXT NOT NULL,
        pass INTEGER NOT NULL CHECK(pass IN (0,1)),
        executed_at TEXT NOT NULL,
        executed_by TEXT,
        FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_model_validation_runs_registry
        ON model_validation_runs(model_registry_id, validation_type, executed_at)`);

      db.exec(`CREATE TABLE IF NOT EXISTS model_deployment_history (
        id TEXT PRIMARY KEY,
        model_registry_id INTEGER NOT NULL,
        previous_model_registry_id INTEGER,
        action TEXT NOT NULL,
        reason TEXT,
        approved_by TEXT,
        executed_at TEXT NOT NULL,
        FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id),
        FOREIGN KEY (previous_model_registry_id) REFERENCES ml_model_registry(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_model_deployment_history_registry
        ON model_deployment_history(model_registry_id, executed_at)`);

      db.exec(`CREATE TABLE IF NOT EXISTS production_evidence_snapshots (
        id TEXT PRIMARY KEY,
        task_id INTEGER NOT NULL,
        recommendation_id INTEGER,
        batch_id TEXT,
        evidence_status TEXT NOT NULL,
        data_grade TEXT,
        model_status TEXT,
        ood_status TEXT,
        rule_status TEXT,
        safety_status TEXT,
        economic_status TEXT,
        evidence_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY (recommendation_id) REFERENCES recommendations(id),
        FOREIGN KEY (batch_id) REFERENCES production_batches(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_task ON production_evidence_snapshots(task_id, created_at)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_batch ON production_evidence_snapshots(batch_id, created_at)`);

      // G3c 的工作流（草稿→影响预览→双人复核→版本化生效）后续由服务层实现；K1 只建
      // 持久化真相：变更集头记录 + 可逐项 diff 的明细。configuration_domain/target_key 保持
      // 通用，避免为规则、极值、分级、账套各造一套平行表。
      db.exec(`CREATE TABLE IF NOT EXISTS configuration_change_sets (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('DRAFT','PENDING_REVIEW','APPROVED','APPLIED','REJECTED','CANCELLED')),
        requires_four_eyes INTEGER NOT NULL DEFAULT 0 CHECK(requires_four_eyes IN (0,1)),
        impact_preview_json TEXT,
        configuration_version INTEGER,
        requested_by TEXT NOT NULL,
        requested_by_user_id INTEGER,
        reviewed_by TEXT,
        reviewed_by_user_id INTEGER,
        reviewed_at TEXT,
        applied_by TEXT,
        applied_by_user_id INTEGER,
        applied_at TEXT,
        review_note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_config_change_sets_status ON configuration_change_sets(status, updated_at)`);
      db.exec(`CREATE TABLE IF NOT EXISTS configuration_change_items (
        id TEXT PRIMARY KEY,
        change_set_id TEXT NOT NULL,
        configuration_domain TEXT NOT NULL CHECK(configuration_domain IN ('RULE','INDUSTRIAL_LIMIT','FIELD_CLASSIFICATION','ECONOMIC_PRICE_BOOK')),
        target_key TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (change_set_id) REFERENCES configuration_change_sets(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_config_change_items_set ON configuration_change_items(change_set_id)`);

      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) throw new MigrationError(`[v50] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
      const required = [
        'model_qualifications', 'model_validation_runs', 'model_deployment_history',
        'production_evidence_snapshots', 'configuration_change_sets', 'configuration_change_items',
      ];
      for (const name of required) {
        if (!tableExists(name)) throw new MigrationError(`[v50] 表 ${name} 未建立`);
      }
      const fk = (table: string, parent: string, from: string): boolean =>
        (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string }>)
          .some(row => row.table === parent && row.from === from);
      if (!fk('model_qualifications', 'ml_model_registry', 'model_registry_id')
        || !fk('production_evidence_snapshots', 'production_batches', 'batch_id')
        || !fk('configuration_change_items', 'configuration_change_sets', 'change_set_id')) {
        throw new MigrationError('[v50] K1 必需外键未建立');
      }
      log.info(`[v50] 模型资格 3 表 + 生产证据快照 + 配置变更集就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 M1：预测—实绩闭环。清单曾标 v49；实际 head 已被 Wave 4 使用，故连续落在 v51。
    version: 51,
    label: 'V6.0 M1：prediction_observations 预测—实绩闭环',
    statements: [],
    run: (db) => {
      const exists = (name: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      for (const table of ['ml_model_registry', 'analysis_tasks', 'production_batches', 'field_dictionary', 'data_lineage_records']) {
        if (!exists(table)) throw new MigrationError(`[v51] 前置表 ${table} 缺失`);
      }
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
      db.exec(`CREATE TABLE IF NOT EXISTS prediction_observations (
        id TEXT PRIMARY KEY,
        model_registry_id INTEGER NOT NULL,
        task_id INTEGER,
        batch_id TEXT,
        target_field_code TEXT NOT NULL,
        predicted_value REAL,
        predicted_lower REAL,
        predicted_upper REAL,
        actual_value REAL,
        actual_unit TEXT,
        actual_lineage_id TEXT,
        error_value REAL,
        error_percent REAL,
        observed_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id),
        FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY (batch_id) REFERENCES production_batches(id),
        FOREIGN KEY (target_field_code) REFERENCES field_dictionary(field_code),
        FOREIGN KEY (actual_lineage_id) REFERENCES data_lineage_records(id),
        CHECK (predicted_lower IS NULL OR predicted_upper IS NULL OR predicted_lower <= predicted_upper)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_prediction_batch ON prediction_observations(batch_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_prediction_model_target ON prediction_observations(model_registry_id,target_field_code,observed_at)');
      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) throw new MigrationError(`[v51] foreign_key_check 从 ${fkBefore} 升至 ${fkAfter}`);
      const fk = (parent: string, from: string): boolean => (db.prepare('PRAGMA foreign_key_list(prediction_observations)').all() as Array<{ table: string; from: string }>).some(x => x.table === parent && x.from === from);
      if (!exists('prediction_observations') || !fk('ml_model_registry', 'model_registry_id') || !fk('production_batches', 'batch_id') || !fk('data_lineage_records', 'actual_lineage_id')) {
        throw new MigrationError('[v51] prediction_observations 结构或外键缺失');
      }
      log.info(`[v51] prediction_observations 已就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    // V6.0 J1：经济运行、逐项明细与批次结果的结构底座。
    // 清单原排 Wave 3 v49，但 v48/v49/v50/v51 已由 G1/F2/K1/M1 连续占用；
    // 本包必须接在实际 head 后，落为 v52。这里只建事实结构，不提前实现 J2/J3 的核算、公式执行或 UI。
    version: 52,
    label: 'V6.0 J1 合包：转换公式 + 经济运行/明细/批次结果',
    statements: [],
    run: (db) => {
      const exists = (name: string): boolean =>
        !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      // econ_price_books 是 legacy 主 schema 的表；M4 的最小历史 fixture 未带它，但本包只建立
      // FK 声明、不会写运行行，且随后主 schema 初始化会补齐。不能因该裁剪夹具阻断全链升级。
      for (const table of ['production_batches', 'analysis_tasks', 'data_lineage_records']) {
        if (!exists(table)) throw new MigrationError(`[v52] 前置表 ${table} 缺失`);
      }
      const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
      db.exec(`CREATE TABLE IF NOT EXISTS conversion_formulas (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        input_schema_json TEXT NOT NULL,
        output_dimension TEXT NOT NULL,
        expression TEXT NOT NULL,
        version INTEGER NOT NULL,
        validation_status TEXT NOT NULL,
        approved_by TEXT,
        approved_at TEXT,
        created_at TEXT NOT NULL
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS economic_calculation_runs (
        id TEXT PRIMARY KEY,
        batch_id TEXT,
        task_id INTEGER NOT NULL,
        calculation_type TEXT NOT NULL CHECK(calculation_type IN ('ACTUAL','ESTIMATED','SCENARIO')),
        price_book_id INTEGER,
        price_book_updated_at TEXT,
        price_snapshot_sha256 TEXT,
        status TEXT NOT NULL,
        raw_cost REAL,
        energy_cost REAL,
        utility_cost REAL,
        product_revenue REAL,
        byproduct_revenue REAL,
        contribution_margin REAL,
        calculation_snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (batch_id) REFERENCES production_batches(id),
        FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY (price_book_id) REFERENCES econ_price_books(id)
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS economic_calculation_lines (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        line_type TEXT NOT NULL,
        item_code TEXT NOT NULL,
        quantity REAL,
        quantity_unit TEXT,
        unit_price REAL,
        price_unit TEXT,
        amount REAL,
        quantity_lineage_id TEXT,
        price_source TEXT,
        formula_id TEXT,
        status TEXT NOT NULL,
        error_code TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES economic_calculation_runs(id),
        FOREIGN KEY (quantity_lineage_id) REFERENCES data_lineage_records(id),
        FOREIGN KEY (formula_id) REFERENCES conversion_formulas(id)
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS batch_economic_results (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        actual_run_id TEXT,
        estimated_run_id TEXT,
        scenario_run_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (batch_id) REFERENCES production_batches(id),
        FOREIGN KEY (actual_run_id) REFERENCES economic_calculation_runs(id),
        FOREIGN KEY (estimated_run_id) REFERENCES economic_calculation_runs(id),
        FOREIGN KEY (scenario_run_id) REFERENCES economic_calculation_runs(id)
      )`);

      const requireColumns = (table: string, expected: string[], knownForwardColumns: string[] = []): void => {
        const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(x => x.name);
        const missing = expected.filter(column => !actual.includes(column));
        const unexpected = actual.filter(column => !expected.includes(column) && !knownForwardColumns.includes(column));
        if (missing.length > 0 || unexpected.length > 0) {
          throw new MigrationError(`[v52] ${table} 既有结构不符合 J1 DDL（实际=${actual.join(',')}）`);
        }
      };
      requireColumns(
        'conversion_formulas',
        ['id', 'name', 'input_schema_json', 'output_dimension', 'expression', 'version', 'validation_status', 'approved_by', 'approved_at', 'created_at'],
        ['created_by_user_id', 'created_by_name', 'ast_sha256', 'output_unit', 'approval_reason']
      );
      requireColumns(
        'economic_calculation_runs',
        ['id', 'batch_id', 'task_id', 'calculation_type', 'price_book_id', 'price_book_updated_at', 'price_snapshot_sha256', 'status', 'raw_cost', 'energy_cost', 'utility_cost', 'product_revenue', 'byproduct_revenue', 'contribution_margin', 'calculation_snapshot_json', 'created_at'],
        [
          // v57 的证据列以及后续 I7 分层列都是合法的向前追加；旧库回退
          // 到 v51/v43 后重迁时，v52 不能把这些已验证的后续列误报成同名漂移。
          'source_evidence_sha256', 'economic_result_layer', 'economic_result_json',
          'economic_result_sha256', 'source_run_id', 'confirmed_by', 'confirmed_at',
        ]
      );
      requireColumns(
        'economic_calculation_lines',
        ['id', 'run_id', 'line_type', 'item_code', 'quantity', 'quantity_unit', 'unit_price', 'price_unit', 'amount', 'quantity_lineage_id', 'price_source', 'formula_id', 'status', 'error_code', 'created_at'],
        ['formula_input_sha256']
      );
      requireColumns('batch_economic_results', ['id', 'batch_id', 'actual_run_id', 'estimated_run_id', 'scenario_run_id', 'created_at', 'updated_at']);
      const hasFk = (table: string, parent: string, from: string): boolean =>
        (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string }>)
          .some(x => x.table === parent && x.from === from);
      if (!hasFk('economic_calculation_runs', 'production_batches', 'batch_id') ||
          !hasFk('economic_calculation_runs', 'analysis_tasks', 'task_id') ||
          !hasFk('economic_calculation_runs', 'econ_price_books', 'price_book_id') ||
          !hasFk('economic_calculation_lines', 'economic_calculation_runs', 'run_id') ||
          !hasFk('economic_calculation_lines', 'data_lineage_records', 'quantity_lineage_id') ||
          !hasFk('economic_calculation_lines', 'conversion_formulas', 'formula_id') ||
          !hasFk('batch_economic_results', 'production_batches', 'batch_id') ||
          !hasFk('batch_economic_results', 'economic_calculation_runs', 'actual_run_id') ||
          !hasFk('batch_economic_results', 'economic_calculation_runs', 'estimated_run_id') ||
          !hasFk('batch_economic_results', 'economic_calculation_runs', 'scenario_run_id')) {
        throw new MigrationError('[v52] J1 经济运行/明细/批次结果外键缺失');
      }
      const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
      if (fkAfter > fkBefore) throw new MigrationError(`[v52] foreign_key_check 从 ${fkBefore} 升至 ${fkAfter}`);
      log.info(`[v52] J1 经济结构已就位（foreign_key_check=${fkAfter}）`);
    },
  },
  {
    version: 53,
    label: 'V6.0 M2 建议兑现五值与副作用证据',
    statements: [],
    run: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS recommendation_effectiveness (
        recommendation_id INTEGER PRIMARY KEY,
        task_id INTEGER NOT NULL,
        before_value REAL,
        recommended_value REAL,
        approved_value REAL,
        executed_value REAL,
        observed_value REAL,
        expected_benefit REAL,
        observed_benefit REAL,
        realization_rate REAL,
        side_effects_json TEXT NOT NULL DEFAULT '[]',
        training_candidate_id INTEGER,
        missing_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        FOREIGN KEY(recommendation_id) REFERENCES recommendations(id),
        FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY(training_candidate_id) REFERENCES model_training_candidates(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_recommendation_effectiveness_task
        ON recommendation_effectiveness(task_id, updated_at DESC)`);
      verifyV53Schema(db);
    },
  },
  {
    version: 54,
    label: 'V6.0 C3a 配对相似批次因果收益归因',
    statements: [],
    run: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS causal_attribution_reports (
        id TEXT PRIMARY KEY,
        task_id INTEGER NOT NULL,
        recommendation_id INTEGER NOT NULL,
        treated_batch_id TEXT NOT NULL,
        control_batch_id TEXT NOT NULL,
        actual_benefit REAL NOT NULL,
        balance_json TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        evidence_sha256 TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK(status IN ('AVAILABLE','UNAVAILABLE')),
        created_at TEXT NOT NULL,
        FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
        FOREIGN KEY(recommendation_id) REFERENCES recommendations(id),
        FOREIGN KEY(treated_batch_id) REFERENCES production_batches(id),
        FOREIGN KEY(control_batch_id) REFERENCES production_batches(id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_causal_attribution_task
        ON causal_attribution_reports(task_id, created_at DESC)`);
      verifyV53Schema(db);
      verifyV54Schema(db);
    },
  },
  {
    version: 55,
    label: 'V6.0 外部审查 B1：批次经济结果引用/账型一致性与最新事实表结构收口',
    statements: [],
    run: migrateV55BatchEconomicIntegrity,
  },
  {
    version: 56,
    label: 'V6.0 外部审查 B2：配置变更集稳定用户归属',
    statements: [],
    run: migrateV56ConfigChangeOwnership,
  },
  {
    version: 57,
    label: 'V6.0 外部审查 B5：经济事实来源、公式审批与追溯证据',
    statements: [],
    run: migrateV57EconomicEvidence,
  },
  {
    version: 58,
    label: '外部审核整改 R-B：用户角色数据库约束',
    statements: [],
    run: migrateV58UserRoleConstraint,
  },
  {
    version: 59,
    label: 'V6.1 B6：版本化来源档案与作用域精确映射',
    statements: [],
    run: migrateV59SourceProfiles,
  },
  {
    version: 60,
    label: 'V6.1 B8：映射版本治理四表（回执冻结、影响审批、安全回灌、例外事实）',
    statements: [],
    run: migrateV60MappingGovernance,
  },
  {
    version: 61,
    label: 'V6.1 B8 修正：导入冻结回执 operator_user_id 放开为可空（身份底线由 operator_name 承担）',
    statements: [],
    run: migrateV61ReceiptOperatorNullable,
  },
  {
    version: 62,
    label: 'V6.1 P8：统一 DCS/LIMS 映射例外可恢复队列与审批状态机',
    statements: [],
    run: migrateV62MappingExceptionWorkflow,
  },
  {
    version: 63,
    label: 'V6.1 R3：统一实体作用域授权与生产批次责任人模型',
    statements: [],
    run: migrateV63ProductionBatchAccess,
  },
  {
    version: 64,
    label: 'V6.1 M5：训练快照、SQLite 样本池与上游失效传播',
    statements: [],
    run: migrateV64MlLineageInvalidation,
  },
  {
    version: 65,
    label: 'V6.1 B5：historian 大批次按时间窗/回执的覆盖索引',
    statements: [],
    run: migrateV65HistorianScaleIndexes,
  },
  {
    version: 66,
    label: 'V6.1 M7：观测与回执解耦（canonical observation + 多来源 + 冲突版本）、按工艺必需稳态键、批次质量聚合',
    statements: [],
    run: migrateV66ObservationDecoupling,
  },
  {
    version: 67,
    label: 'V6.1 M10：analysis_tasks 标准证据时间窗（evidence_window_start/end/source）',
    statements: [],
    run: migrateV67TaskEvidenceWindow,
  },
  {
    version: 68,
    label: 'V6.1 M9：稳态窗特征契约注册表与训练快照/任务特征 schema 哈希',
    statements: [],
    run: migrateV68WindowFeatureSchema,
  },
  {
    version: 69,
    label: 'V6.1 R5：生产批次纠错语义（作废/被取代四列）与批次交付报告实体',
    statements: [],
    run: migrateV69BatchLifecycle,
  },
  {
    version: 70,
    label: 'V6.2 G2：工业字段语义 v1（不可变 semantic_id、量类/基准/角色/映射状态）与追加式语义修订表',
    statements: [],
    run: migrateV70IndustrialSemantics,
  },
  {
    version: 71,
    label: 'V6.2 G3：版本与哈希契约（工件版本登记、依赖 DAG 与失效传播审计）',
    statements: [],
    run: migrateV71ArtifactVersionContract,
  },
  {
    version: 72,
    label: 'V6.2 G4：资源级 ACL、职责分离与服务端证据推导标记',
    statements: [],
    run: migrateV72Governance,
  },
  {
    version: 73,
    label: 'V6.2 I2：正式物料/能量衡算 v2 契约、运行分类与版本证据',
    statements: [],
    run: migrateV73ReconciliationV2,
  },
  {
    version: 74,
    label: 'V6.2 C1：权威生产证据快照 v2、不可变替代链与工件锚',
    statements: [],
    run: migrateV74ProductionEvidenceSnapshotV2,
  },
  {
    version: 75,
    label: 'V6.2 I3：测点安装/量程/标定状态与来源权威/替代顺序',
    statements: [],
    run: migrateV75MeasurementSemantics,
  },
  {
    version: 76,
    label: 'V6.2 I4：稳态/产品/工况必需字段与对齐策略',
    statements: [],
    run: migrateV76SteadyAlignment,
  },
  {
    version: 77,
    label: 'V6.2 C6：携证据决策收据与不可变替代链',
    statements: [],
    run: migrateV77DecisionProof,
  },
  {
    version: 78,
    label: 'V6.2 I6：事件—周期—设备健康证据闭环',
    statements: [],
    run: migrateV78EquipmentHealth,
  },
  {
    version: 79,
    label: 'V6.2 I7：经济分层、结构化动作包与反馈证据',
    statements: [],
    run: migrateV79RecommendationAction,
  },
  {
    version: 80,
    label: 'V6.2 H4：时态因果机理断言与追加式证据修订',
    statements: [],
    run: migrateV80CausalAssertionRevisions,
  },
  {
    version: 81,
    label: 'V6.2 H6：Champion/Challenger 资格决策账',
    statements: [],
    run: migrateV81ChampionDecisions,
  },
  {
    version: 82,
    label: 'V6.2 O2：统一候选信封与准入追加式明细账',
    statements: [],
    run: migrateV82CandidateAdmission,
  },
];

function requireExactColumns(
  db: Database.Database,
  context: string,
  table: string,
  expected: string[]
): void {
  const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(x => x.name);
  if (actual.join('|') !== expected.join('|')) {
    throw new MigrationError(
      `${context} ${table} 结构漂移（实际=${actual.join(',') || '<missing>'}，期望=${expected.join(',')}）`
    );
  }
}

function requireForeignKeys(
  db: Database.Database,
  context: string,
  table: string,
  expected: Array<{ parent: string; from: string }>
): void {
  const actual = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string }>;
  const missing = expected.filter(item => !actual.some(row => row.table === item.parent && row.from === item.from));
  if (missing.length > 0) {
    throw new MigrationError(
      `${context} ${table} 外键缺失：${missing.map(x => `${x.from}->${x.parent}`).join('、')}`
    );
  }
}

function requireIndex(db: Database.Database, context: string, table: string, index: string): void {
  const indexes = db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>;
  if (!indexes.some(row => row.name === index)) {
    throw new MigrationError(`${context} ${table} 索引 ${index} 缺失`);
  }
}

function verifyV53Schema(db: Database.Database): void {
  const context = '[v53]';
  requireExactColumns(db, context, 'recommendation_effectiveness', [
    'recommendation_id', 'task_id', 'before_value', 'recommended_value', 'approved_value',
    'executed_value', 'observed_value', 'expected_benefit', 'observed_benefit',
    'realization_rate', 'side_effects_json', 'training_candidate_id', 'missing_json', 'updated_at',
  ]);
  requireForeignKeys(db, context, 'recommendation_effectiveness', [
    { parent: 'recommendations', from: 'recommendation_id' },
    { parent: 'analysis_tasks', from: 'task_id' },
    { parent: 'model_training_candidates', from: 'training_candidate_id' },
  ]);
  requireIndex(db, context, 'recommendation_effectiveness', 'idx_recommendation_effectiveness_task');
}

function verifyV54Schema(db: Database.Database): void {
  const context = '[v54]';
  requireExactColumns(db, context, 'causal_attribution_reports', [
    'id', 'task_id', 'recommendation_id', 'treated_batch_id', 'control_batch_id',
    'actual_benefit', 'balance_json', 'evidence_json', 'evidence_sha256', 'status', 'created_at',
  ]);
  requireForeignKeys(db, context, 'causal_attribution_reports', [
    { parent: 'analysis_tasks', from: 'task_id' },
    { parent: 'recommendations', from: 'recommendation_id' },
    { parent: 'production_batches', from: 'treated_batch_id' },
    { parent: 'production_batches', from: 'control_batch_id' },
  ]);
  requireIndex(db, context, 'causal_attribution_reports', 'idx_causal_attribution_task');
  const ddl = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='causal_attribution_reports'"
  ).get() as { sql?: string } | undefined)?.sql ?? '';
  const compact = ddl.replace(/\s+/g, '').toUpperCase();
  if (!compact.includes("CHECK(STATUSIN('AVAILABLE','UNAVAILABLE'))")) {
    throw new MigrationError(`${context} causal_attribution_reports.status CHECK 约束缺失`);
  }
}

const BATCH_ECONOMIC_RESULT_TRIGGER_NAMES = [
  'trg_batch_economic_results_run_type_insert',
  'trg_batch_economic_results_run_type_update',
] as const;

function verifyBatchEconomicResultSchema(db: Database.Database, context = '[v55]'): void {
  requireExactColumns(db, context, 'batch_economic_results', [
    'id', 'batch_id', 'actual_run_id', 'estimated_run_id', 'scenario_run_id', 'created_at', 'updated_at',
  ]);
  requireForeignKeys(db, context, 'batch_economic_results', [
    { parent: 'production_batches', from: 'batch_id' },
    { parent: 'economic_calculation_runs', from: 'actual_run_id' },
    { parent: 'economic_calculation_runs', from: 'estimated_run_id' },
    { parent: 'economic_calculation_runs', from: 'scenario_run_id' },
  ]);
  const triggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='batch_economic_results'"
  ).all() as Array<{ name: string }>;
  for (const name of BATCH_ECONOMIC_RESULT_TRIGGER_NAMES) {
    if (!triggers.some(row => row.name === name)) {
      throw new MigrationError(`${context} batch_economic_results 账型触发器 ${name} 缺失`);
    }
  }
}

function migrateV55BatchEconomicIntegrity(db: Database.Database): void {
  verifyV53Schema(db);
  verifyV54Schema(db);
  requireExactColumns(db, '[v55]', 'batch_economic_results', [
    'id', 'batch_id', 'actual_run_id', 'estimated_run_id', 'scenario_run_id', 'created_at', 'updated_at',
  ]);

  const invalid = db.prepare(`
    SELECT ber.id,
      CASE
        WHEN pb.id IS NULL THEN 'batch_id'
        WHEN ber.actual_run_id IS NOT NULL
          AND (ar.id IS NULL OR ar.batch_id <> ber.batch_id OR ar.calculation_type <> 'ACTUAL') THEN 'actual_run_id'
        WHEN ber.estimated_run_id IS NOT NULL
          AND (er.id IS NULL OR er.batch_id <> ber.batch_id OR er.calculation_type <> 'ESTIMATED') THEN 'estimated_run_id'
        WHEN ber.scenario_run_id IS NOT NULL
          AND (sr.id IS NULL OR sr.batch_id <> ber.batch_id OR sr.calculation_type <> 'SCENARIO') THEN 'scenario_run_id'
      END AS bad_field
    FROM batch_economic_results ber
    LEFT JOIN production_batches pb ON pb.id = ber.batch_id
    LEFT JOIN economic_calculation_runs ar ON ar.id = ber.actual_run_id
    LEFT JOIN economic_calculation_runs er ON er.id = ber.estimated_run_id
    LEFT JOIN economic_calculation_runs sr ON sr.id = ber.scenario_run_id
    WHERE pb.id IS NULL
       OR (ber.actual_run_id IS NOT NULL
         AND (ar.id IS NULL OR ar.batch_id <> ber.batch_id OR ar.calculation_type <> 'ACTUAL'))
       OR (ber.estimated_run_id IS NOT NULL
         AND (er.id IS NULL OR er.batch_id <> ber.batch_id OR er.calculation_type <> 'ESTIMATED'))
       OR (ber.scenario_run_id IS NOT NULL
         AND (sr.id IS NULL OR sr.batch_id <> ber.batch_id OR sr.calculation_type <> 'SCENARIO'))
    LIMIT 20
  `).all() as Array<{ id: string; bad_field: string }>;
  if (invalid.length > 0) {
    throw new MigrationError(
      `[v55] batch_economic_results 存在孤儿或串账，迁移已阻断：`
      + invalid.map(row => `${row.id}.${row.bad_field}`).join('、')
    );
  }

  const currentFks = db.prepare('PRAGMA foreign_key_list(batch_economic_results)').all() as Array<{
    table: string; from: string;
  }>;
  const requiredFks = [
    { table: 'production_batches', from: 'batch_id' },
    { table: 'economic_calculation_runs', from: 'actual_run_id' },
    { table: 'economic_calculation_runs', from: 'estimated_run_id' },
    { table: 'economic_calculation_runs', from: 'scenario_run_id' },
  ];
  const needsRebuild = requiredFks.some(
    expected => !currentFks.some(row => row.table === expected.table && row.from === expected.from)
  );

  if (needsRebuild) {
    db.exec(`CREATE TABLE batch_economic_results__v55 (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      actual_run_id TEXT,
      estimated_run_id TEXT,
      scenario_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      FOREIGN KEY (actual_run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (estimated_run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (scenario_run_id) REFERENCES economic_calculation_runs(id)
    )`);
    db.exec(`INSERT INTO batch_economic_results__v55
      (id,batch_id,actual_run_id,estimated_run_id,scenario_run_id,created_at,updated_at)
      SELECT id,batch_id,actual_run_id,estimated_run_id,scenario_run_id,created_at,updated_at
      FROM batch_economic_results`);
    db.exec('DROP TABLE batch_economic_results');
    db.exec('ALTER TABLE batch_economic_results__v55 RENAME TO batch_economic_results');
  }

  const mismatchPredicate = `
    (NEW.actual_run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM economic_calculation_runs r
      WHERE r.id=NEW.actual_run_id AND r.batch_id=NEW.batch_id AND r.calculation_type='ACTUAL'
    ))
    OR (NEW.estimated_run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM economic_calculation_runs r
      WHERE r.id=NEW.estimated_run_id AND r.batch_id=NEW.batch_id AND r.calculation_type='ESTIMATED'
    ))
    OR (NEW.scenario_run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM economic_calculation_runs r
      WHERE r.id=NEW.scenario_run_id AND r.batch_id=NEW.batch_id AND r.calculation_type='SCENARIO'
    ))`;
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_batch_economic_results_run_type_insert
    BEFORE INSERT ON batch_economic_results
    FOR EACH ROW WHEN ${mismatchPredicate}
    BEGIN
      SELECT RAISE(ABORT, 'batch_economic_results run/batch/type mismatch');
    END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_batch_economic_results_run_type_update
    BEFORE UPDATE OF batch_id,actual_run_id,estimated_run_id,scenario_run_id ON batch_economic_results
    FOR EACH ROW WHEN ${mismatchPredicate}
    BEGIN
      SELECT RAISE(ABORT, 'batch_economic_results run/batch/type mismatch');
    END`);
  verifyBatchEconomicResultSchema(db);
}

function migrateV56ConfigChangeOwnership(db: Database.Database): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(configuration_change_sets)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of ['requested_by_user_id', 'reviewed_by_user_id', 'applied_by_user_id']) {
    if (!columns.has(column)) db.exec(`ALTER TABLE configuration_change_sets ADD COLUMN ${column} INTEGER`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_config_change_sets_requester
    ON configuration_change_sets(requested_by_user_id, status, updated_at DESC)`);
  verifyConfigChangeOwnershipSchema(db, '[v56]');
}

function verifyConfigChangeOwnershipSchema(db: Database.Database, context: string): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(configuration_change_sets)').all() as Array<{ name: string }>).map(row => row.name)
  );
  const missing = ['requested_by_user_id', 'reviewed_by_user_id', 'applied_by_user_id']
    .filter(column => !columns.has(column));
  if (missing.length > 0) {
    throw new MigrationError(`${context} configuration_change_sets 稳定身份列缺失：${missing.join('、')}`);
  }
  requireIndex(db, context, 'configuration_change_sets', 'idx_config_change_sets_requester');
}

function migrateV57EconomicEvidence(db: Database.Database): void {
  const addColumnIfMissing = (table: string, column: string, definition: string): void => {
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    );
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };

  addColumnIfMissing('conversion_formulas', 'created_by_user_id', 'INTEGER');
  addColumnIfMissing('conversion_formulas', 'created_by_name', 'TEXT');
  addColumnIfMissing('conversion_formulas', 'ast_sha256', 'TEXT');
  addColumnIfMissing('conversion_formulas', 'output_unit', 'TEXT');
  addColumnIfMissing('conversion_formulas', 'approval_reason', 'TEXT');
  addColumnIfMissing('econ_field_links', 'formula_id', 'TEXT');
  addColumnIfMissing('economic_calculation_lines', 'formula_input_sha256', 'TEXT');
  addColumnIfMissing('economic_calculation_runs', 'source_evidence_sha256', 'TEXT');

  const required: Array<[string, string[]]> = [
    ['conversion_formulas', ['created_by_user_id', 'created_by_name', 'ast_sha256', 'output_unit', 'approval_reason']],
    ['econ_field_links', ['formula_id']],
    ['economic_calculation_lines', ['formula_input_sha256']],
    ['economic_calculation_runs', ['source_evidence_sha256']],
  ];
  for (const [table, expected] of required) {
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    );
    const missing = expected.filter(column => !columns.has(column));
    if (missing.length > 0) {
      throw new MigrationError(`[v57] ${table} 经济证据列缺失：${missing.join('、')}`);
    }
  }
}

const USERS_TABLE_WITH_ROLE_CHECK_SQL = `CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin','operator')),
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
)`;

const USERS_TABLE_WITHOUT_ROLE_CHECK_SQL = `CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'operator',
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
)`;

function verifyV58UserRoleConstraint(db: Database.Database): void {
  const sql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'operator'\s*\)\s*\)/i.test(sql)) {
    throw new MigrationError('[v58] users.role CHECK(admin/operator) 未建立');
  }
  const invalid = Number((db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE role NOT IN ('admin','operator')"
  ).get() as { n: number }).n);
  if (invalid > 0) throw new MigrationError(`[v58] users 仍有 ${invalid} 行非法角色`);
}

function migrateV58UserRoleConstraint(db: Database.Database): void {
  const usersTable = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql?: string } | undefined;
  // M4 的裁剪迁移夹具只保留被测业务表，可能不含认证子系统。真实应用初始化会先建 users；
  // 对此类历史裁剪库保持可升级，不能为了一个不存在的可选表制造空认证表。
  if (!usersTable) return;

  if (/CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'operator'\s*\)\s*\)/i.test(String(usersTable.sql || ''))) {
    verifyV58UserRoleConstraint(db);
    return;
  }

  const invalid = db.prepare(
    "SELECT id, username, role FROM users WHERE role NOT IN ('admin','operator') ORDER BY id LIMIT 10"
  ).all() as Array<{ id: number; username: string; role: string }>;
  if (invalid.length > 0) {
    throw new MigrationError(
      `[v58] users.role 存在非法存量值，拒绝静默改写：${invalid
        .map(row => `${row.id}/${row.username}=${row.role}`)
        .join('、')}`
    );
  }

  const countBefore = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
  db.exec(`
    DROP INDEX IF EXISTS idx_users_username;
    DROP INDEX IF EXISTS idx_users_role;
    ALTER TABLE users RENAME TO _v58_users_legacy;
    ${USERS_TABLE_WITH_ROLE_CHECK_SQL};
    INSERT INTO users (id,username,display_name,password_hash,role,is_active,created_at,last_login_at)
      SELECT id,username,display_name,password_hash,role,is_active,created_at,last_login_at
      FROM _v58_users_legacy;
    DROP TABLE _v58_users_legacy;
    CREATE INDEX idx_users_username ON users(username);
    CREATE INDEX idx_users_role ON users(role);
  `);
  const countAfter = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
  if (countAfter !== countBefore) {
    throw new MigrationError(`[v58] users 重建前后行数不一致：${countBefore} → ${countAfter}`);
  }
  verifyV58UserRoleConstraint(db);
}

/**
 * v58 反向演练脚本：仅移除 role CHECK，完整保留用户行与索引。
 * 供发布前升级/回退演练使用，不由应用启动路径自动执行。
 */
export const V58_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_users_username;
  DROP INDEX IF EXISTS idx_users_role;
  ALTER TABLE users RENAME TO _v58_users_checked;
  ${USERS_TABLE_WITHOUT_ROLE_CHECK_SQL};
  INSERT INTO users (id,username,display_name,password_hash,role,is_active,created_at,last_login_at)
    SELECT id,username,display_name,password_hash,role,is_active,created_at,last_login_at
    FROM _v58_users_checked;
  DROP TABLE _v58_users_checked;
  CREATE INDEX idx_users_username ON users(username);
  CREATE INDEX idx_users_role ON users(role);
`;

function verifyV59SourceProfiles(db: Database.Database): void {
  for (const table of [
    'source_profiles',
    'source_profile_operations',
    'source_profile_mapping_revisions',
    'source_profile_mappings',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`[v59] 来源档案表缺失：${table}`);
    }
  }
  requireIndex(db, '[v59]', 'source_profiles', 'ux_source_profiles_one_approved');
  requireIndex(db, '[v59]', 'source_profiles', 'idx_source_profiles_match');
  requireIndex(db, '[v59]', 'source_profiles', 'idx_source_profiles_source');
  requireIndex(db, '[v59]', 'source_profile_mapping_revisions', 'idx_source_mapping_revisions_status');
  requireIndex(db, '[v59]', 'source_profile_mappings', 'idx_source_mappings_exact');
  requireIndex(db, '[v59]', 'source_profile_mappings', 'idx_source_mappings_legacy_assignment');
  requireExactColumns(db, '[v59]', 'source_profile_operations', [
    'idempotency_key', 'operation', 'request_sha256', 'actor_user_id', 'profile_id',
    'profile_version', 'result_revision', 'result_json', 'created_at',
  ]);
  const sourceMappingColumns = (db.prepare('PRAGMA table_info(source_profile_mappings)').all() as Array<{ name: string }>)
    .map(row => row.name);
  const expectedMappingColumns = [
    'mapping_id', 'profile_id', 'profile_version', 'mapping_revision', 'process_code',
    'raw_tag', 'raw_tag_normalized', 'field_code', 'scale_factor', 'offset_value',
    'source_unit', 'target_unit', 'legacy_mapping_id', 'created_at',
  ];
  // v75 在既有 v59 映射行上追加测量来源政策。v59 自己执行时仍要求旧结构，
  // 迁移后终检则要求完整结构；这样老库能逐包前进，也不会把新列当成漂移。
  const hasMeasurementPolicyColumns = sourceMappingColumns.includes('authority_rank')
    && sourceMappingColumns.includes('substitution_order');
  if (hasMeasurementPolicyColumns) expectedMappingColumns.push('authority_rank', 'substitution_order');
  if (sourceMappingColumns.includes('authority_rank') !== sourceMappingColumns.includes('substitution_order')) {
    throw new MigrationError('[v59] source_profile_mappings 权威/替代列未成对出现');
  }
  requireExactColumns(db, '[v59]', 'source_profile_mappings', expectedMappingColumns);
  requireForeignKeys(db, '[v59]', 'source_profile_mappings', [
    { parent: 'source_profile_mapping_revisions', from: 'profile_id' },
    { parent: 'source_profile_mapping_revisions', from: 'profile_version' },
    { parent: 'source_profile_mapping_revisions', from: 'mapping_revision' },
    { parent: 'process_defs', from: 'process_code' },
    { parent: 'field_dictionary', from: 'field_code' },
    { parent: 'historian_tag_mappings', from: 'legacy_mapping_id' },
  ]);
  const approvedIndex = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name='ux_source_profiles_one_approved'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/UNIQUE[\s\S]+WHERE\s+status\s*=\s*'approved'/i.test(approvedIndex)) {
    throw new MigrationError('[v59] 每个来源档案仅一个 approved 版本的部分唯一索引漂移');
  }
}

function migrateV59SourceProfiles(db: Database.Database): void {
  db.exec(`
    CREATE TABLE source_profiles (
      profile_id TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version>=1),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
      source_system_code TEXT NOT NULL,
      source_system_name TEXT NOT NULL,
      plant_code TEXT,
      unit_code TEXT,
      process_code TEXT NOT NULL,
      equipment_report_id TEXT,
      file_name_regex TEXT NOT NULL,
      sheet_name TEXT,
      adapter_kind TEXT NOT NULL CHECK(adapter_kind IN ('csv','excel','json','lims')),
      layout TEXT NOT NULL CHECK(layout IN ('wide','long','table')),
      header_row INTEGER NOT NULL CHECK(header_row>=1),
      unit_row INTEGER CHECK(unit_row IS NULL OR (unit_row>=1 AND unit_row<>header_row)),
      header_fingerprint_sha256 TEXT CHECK(
        header_fingerprint_sha256 IS NULL
        OR (length(header_fingerprint_sha256)=64 AND header_fingerprint_sha256 NOT GLOB '*[^0-9a-f]*')
      ),
      default_timezone TEXT NOT NULL,
      quality_code_json TEXT NOT NULL DEFAULT '{}',
      unit_convention_json TEXT NOT NULL DEFAULT '{}',
      applicable_scope TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','disabled')),
      current_mapping_revision INTEGER NOT NULL DEFAULT 0 CHECK(current_mapping_revision>=0),
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      approved_by_user_id INTEGER,
      approved_by_name TEXT,
      approved_at TEXT,
      disabled_by_user_id INTEGER,
      disabled_by_name TEXT,
      disabled_at TEXT,
      first_used_at TEXT,
      last_used_at TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0 CHECK(hit_count>=0),
      last_failure_code TEXT,
      last_failure_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(profile_id, version),
      FOREIGN KEY(process_code) REFERENCES process_defs(process_code)
    );
    CREATE UNIQUE INDEX ux_source_profiles_one_approved
      ON source_profiles(profile_id) WHERE status='approved';
    CREATE INDEX idx_source_profiles_match
      ON source_profiles(status, process_code, adapter_kind, layout);
    CREATE INDEX idx_source_profiles_source
      ON source_profiles(source_system_code, plant_code, unit_code, process_code);

    CREATE TABLE source_profile_operations (
      idempotency_key TEXT PRIMARY KEY,
      operation TEXT NOT NULL CHECK(operation IN ('SAVE_DRAFT','PUBLISH','DISABLE','PUBLISH_MAPPING')),
      request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
      actor_user_id INTEGER NOT NULL,
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      result_revision INTEGER NOT NULL CHECK(result_revision>=1),
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version)
    );

    CREATE TABLE source_profile_mapping_revisions (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL CHECK(mapping_revision>=1),
      status TEXT NOT NULL CHECK(status IN ('approved','disabled')),
      snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
      mapping_count INTEGER NOT NULL CHECK(mapping_count>=1),
      approved_by_user_id INTEGER NOT NULL,
      approved_by_name TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(profile_id, profile_version, mapping_revision),
      FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version)
    );
    CREATE INDEX idx_source_mapping_revisions_status
      ON source_profile_mapping_revisions(profile_id, profile_version, status, mapping_revision DESC);

    CREATE TABLE source_profile_mappings (
      mapping_id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      process_code TEXT NOT NULL,
      raw_tag TEXT NOT NULL,
      raw_tag_normalized TEXT NOT NULL,
      field_code TEXT NOT NULL,
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      source_unit TEXT,
      target_unit TEXT,
      legacy_mapping_id INTEGER,
      created_at TEXT NOT NULL,
      UNIQUE(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized),
      FOREIGN KEY(profile_id, profile_version, mapping_revision)
        REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision),
      FOREIGN KEY(process_code) REFERENCES process_defs(process_code),
      FOREIGN KEY(field_code) REFERENCES field_dictionary(field_code),
      FOREIGN KEY(legacy_mapping_id) REFERENCES historian_tag_mappings(id)
    );
    CREATE INDEX idx_source_mappings_exact
      ON source_profile_mappings(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized);
    CREATE INDEX idx_source_mappings_legacy_assignment
      ON source_profile_mappings(legacy_mapping_id) WHERE legacy_mapping_id IS NOT NULL;
  `);
  verifyV59SourceProfiles(db);
}

/** v59 反向演练：仅摘除来源档案底座，不改写既有全局 exact 映射。 */
export const V59_REVERSE_SQL = `
  DROP TABLE IF EXISTS source_profile_mappings;
  DROP TABLE IF EXISTS source_profile_mapping_revisions;
  DROP TABLE IF EXISTS source_profile_operations;
  DROP TABLE IF EXISTS source_profiles;
`;

/**
 * v60 校验：B8 映射治理四表结构锁定。
 *
 * 列定义与 `test/v61-b8-mapping-revision.js` 的 DDL 逐列一致 —— 该 DDL 是
 * `MappingRevisionService` 已通过 TC61-MAPREV-001~009 验证的语义契约。
 * 本迁移刻意不新增 CHECK 约束：服务层未针对更严格的约束验证过，
 * 迁移期凭空加约束会把"未验证的假设"变成运行期写失败。
 */
function verifyV60MappingGovernance(db: Database.Database): void {
  for (const table of [
    'source_mapping_revision_governance',
    'historian_import_mapping_receipts',
    'historian_mapping_backfill_operations',
    'historian_mapping_exceptions',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`[v60] 映射治理表缺失：${table}`);
    }
  }
  requireExactColumns(db, '[v60]', 'source_mapping_revision_governance', [
    'profile_id', 'profile_version', 'mapping_revision', 'base_mapping_revision',
    'governance_origin', 'change_summary', 'approval_reason', 'impact_scope_json',
    'impact_scope_sha256', 'approved_by_user_id', 'approved_by_name', 'approved_at',
  ]);
  requireExactColumns(db, '[v60]', 'historian_import_mapping_receipts', [
    'batch_id', 'idempotency_key', 'request_sha256', 'mapping_scope', 'profile_id',
    'profile_version', 'mapping_revision', 'mapping_snapshot_sha256', 'template_id',
    'template_version', 'mapping_plan_json', 'mapping_plan_sha256', 'auto_apply_count',
    'needs_confirmation_count', 'blocked_count', 'rule_approved_by_user_id',
    'rule_approved_by_name', 'operator_user_id', 'operator_name', 'frozen_at',
  ]);
  // 作用域守恒 CHECK 必须真实存在：它是"每次导入都留下可查询冻结事实"的唯一硬保证。
  const receiptsDdl = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='historian_import_mapping_receipts'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/mapping_scope\s*IN\s*\(\s*'SCOPED'\s*,\s*'LEGACY_UNSCOPED'\s*\)/i.test(receiptsDdl)) {
    throw new MigrationError('[v60] historian_import_mapping_receipts 缺少 mapping_scope 枚举约束');
  }
  if (!/LEGACY_UNSCOPED'[\s\S]*profile_id\s+IS\s+NULL/i.test(receiptsDdl)) {
    throw new MigrationError('[v60] historian_import_mapping_receipts 缺少作用域守恒 CHECK');
  }
  requireExactColumns(db, '[v60]', 'historian_mapping_backfill_operations', [
    'operation_id', 'idempotency_key', 'request_sha256', 'profile_id', 'profile_version',
    'mapping_revision', 'mapping_snapshot_sha256', 'selected_receipt_ids_json',
    'selected_receipts_sha256', 'actor_user_id', 'actor_name', 'result_json',
    'result_sha256', 'completed_at',
  ]);
  requireExactColumns(db, '[v60]', 'historian_mapping_exceptions', [
    'exception_id', 'operation_id', 'import_batch_id', 'unmapped_row_id', 'exception_type',
    'conflict_kind', 'raw_tag', 'raw_tag_normalized', 'field_code', 'sampled_at',
    'candidate_value', 'existing_sample_id', 'existing_value', 'source_unit', 'target_unit',
    'evidence_json', 'evidence_sha256', 'status', 'created_by_user_id', 'created_by_name',
    'created_at',
  ]);
  requireForeignKeys(db, '[v60]', 'source_mapping_revision_governance', [
    { parent: 'source_profile_mapping_revisions', from: 'profile_id' },
    { parent: 'source_profile_mapping_revisions', from: 'profile_version' },
    { parent: 'source_profile_mapping_revisions', from: 'mapping_revision' },
  ]);
  requireForeignKeys(db, '[v60]', 'historian_import_mapping_receipts', [
    { parent: 'historian_import_batches', from: 'batch_id' },
  ]);
  requireForeignKeys(db, '[v60]', 'historian_mapping_exceptions', [
    { parent: 'historian_mapping_backfill_operations', from: 'operation_id' },
  ]);
  requireIndex(db, '[v60]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_revision');
  requireIndex(db, '[v60]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_scope');
  requireIndex(db, '[v60]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_batch');
  requireIndex(db, '[v60]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_status');
  const orphans = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  if (orphans.length > 0) {
    throw new MigrationError(`[v60] 映射治理表建立后 foreign_key_check 命中 ${orphans.length} 条`);
  }
}

/**
 * v60：V6.1 B8 映射版本治理四表。
 *
 * 背景：B8 的 `MappingRevisionService` / `MappingRevisionRepository` 在 v59 期已交付并通过
 * TC61-MAPREV-001~009，但这四张表从未进入迁移链 —— 仓库里
 * `MAPREV_SCHEMA_NOT_READY` 的报错文案本身就写着"v60 映射治理 schema 未就绪"。
 * 结果是专项测试在自建内存库里全绿，真实库里整层治理能力不可用（假绿）。本迁移清偿该欠账。
 *
 * 刻意不加 FK 的两处：
 *  · `historian_mapping_exceptions.unmapped_row_id` —— 回灌成功后暂存行会被删除，
 *    加 FK 会让"保留冲突证据"与"清理已消费暂存行"互相打死；
 *  · `historian_mapping_exceptions.import_batch_id` —— 例外事实需要在回执被撤销后仍可追溯。
 * 两处均与已验证的服务语义一致，不是遗漏。
 */
function migrateV60MappingGovernance(db: Database.Database): void {
  db.exec(`
    CREATE TABLE source_mapping_revision_governance (
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      base_mapping_revision INTEGER NOT NULL,
      governance_origin TEXT NOT NULL,
      change_summary TEXT NOT NULL,
      approval_reason TEXT,
      impact_scope_json TEXT NOT NULL,
      impact_scope_sha256 TEXT NOT NULL,
      approved_by_user_id INTEGER NOT NULL,
      approved_by_name TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      PRIMARY KEY(profile_id, profile_version, mapping_revision),
      FOREIGN KEY(profile_id, profile_version, mapping_revision)
        REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision)
    );

    CREATE TABLE historian_import_mapping_receipts (
      batch_id INTEGER PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      mapping_scope TEXT NOT NULL CHECK(mapping_scope IN ('SCOPED','LEGACY_UNSCOPED')),
      profile_id TEXT,
      profile_version INTEGER,
      mapping_revision INTEGER,
      mapping_snapshot_sha256 TEXT,
      template_id TEXT,
      template_version INTEGER,
      mapping_plan_json TEXT NOT NULL,
      mapping_plan_sha256 TEXT NOT NULL,
      auto_apply_count INTEGER NOT NULL,
      needs_confirmation_count INTEGER NOT NULL,
      blocked_count INTEGER NOT NULL,
      rule_approved_by_user_id INTEGER,
      rule_approved_by_name TEXT,
      operator_user_id INTEGER NOT NULL,
      operator_name TEXT NOT NULL,
      frozen_at TEXT NOT NULL,
      -- 作用域守恒由数据库自己保证，不靠调用方约定：
      -- SCOPED 必须带齐来源档案三元组；LEGACY_UNSCOPED 必须三者皆空。
      CHECK(
        (mapping_scope='SCOPED'
          AND profile_id IS NOT NULL AND profile_version IS NOT NULL AND mapping_revision IS NOT NULL)
        OR
        (mapping_scope='LEGACY_UNSCOPED'
          AND profile_id IS NULL AND profile_version IS NULL AND mapping_revision IS NULL)
      ),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_hist_mapping_receipts_revision
      ON historian_import_mapping_receipts(profile_id, profile_version, mapping_revision);
    CREATE INDEX idx_hist_mapping_receipts_scope
      ON historian_import_mapping_receipts(mapping_scope, frozen_at DESC);

    CREATE TABLE historian_mapping_backfill_operations (
      operation_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      mapping_revision INTEGER NOT NULL,
      mapping_snapshot_sha256 TEXT NOT NULL,
      selected_receipt_ids_json TEXT NOT NULL,
      selected_receipts_sha256 TEXT NOT NULL,
      actor_user_id INTEGER NOT NULL,
      actor_name TEXT NOT NULL,
      result_json TEXT NOT NULL,
      result_sha256 TEXT NOT NULL,
      completed_at TEXT NOT NULL
    );

    CREATE TABLE historian_mapping_exceptions (
      exception_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL,
      import_batch_id INTEGER NOT NULL,
      unmapped_row_id INTEGER NOT NULL,
      exception_type TEXT NOT NULL,
      conflict_kind TEXT NOT NULL,
      raw_tag TEXT NOT NULL,
      raw_tag_normalized TEXT NOT NULL,
      field_code TEXT,
      sampled_at TEXT NOT NULL,
      candidate_value REAL NOT NULL,
      existing_sample_id INTEGER,
      existing_value REAL,
      source_unit TEXT,
      target_unit TEXT,
      evidence_json TEXT NOT NULL,
      evidence_sha256 TEXT NOT NULL,
      status TEXT NOT NULL,
      created_by_user_id INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(operation_id, unmapped_row_id, exception_type, conflict_kind),
      FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
        DEFERRABLE INITIALLY DEFERRED
    );
    CREATE INDEX idx_hist_mapping_exceptions_batch
      ON historian_mapping_exceptions(import_batch_id, exception_type, status);
    CREATE INDEX idx_hist_mapping_exceptions_status
      ON historian_mapping_exceptions(status, created_at DESC);
  `);
  verifyV60MappingGovernance(db);
}

/** v60 反向演练：按 子表→父表 序摘除映射治理四表，不触碰 v59 来源档案底座。 */
export const V60_REVERSE_SQL = `
  DROP TABLE IF EXISTS historian_mapping_exceptions;
  DROP TABLE IF EXISTS historian_mapping_backfill_operations;
  DROP TABLE IF EXISTS historian_import_mapping_receipts;
  DROP TABLE IF EXISTS source_mapping_revision_governance;
`;

/**
 * v61：把 `historian_import_mapping_receipts.operator_user_id` 放开为可空。
 *
 * 为什么必须改：v60 把该列定为 `NOT NULL`，而 B8 接线又让 `importFile()` 无条件冻结，
 * 于是"导入必须先有登录用户主键"成了硬前置。本仓一直以 `operator_name` 追踪导入人
 * （`data_lineage_records.creator_user_id` 同样可空，注释明写"IPC 层从 currentUser 注入"），
 * v60 凭空把它升为必填，直接打穿 10 余项早于 B8 的核心导入回归，
 * 连真实界面导入也会当场抛错（`ipc/historian.ts` 从未透传用户 id）。
 * 身份仍然可追溯：`operator_name` 保持 NOT NULL，IPC 层注入真实 userId，
 * 服务层直连调用（脚本/回归）记 NULL，不再用 0 / -1 这类含义不明的哨兵冒充用户。
 *
 * 为什么用 DROP + CREATE 而不是建表重建法搬数据：该表由 v60 引入，尚未有任何
 * 生产写入。但"我认为它是空的"不能作为删表依据 —— 因此先断言 `COUNT(*)=0`，
 * 非空即 loud 失败，绝不静默丢数据。
 */
function verifyV61ReceiptOperatorNullable(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info(historian_import_mapping_receipts)")
    .all() as Array<{ name: string; notnull: number }>;
  const operator = cols.find(c => c.name === 'operator_user_id');
  if (!operator) {
    throw new MigrationError('[v61] historian_import_mapping_receipts 缺少 operator_user_id 列');
  }
  if (operator.notnull !== 0) {
    throw new MigrationError('[v61] operator_user_id 仍为 NOT NULL，放开失败');
  }
  const name = cols.find(c => c.name === 'operator_name');
  if (!name || name.notnull !== 1) {
    throw new MigrationError('[v61] operator_name 必须保持 NOT NULL（身份可追溯的底线）');
  }
  requireExactColumns(db, '[v61]', 'historian_import_mapping_receipts', [
    'batch_id', 'idempotency_key', 'request_sha256', 'mapping_scope', 'profile_id',
    'profile_version', 'mapping_revision', 'mapping_snapshot_sha256', 'template_id',
    'template_version', 'mapping_plan_json', 'mapping_plan_sha256', 'auto_apply_count',
    'needs_confirmation_count', 'blocked_count', 'rule_approved_by_user_id',
    'rule_approved_by_name', 'operator_user_id', 'operator_name', 'frozen_at',
  ]);
  requireIndex(db, '[v61]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_revision');
  requireIndex(db, '[v61]', 'historian_import_mapping_receipts', 'idx_hist_mapping_receipts_scope');
  requireForeignKeys(db, '[v61]', 'historian_import_mapping_receipts', [
    { parent: 'historian_import_batches', from: 'batch_id' },
  ]);
  const ddl = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='historian_import_mapping_receipts'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/mapping_scope\s*IN\s*\(\s*'SCOPED'\s*,\s*'LEGACY_UNSCOPED'\s*\)/i.test(ddl)) {
    throw new MigrationError('[v61] 重建后丢失 mapping_scope 枚举约束');
  }
  if (!/LEGACY_UNSCOPED'[\s\S]*profile_id\s+IS\s+NULL/i.test(ddl)) {
    throw new MigrationError('[v61] 重建后丢失作用域守恒 CHECK');
  }
  const orphans = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  if (orphans.length > 0) {
    throw new MigrationError(`[v61] 重建后 foreign_key_check 命中 ${orphans.length} 条`);
  }
}

function migrateV61ReceiptOperatorNullable(db: Database.Database): void {
  const existing = db.prepare(
    'SELECT COUNT(*) AS n FROM historian_import_mapping_receipts'
  ).get() as { n: number };
  if (existing.n > 0) {
    throw new MigrationError(
      `[v61] historian_import_mapping_receipts 已有 ${existing.n} 行冻结事实，` +
      '不得用 DROP + CREATE 重建；需改用建表重建法搬运后再放开约束'
    );
  }
  db.exec(`
    DROP INDEX IF EXISTS idx_hist_mapping_receipts_revision;
    DROP INDEX IF EXISTS idx_hist_mapping_receipts_scope;
    DROP TABLE historian_import_mapping_receipts;

    CREATE TABLE historian_import_mapping_receipts (
      batch_id INTEGER PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_sha256 TEXT NOT NULL,
      mapping_scope TEXT NOT NULL CHECK(mapping_scope IN ('SCOPED','LEGACY_UNSCOPED')),
      profile_id TEXT,
      profile_version INTEGER,
      mapping_revision INTEGER,
      mapping_snapshot_sha256 TEXT,
      template_id TEXT,
      template_version INTEGER,
      mapping_plan_json TEXT NOT NULL,
      mapping_plan_sha256 TEXT NOT NULL,
      auto_apply_count INTEGER NOT NULL,
      needs_confirmation_count INTEGER NOT NULL,
      blocked_count INTEGER NOT NULL,
      rule_approved_by_user_id INTEGER,
      rule_approved_by_name TEXT,
      -- v61：可空。身份底线由 operator_name 承担；IPC 层注入真实 userId。
      operator_user_id INTEGER,
      operator_name TEXT NOT NULL,
      frozen_at TEXT NOT NULL,
      CHECK(
        (mapping_scope='SCOPED'
          AND profile_id IS NOT NULL AND profile_version IS NOT NULL AND mapping_revision IS NOT NULL)
        OR
        (mapping_scope='LEGACY_UNSCOPED'
          AND profile_id IS NULL AND profile_version IS NULL AND mapping_revision IS NULL)
      ),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_hist_mapping_receipts_revision
      ON historian_import_mapping_receipts(profile_id, profile_version, mapping_revision);
    CREATE INDEX idx_hist_mapping_receipts_scope
      ON historian_import_mapping_receipts(mapping_scope, frozen_at DESC);
  `);
  verifyV61ReceiptOperatorNullable(db);
}

/** v61 反向演练：把回执表还原成 v60 的 `operator_user_id NOT NULL` 形态（同样要求空表）。 */
export const V61_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_hist_mapping_receipts_revision;
  DROP INDEX IF EXISTS idx_hist_mapping_receipts_scope;
  DROP TABLE IF EXISTS historian_import_mapping_receipts;
  CREATE TABLE historian_import_mapping_receipts (
    batch_id INTEGER PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_sha256 TEXT NOT NULL,
    mapping_scope TEXT NOT NULL CHECK(mapping_scope IN ('SCOPED','LEGACY_UNSCOPED')),
    profile_id TEXT,
    profile_version INTEGER,
    mapping_revision INTEGER,
    mapping_snapshot_sha256 TEXT,
    template_id TEXT,
    template_version INTEGER,
    mapping_plan_json TEXT NOT NULL,
    mapping_plan_sha256 TEXT NOT NULL,
    auto_apply_count INTEGER NOT NULL,
    needs_confirmation_count INTEGER NOT NULL,
    blocked_count INTEGER NOT NULL,
    rule_approved_by_user_id INTEGER,
    rule_approved_by_name TEXT,
    operator_user_id INTEGER NOT NULL,
    operator_name TEXT NOT NULL,
    frozen_at TEXT NOT NULL,
    CHECK(
      (mapping_scope='SCOPED'
        AND profile_id IS NOT NULL AND profile_version IS NOT NULL AND mapping_revision IS NOT NULL)
      OR
      (mapping_scope='LEGACY_UNSCOPED'
        AND profile_id IS NULL AND profile_version IS NULL AND mapping_revision IS NULL)
    ),
    FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
  );
  CREATE INDEX idx_hist_mapping_receipts_revision
    ON historian_import_mapping_receipts(profile_id, profile_version, mapping_revision);
  CREATE INDEX idx_hist_mapping_receipts_scope
    ON historian_import_mapping_receipts(mapping_scope, frozen_at DESC);
`;

const V62_EXCEPTION_TYPES = [
  'UNMAPPED_TAG',
  'AMBIGUOUS_MATCH',
  'UNIT_CONFLICT',
  'PROCESS_CONFLICT',
  'UNBOUND_FIELD',
  'TEMPLATE_DRIFT',
  'DUPLICATE_CONFLICT',
] as const;

const V62_EXCEPTION_STATUSES = [
  'OPEN',
  'ASSIGNED',
  'PENDING_APPROVAL',
  'RESOLVED',
  'REJECTED',
] as const;

const V62_EXCEPTION_COLUMNS = [
  'exception_id', 'fingerprint_sha256', 'operation_id', 'import_batch_id', 'unmapped_row_id',
  'source_kind', 'profile_id', 'profile_version', 'process_code', 'exception_type',
  'conflict_kind', 'raw_tag', 'raw_tag_normalized', 'field_code', 'sampled_at',
  'candidate_value', 'existing_sample_id', 'existing_value', 'source_unit', 'target_unit',
  'candidates_json', 'proposed_rule_json', 'evidence_json', 'evidence_sha256', 'status',
  'assigned_to_user_id', 'assigned_to_name', 'resolution_note', 'published_mapping_revision',
  'row_revision', 'created_by_user_id', 'created_by_name', 'created_at', 'updated_at', 'resolved_at',
] as const;

function v62ExceptionTableSql(tableName: string): string {
  return `CREATE TABLE ${tableName} (
    exception_id TEXT PRIMARY KEY,
    fingerprint_sha256 TEXT NOT NULL UNIQUE,
    operation_id TEXT,
    import_batch_id INTEGER,
    unmapped_row_id INTEGER,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('BACKFILL','DCS','LIMS')),
    profile_id TEXT,
    profile_version INTEGER,
    process_code TEXT,
    exception_type TEXT NOT NULL CHECK(exception_type IN (
      'UNMAPPED_TAG','AMBIGUOUS_MATCH','UNIT_CONFLICT','PROCESS_CONFLICT',
      'UNBOUND_FIELD','TEMPLATE_DRIFT','DUPLICATE_CONFLICT'
    )),
    conflict_kind TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT,
    sampled_at TEXT,
    candidate_value REAL,
    existing_sample_id INTEGER,
    existing_value REAL,
    source_unit TEXT,
    target_unit TEXT,
    candidates_json TEXT NOT NULL DEFAULT '[]'
      CHECK(json_valid(candidates_json) AND json_type(candidates_json)='array'),
    proposed_rule_json TEXT
      CHECK(proposed_rule_json IS NULL OR json_valid(proposed_rule_json)),
    evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
    evidence_sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN (
      'OPEN','ASSIGNED','PENDING_APPROVAL','RESOLVED','REJECTED'
    )),
    assigned_to_user_id INTEGER,
    assigned_to_name TEXT,
    resolution_note TEXT,
    published_mapping_revision INTEGER,
    row_revision INTEGER NOT NULL DEFAULT 1 CHECK(row_revision >= 1),
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT,
    CHECK(
      (source_kind='BACKFILL'
        AND operation_id IS NOT NULL AND import_batch_id IS NOT NULL AND unmapped_row_id IS NOT NULL)
      OR
      (source_kind='DCS'
        AND operation_id IS NULL AND import_batch_id IS NOT NULL)
      OR
      (source_kind='LIMS' AND operation_id IS NULL)
    ),
    CHECK((profile_id IS NULL AND profile_version IS NULL)
      OR (profile_id IS NOT NULL AND profile_version IS NOT NULL)),
    CHECK((assigned_to_user_id IS NULL AND assigned_to_name IS NULL)
      OR (assigned_to_user_id IS NOT NULL AND assigned_to_name IS NOT NULL)),
    CHECK(status!='PENDING_APPROVAL' OR proposed_rule_json IS NOT NULL),
    CHECK(status NOT IN ('RESOLVED','REJECTED') OR
      (resolution_note IS NOT NULL AND length(trim(resolution_note)) > 0 AND resolved_at IS NOT NULL)),
    CHECK(published_mapping_revision IS NULL OR
      (status='RESOLVED' AND profile_id IS NOT NULL AND profile_version IS NOT NULL)),
    FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
      DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(profile_id, profile_version) REFERENCES source_profiles(profile_id, version),
    FOREIGN KEY(profile_id, profile_version, published_mapping_revision)
      REFERENCES source_profile_mapping_revisions(profile_id, profile_version, mapping_revision)
  )`;
}

function verifyV62MappingExceptionWorkflow(db: Database.Database): void {
  requireExactColumns(db, '[v62]', 'historian_mapping_exceptions', [...V62_EXCEPTION_COLUMNS]);
  requireForeignKeys(db, '[v62]', 'historian_mapping_exceptions', [
    { parent: 'historian_mapping_backfill_operations', from: 'operation_id' },
    { parent: 'source_profiles', from: 'profile_id' },
    { parent: 'source_profile_mapping_revisions', from: 'published_mapping_revision' },
  ]);
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_batch');
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_status');
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_assignee');
  requireIndex(db, '[v62]', 'historian_mapping_exceptions', 'idx_hist_mapping_exceptions_profile');
  const ddl = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='historian_mapping_exceptions'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  for (const value of [...V62_EXCEPTION_TYPES, ...V62_EXCEPTION_STATUSES, 'BACKFILL', 'DCS', 'LIMS']) {
    if (!ddl.includes(`'${value}'`)) {
      throw new MigrationError(`[v62] historian_mapping_exceptions 缺少枚举约束 ${value}`);
    }
  }
  if (!/source_kind='BACKFILL'[\s\S]*operation_id IS NOT NULL[\s\S]*unmapped_row_id IS NOT NULL/i.test(ddl)) {
    throw new MigrationError('[v62] BACKFILL 来源未保持 operation/unmapped 成对引用约束');
  }
  const invalidJson = (db.prepare(`SELECT COUNT(*) AS n FROM historian_mapping_exceptions
    WHERE json_valid(evidence_json)=0 OR json_valid(candidates_json)=0
      OR json_type(candidates_json)!='array'
      OR (proposed_rule_json IS NOT NULL AND json_valid(proposed_rule_json)=0)`).get() as { n: number }).n;
  if (invalidJson > 0) {
    throw new MigrationError(`[v62] 映射例外存在 ${invalidJson} 行非法 JSON`);
  }
  const orphans = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
  if (orphans.length > 0) {
    throw new MigrationError(`[v62] 重建后 foreign_key_check 命中 ${orphans.length} 条`);
  }
}

function migrateV62MappingExceptionWorkflow(db: Database.Database): void {
  requireExactColumns(db, '[v62 preflight]', 'historian_mapping_exceptions', [
    'exception_id', 'operation_id', 'import_batch_id', 'unmapped_row_id', 'exception_type',
    'conflict_kind', 'raw_tag', 'raw_tag_normalized', 'field_code', 'sampled_at',
    'candidate_value', 'existing_sample_id', 'existing_value', 'source_unit', 'target_unit',
    'evidence_json', 'evidence_sha256', 'status', 'created_by_user_id', 'created_by_name',
    'created_at',
  ]);
  requireForeignKeys(db, '[v62 preflight]', 'historian_mapping_exceptions', [
    { parent: 'historian_mapping_backfill_operations', from: 'operation_id' },
  ]);
  const rows = db.prepare('SELECT * FROM historian_mapping_exceptions ORDER BY exception_id').all() as Array<{
    exception_id: string;
    operation_id: string;
    import_batch_id: number;
    unmapped_row_id: number;
    exception_type: string;
    conflict_kind: string;
    raw_tag: string;
    raw_tag_normalized: string;
    field_code: string | null;
    sampled_at: string;
    candidate_value: number;
    existing_sample_id: number | null;
    existing_value: number | null;
    source_unit: string | null;
    target_unit: string | null;
    evidence_json: string;
    evidence_sha256: string;
    status: string;
    created_by_user_id: number;
    created_by_name: string;
    created_at: string;
  }>;
  for (const row of rows) {
    if (!V62_EXCEPTION_TYPES.includes(row.exception_type as typeof V62_EXCEPTION_TYPES[number])) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 类型非法：${row.exception_type}`);
    }
    if (row.status !== 'OPEN') {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 状态无法无损迁移：${row.status}`);
    }
    let evidence: unknown;
    try {
      evidence = JSON.parse(row.evidence_json);
    } catch {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} evidence_json 已损坏`);
    }
    const actualHash = createHash('sha256').update(row.evidence_json, 'utf8').digest('hex');
    if (actualHash !== row.evidence_sha256) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} evidence hash 校验失败`);
    }
    if (!evidence || typeof evidence !== 'object') {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} evidence 必须是对象`);
    }
  }

  db.exec(`
    DROP INDEX IF EXISTS idx_hist_mapping_exceptions_batch;
    DROP INDEX IF EXISTS idx_hist_mapping_exceptions_status;
    ALTER TABLE historian_mapping_exceptions RENAME TO _v62_historian_mapping_exceptions_old;
    ${v62ExceptionTableSql('historian_mapping_exceptions')};
  `);
  const operation = db.prepare(`SELECT profile_id, profile_version
    FROM historian_mapping_backfill_operations WHERE operation_id=?`);
  const profile = db.prepare(`SELECT process_code FROM source_profiles
    WHERE profile_id=? AND version=?`);
  const insert = db.prepare(`INSERT INTO historian_mapping_exceptions (
    exception_id,fingerprint_sha256,operation_id,import_batch_id,unmapped_row_id,source_kind,
    profile_id,profile_version,process_code,exception_type,conflict_kind,raw_tag,
    raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,existing_value,
    source_unit,target_unit,candidates_json,proposed_rule_json,evidence_json,evidence_sha256,status,
    assigned_to_user_id,assigned_to_name,resolution_note,published_mapping_revision,row_revision,
    created_by_user_id,created_by_name,created_at,updated_at,resolved_at
  ) VALUES (?,?,?,?,?,'BACKFILL',?,?,?,?,?,?,?,?,?,?,?,?,?,?,'[]',NULL,?,?,'OPEN',
    NULL,NULL,NULL,NULL,1,?,?,?,?,NULL)`);
  for (const row of rows) {
    const op = operation.get(row.operation_id) as {
      profile_id: string;
      profile_version: number;
    } | undefined;
    if (!op) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 的 backfill operation 不存在`);
    }
    const profileRow = profile.get(op.profile_id, op.profile_version) as {
      process_code: string;
    } | undefined;
    if (!profileRow) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 的来源档案不存在`);
    }
    const fingerprint = createHash('sha256')
      .update(`BACKFILL\u0000${row.exception_id}\u0000${row.evidence_sha256}`, 'utf8')
      .digest('hex');
    insert.run(
      row.exception_id,
      fingerprint,
      row.operation_id,
      row.import_batch_id,
      row.unmapped_row_id,
      op.profile_id,
      op.profile_version,
      profileRow.process_code,
      row.exception_type,
      row.conflict_kind,
      row.raw_tag,
      row.raw_tag_normalized,
      row.field_code,
      row.sampled_at,
      row.candidate_value,
      row.existing_sample_id,
      row.existing_value,
      row.source_unit,
      row.target_unit,
      row.evidence_json,
      row.evidence_sha256,
      row.created_by_user_id,
      row.created_by_name,
      row.created_at,
      row.created_at,
    );
  }
  db.exec(`
    DROP TABLE _v62_historian_mapping_exceptions_old;
    CREATE INDEX idx_hist_mapping_exceptions_batch
      ON historian_mapping_exceptions(import_batch_id, status, exception_type);
    CREATE INDEX idx_hist_mapping_exceptions_status
      ON historian_mapping_exceptions(status, updated_at DESC);
    CREATE INDEX idx_hist_mapping_exceptions_assignee
      ON historian_mapping_exceptions(assigned_to_user_id, status, updated_at DESC);
    CREATE INDEX idx_hist_mapping_exceptions_profile
      ON historian_mapping_exceptions(profile_id, profile_version, status, updated_at DESC);
  `);
  const migrated = db.prepare('SELECT exception_id,evidence_json,evidence_sha256 FROM historian_mapping_exceptions')
    .all() as Array<{ exception_id: string; evidence_json: string; evidence_sha256: string }>;
  if (migrated.length !== rows.length) {
    throw new MigrationError(`[v62] 例外重建行数不一致（before=${rows.length}, after=${migrated.length}）`);
  }
  for (const row of rows) {
    const after = migrated.find(item => item.exception_id === row.exception_id);
    if (!after || after.evidence_json !== row.evidence_json || after.evidence_sha256 !== row.evidence_sha256) {
      throw new MigrationError(`[v62] 存量例外 ${row.exception_id} 的 evidence/hash 未原样保留`);
    }
  }
  verifyV62MappingExceptionWorkflow(db);
}

/**
 * v62 反向演练只允许没有产生 P8 工作流事实时回到 v61。任何 DCS/LIMS 例外、
 * 指派、候选、拟议规则或终态都属于生产事实，反向脚本 loud fail，绝不静默丢弃。
 */
export const V62_REVERSE_SQL = `
  CREATE TEMP TABLE _v62_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v62_reverse_guard_check BEFORE INSERT ON _v62_reverse_guard
  WHEN EXISTS (
    SELECT 1 FROM historian_mapping_exceptions
    WHERE source_kind!='BACKFILL'
       OR status!='OPEN'
       OR candidates_json!='[]'
       OR proposed_rule_json IS NOT NULL
       OR assigned_to_user_id IS NOT NULL
       OR assigned_to_name IS NOT NULL
       OR resolution_note IS NOT NULL
       OR published_mapping_revision IS NOT NULL
       OR row_revision!=1
       OR updated_at!=created_at
       OR resolved_at IS NOT NULL
  )
  BEGIN
    SELECT RAISE(ABORT, 'v62 reverse blocked: P8 workflow facts exist');
  END;
  INSERT INTO _v62_reverse_guard(id) VALUES (1);
  DROP TRIGGER _v62_reverse_guard_check;
  DROP TABLE _v62_reverse_guard;

  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_batch;
  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_status;
  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_assignee;
  DROP INDEX IF EXISTS idx_hist_mapping_exceptions_profile;
  ALTER TABLE historian_mapping_exceptions RENAME TO _v62_historian_mapping_exceptions_new;
  CREATE TABLE historian_mapping_exceptions (
    exception_id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL,
    import_batch_id INTEGER NOT NULL,
    unmapped_row_id INTEGER NOT NULL,
    exception_type TEXT NOT NULL,
    conflict_kind TEXT NOT NULL,
    raw_tag TEXT NOT NULL,
    raw_tag_normalized TEXT NOT NULL,
    field_code TEXT,
    sampled_at TEXT NOT NULL,
    candidate_value REAL NOT NULL,
    existing_sample_id INTEGER,
    existing_value REAL,
    source_unit TEXT,
    target_unit TEXT,
    evidence_json TEXT NOT NULL,
    evidence_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    created_by_user_id INTEGER NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(operation_id, unmapped_row_id, exception_type, conflict_kind),
    FOREIGN KEY(operation_id) REFERENCES historian_mapping_backfill_operations(operation_id)
      DEFERRABLE INITIALLY DEFERRED
  );
  INSERT INTO historian_mapping_exceptions (
    exception_id,operation_id,import_batch_id,unmapped_row_id,exception_type,conflict_kind,
    raw_tag,raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,
    existing_value,source_unit,target_unit,evidence_json,evidence_sha256,status,
    created_by_user_id,created_by_name,created_at
  )
  SELECT exception_id,operation_id,import_batch_id,unmapped_row_id,exception_type,conflict_kind,
    raw_tag,raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,
    existing_value,source_unit,target_unit,evidence_json,evidence_sha256,status,
    created_by_user_id,created_by_name,created_at
  FROM _v62_historian_mapping_exceptions_new;
  DROP TABLE _v62_historian_mapping_exceptions_new;
  CREATE INDEX idx_hist_mapping_exceptions_batch
    ON historian_mapping_exceptions(import_batch_id, exception_type, status);
  CREATE INDEX idx_hist_mapping_exceptions_status
    ON historian_mapping_exceptions(status, created_at DESC);
`;

const V63_SCOPE_COLUMNS = [
  'scope_id', 'user_id', 'plant_code', 'unit_code', 'process_code',
  'granted_by_user_id', 'created_at',
] as const;

function verifyV63ProductionBatchAccess(db: Database.Database): void {
  requireExactColumns(db, '[v63]', 'user_access_scopes', [...V63_SCOPE_COLUMNS]);
  requireForeignKeys(db, '[v63]', 'user_access_scopes', [
    { parent: 'users', from: 'user_id' },
    { parent: 'users', from: 'granted_by_user_id' },
  ]);
  for (const [table, required] of [
    ['production_batches', ['plant_code', 'unit_code', 'created_by_user_id']],
    ['analysis_tasks', ['responsible_user_id', 'executor_user_id']],
  ] as const) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map(column => column.name);
    for (const name of required) {
      if (!columns.includes(name)) throw new MigrationError(`[v63] ${table} 缺少 ${name}`);
    }
  }
  for (const [table, index] of [
    ['user_access_scopes', 'ux_user_access_scopes_normalized'],
    ['user_access_scopes', 'idx_user_access_scopes_lookup'],
    ['production_batches', 'idx_production_batches_scope'],
    ['analysis_tasks', 'idx_analysis_tasks_responsibility'],
    ['analysis_tasks', 'idx_analysis_tasks_executor'],
  ] as const) requireIndex(db, '[v63]', table, index);

  const scopeSql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='user_access_scopes'",
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/plant_code\s+IS\s+NOT\s+NULL[\s\S]*unit_code\s+IS\s+NOT\s+NULL[\s\S]*process_code\s+IS\s+NOT\s+NULL/i.test(scopeSql)) {
    throw new MigrationError('[v63] user_access_scopes 缺少非空作用域 CHECK');
  }
  const usersTableExists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get(),
  );
  // M4 的 clean-v1 / missing-index-v2 是刻意裁剪到最小结构的迁移夹具，不含 users，
  // 但 SQLite 仍允许保留指向未来父表的 FK DDL。真实应用库始终有 users；只有父表实际
  // 存在时才执行孤儿扫描，避免把“夹具未建父表”误判成授权事实损坏。
  if (usersTableExists) {
    const invalidUsers = Number((db.prepare(`SELECT COUNT(*) AS n FROM user_access_scopes s
      LEFT JOIN users u ON u.id=s.user_id
      LEFT JOIN users g ON g.id=s.granted_by_user_id
      WHERE u.id IS NULL OR g.id IS NULL`).get() as { n: number }).n);
    if (invalidUsers > 0) throw new MigrationError(`[v63] user_access_scopes 存在 ${invalidUsers} 条孤儿授权`);
  }
}

function migrateV63ProductionBatchAccess(db: Database.Database): void {
  for (const [table, forbidden] of [
    ['production_batches', ['plant_code', 'unit_code', 'created_by_user_id']],
    ['analysis_tasks', ['responsible_user_id', 'executor_user_id']],
  ] as const) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map(column => column.name);
    const overlap = forbidden.filter(name => columns.includes(name));
    if (overlap.length > 0 && overlap.length < forbidden.length) {
      throw new MigrationError(`[v63] ${table} 出现未登记的部分迁移列：${overlap.join(',')}`);
    }
  }
  let scopeTableExists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_access_scopes'").get(),
  );
  if (scopeTableExists) {
    // 老迁移专项会把 user_version 人工回拨后重跑后续链。若父表曾被旧包重建，
    // SQLite 可能把空授权表的 FK 改写到临时旧表名。仅在零授权事实时允许重建
    // 为正式 DDL；已有事实时 loud fail，不能靠重建掩盖授权关系风险。
    requireExactColumns(db, '[v63 preflight]', 'user_access_scopes', [...V63_SCOPE_COLUMNS]);
    const scopeForeignKeys = (
      db.prepare('PRAGMA foreign_key_list(user_access_scopes)').all()
    ) as Array<{ table: string; from: string }>;
    const hasFormalForeignKeys = [
      { table: 'users', from: 'user_id' },
      { table: 'users', from: 'granted_by_user_id' },
    ].every(expected => scopeForeignKeys.some(actual =>
      actual.table === expected.table && actual.from === expected.from));
    if (!hasFormalForeignKeys) {
      const factCount = Number((db.prepare(
        'SELECT COUNT(*) AS n FROM user_access_scopes',
      ).get() as { n: number }).n);
      if (factCount > 0) {
        throw new MigrationError('[v63] user_access_scopes 已有授权事实但外键契约漂移，拒绝自动重建');
      }
      db.exec('DROP TABLE user_access_scopes');
      scopeTableExists = false;
    }
  }
  if (!scopeTableExists) {
    db.exec(`
      CREATE TABLE user_access_scopes (
        scope_id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        plant_code TEXT,
        unit_code TEXT,
        process_code TEXT,
        granted_by_user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        CHECK(plant_code IS NOT NULL OR unit_code IS NOT NULL OR process_code IS NOT NULL),
        FOREIGN KEY(user_id) REFERENCES users(id),
        FOREIGN KEY(granted_by_user_id) REFERENCES users(id)
      );
    `);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_user_access_scopes_normalized
      ON user_access_scopes(
        user_id,
        COALESCE(plant_code,''),
        COALESCE(unit_code,''),
        COALESCE(process_code,'')
      );
    CREATE INDEX IF NOT EXISTS idx_user_access_scopes_lookup
      ON user_access_scopes(user_id, process_code, unit_code, plant_code);
  `);
  const addColumnIfAbsent = (table: string, column: string, type: string) => {
    const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .some(row => row.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumnIfAbsent('production_batches', 'plant_code', 'TEXT');
  addColumnIfAbsent('production_batches', 'unit_code', 'TEXT');
  addColumnIfAbsent('production_batches', 'created_by_user_id', 'INTEGER');
  addColumnIfAbsent('analysis_tasks', 'responsible_user_id', 'INTEGER');
  addColumnIfAbsent('analysis_tasks', 'executor_user_id', 'INTEGER');

  const productionColumns = new Set(
    (db.prepare('PRAGMA table_info(production_batches)').all() as Array<{ name: string }>).map(row => row.name),
  );
  const taskColumns = new Set(
    (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(row => row.name),
  );
  const productionOrder = productionColumns.has('created_at') ? 'created_at DESC' : 'id DESC';
  const taskOrder = taskColumns.has('updated_at') ? 'updated_at DESC' : 'id DESC';
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_production_batches_scope
      ON production_batches(process_code, unit_code, plant_code, status, ${productionOrder});
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_responsibility
      ON analysis_tasks(responsible_user_id, task_status, ${taskOrder});
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_executor
      ON analysis_tasks(executor_user_id, task_status, ${taskOrder});
  `);
  verifyV63ProductionBatchAccess(db);
}

/**
 * v63 反向演练仅允许尚未产生授权、批次作用域、责任人或字符串批次报告事实的库回退。
 * 任一事实存在即 loud fail，避免把访问边界静默降级为 v62 的全局可见/调用者所有。
 */
export const V63_REVERSE_SQL = `
  CREATE TEMP TABLE _v63_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v63_reverse_guard_check BEFORE INSERT ON _v63_reverse_guard
  WHEN EXISTS (SELECT 1 FROM user_access_scopes)
    OR EXISTS (
      SELECT 1 FROM production_batches
      WHERE plant_code IS NOT NULL OR unit_code IS NOT NULL OR created_by_user_id IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM analysis_tasks
      WHERE responsible_user_id IS NOT NULL OR executor_user_id IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM report_registry WHERE entity_type='production_batch'
    )
  BEGIN
    SELECT RAISE(ABORT, 'v63 reverse blocked: production batch access facts exist');
  END;
  INSERT INTO _v63_reverse_guard(id) VALUES (1);
  DROP TRIGGER _v63_reverse_guard_check;
  DROP TABLE _v63_reverse_guard;

  DROP INDEX IF EXISTS idx_analysis_tasks_executor;
  DROP INDEX IF EXISTS idx_analysis_tasks_responsibility;
  DROP INDEX IF EXISTS idx_production_batches_scope;
  DROP INDEX IF EXISTS idx_user_access_scopes_lookup;
  DROP INDEX IF EXISTS ux_user_access_scopes_normalized;
  DROP TABLE user_access_scopes;
  ALTER TABLE analysis_tasks DROP COLUMN executor_user_id;
  ALTER TABLE analysis_tasks DROP COLUMN responsible_user_id;
  ALTER TABLE production_batches DROP COLUMN created_by_user_id;
  ALTER TABLE production_batches DROP COLUMN unit_code;
  ALTER TABLE production_batches DROP COLUMN plant_code;
`;

function verifyV64MlLineageInvalidation(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const columnExists = (table: string, name: string): boolean =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === name);
  for (const table of ['ml_training_snapshots', 'ml_pool_samples', 'ml_lineage_consumptions', 'ml_upstream_invalidations']) {
    if (!tableExists(table)) throw new MigrationError(`[v64] 缺少 ${table}`);
  }
  for (const table of ['model_training_candidates', 'model_training_runs', 'model_qualifications']) {
    for (const column of ['lineage_status', 'lineage_invalidated_at', 'lineage_invalidation_reason']) {
      if (!columnExists(table, column)) throw new MigrationError(`[v64] ${table}.${column} 缺失`);
    }
  }
  requireForeignKeys(db, '[v64]', 'ml_pool_samples', [
    { parent: 'ml_training_snapshots', from: 'snapshot_id' },
  ]);
  requireForeignKeys(db, '[v64]', 'ml_lineage_consumptions', [
    { parent: 'ml_training_snapshots', from: 'snapshot_id' },
    { parent: 'ml_upstream_invalidations', from: 'invalidation_id' },
  ]);
  for (const [table, index] of [
    ['ml_training_snapshots', 'idx_ml_training_snapshots_scope'],
    ['ml_pool_samples', 'idx_ml_pool_samples_rebuild'],
    ['ml_pool_samples', 'idx_ml_pool_samples_batch'],
    ['ml_lineage_consumptions', 'idx_ml_lineage_source'],
    ['ml_lineage_consumptions', 'idx_ml_lineage_consumer'],
    ['ml_upstream_invalidations', 'idx_ml_invalidations_source'],
  ] as Array<[string, string]>) {
    requireIndex(db, '[v64]', table, index);
  }
  const invalidHashes = (db.prepare(`SELECT COUNT(*) AS n FROM ml_training_snapshots
    WHERE length(snapshot_sha256)!=64 OR json_valid(snapshot_json)=0
       OR json_valid(production_batch_ids_json)=0 OR json_valid(import_receipt_ids_json)=0
       OR json_valid(window_ids_json)=0 OR json_valid(label_ids_json)=0`).get() as { n: number }).n;
  if (invalidHashes > 0) throw new MigrationError(`[v64] 训练快照存在 ${invalidHashes} 行非法 JSON/hash`);
  const fk = db.pragma('foreign_key_check') as unknown[];
  if (fk.length > 0) throw new MigrationError(`[v64] foreign_key_check 命中 ${fk.length} 条`);
}

function migrateV64MlLineageInvalidation(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  // 只校验 v64 **真正引用**的前置表：三张要 ALTER 补列的表，以及资格传播要 JOIN 的注册表。
  // 曾经把 historian_import_batches / production_batches 也列进来，但 v64 对它们既不建外键
  // 也不改结构——那两张表由基线 schema 建，最小 v1/v2 存量夹具升级时尚不存在，
  // 于是整包在夹具路径上 loud 失败。上游来源是否存在由服务层写入时逐条校验，不在迁移期要求。
  for (const parent of [
    'model_training_candidates', 'model_training_runs', 'ml_model_registry', 'model_qualifications',
  ]) {
    if (!tableExists(parent)) throw new MigrationError(`[v64] 前置表 ${parent} 缺席`);
  }
  // 存量夹具会把 user_version 回拨后重迁，此时 v64 产物可能仍在。空表允许重建；
  // 一旦已有 M5 事实就 loud 失败，绝不静默丢弃可追溯血缘。
  for (const table of [
    'ml_lineage_consumptions', 'ml_upstream_invalidations', 'ml_pool_samples', 'ml_training_snapshots',
  ]) {
    if (!tableExists(table)) continue;
    const rows = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    if (rows > 0) throw new MigrationError(`[v64] ${table} 已存在且有 ${rows} 行 M5 事实，拒绝重建`);
    db.exec(`DROP TABLE ${table}`);
  }
  const addColumn = (table: string, column: string, ddl: string): void => {
    const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .some(row => row.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  for (const table of ['model_training_candidates', 'model_training_runs', 'model_qualifications']) {
    addColumn(table, 'lineage_status',
      "TEXT NOT NULL DEFAULT 'active' CHECK(lineage_status IN ('active','stale','revoked'))");
    addColumn(table, 'lineage_invalidated_at', 'TEXT');
    addColumn(table, 'lineage_invalidation_reason', 'TEXT');
  }
  db.exec(`
    CREATE TABLE ml_training_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND json_type(snapshot_json)='object'),
      snapshot_sha256 TEXT NOT NULL UNIQUE CHECK(length(snapshot_sha256)=64),
      production_batch_ids_json TEXT NOT NULL CHECK(json_valid(production_batch_ids_json) AND json_type(production_batch_ids_json)='array'),
      import_receipt_ids_json TEXT NOT NULL CHECK(json_valid(import_receipt_ids_json) AND json_type(import_receipt_ids_json)='array'),
      window_ids_json TEXT NOT NULL CHECK(json_valid(window_ids_json) AND json_type(window_ids_json)='array'),
      label_ids_json TEXT NOT NULL CHECK(json_valid(label_ids_json) AND json_type(label_ids_json)='array'),
      quality_rule_version TEXT NOT NULL,
      code_version TEXT NOT NULL,
      model_schema_version TEXT NOT NULL,
      lineage_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lineage_status IN ('active','stale','revoked')),
      invalidated_at TEXT,
      invalidation_reason TEXT,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_ml_training_snapshots_scope
      ON ml_training_snapshots(process_code,lineage_status,created_at DESC);

    CREATE TABLE ml_pool_samples (
      sample_id TEXT PRIMARY KEY,
      snapshot_id TEXT NOT NULL,
      process_code TEXT NOT NULL,
      production_batch_id TEXT,
      window_id TEXT,
      label_identity TEXT,
      sample_json TEXT NOT NULL CHECK(json_valid(sample_json) AND json_type(sample_json)='object'),
      sample_sha256 TEXT NOT NULL CHECK(length(sample_sha256)=64),
      lineage_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lineage_status IN ('active','stale','revoked')),
      invalidated_at TEXT,
      invalidation_reason TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(snapshot_id,sample_sha256),
      FOREIGN KEY(snapshot_id) REFERENCES ml_training_snapshots(snapshot_id)
    );
    CREATE INDEX idx_ml_pool_samples_rebuild
      ON ml_pool_samples(process_code,lineage_status,created_at,sample_id);
    CREATE INDEX idx_ml_pool_samples_batch
      ON ml_pool_samples(production_batch_id,lineage_status);

    CREATE TABLE ml_upstream_invalidations (
      invalidation_id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL
        CHECK(source_type IN ('IMPORT_RECEIPT','PRODUCTION_BATCH','STEADY_WINDOW','LABEL','LINEAGE')),
      source_id TEXT NOT NULL,
      invalidation_type TEXT NOT NULL
        CHECK(invalidation_type IN ('RECEIPT_DELETE','BATCH_REVOKE','QUALITY_DOWNGRADE','LABEL_CORRECTION','LINEAGE_INVALIDATION')),
      target_status TEXT NOT NULL CHECK(target_status IN ('stale','revoked')),
      reason TEXT NOT NULL,
      impact_json TEXT NOT NULL CHECK(json_valid(impact_json) AND json_type(impact_json)='object'),
      impact_sha256 TEXT NOT NULL CHECK(length(impact_sha256)=64),
      invalidated_by TEXT NOT NULL,
      invalidated_at TEXT NOT NULL
    );
    CREATE INDEX idx_ml_invalidations_source
      ON ml_upstream_invalidations(source_type,source_id,invalidated_at DESC);

    CREATE TABLE ml_lineage_consumptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL
        CHECK(source_type IN ('IMPORT_RECEIPT','PRODUCTION_BATCH','STEADY_WINDOW','LABEL','LINEAGE')),
      source_id TEXT NOT NULL,
      consumer_type TEXT NOT NULL
        CHECK(consumer_type IN ('POOL_SAMPLE','TRAINING_SNAPSHOT','TRAINING_CANDIDATE','TRAINING_RUN','MODEL_QUALIFICATION','DERIVED_ARTIFACT')),
      consumer_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      lineage_status TEXT NOT NULL DEFAULT 'active'
        CHECK(lineage_status IN ('active','stale','revoked')),
      invalidation_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(source_type,source_id,consumer_type,consumer_id,snapshot_id),
      FOREIGN KEY(snapshot_id) REFERENCES ml_training_snapshots(snapshot_id),
      FOREIGN KEY(invalidation_id) REFERENCES ml_upstream_invalidations(invalidation_id)
    );
    CREATE INDEX idx_ml_lineage_source
      ON ml_lineage_consumptions(source_type,source_id,lineage_status);
    CREATE INDEX idx_ml_lineage_consumer
      ON ml_lineage_consumptions(consumer_type,consumer_id,lineage_status);
  `);
  verifyV64MlLineageInvalidation(db);
}

/**
 * v64 可逆演练只允许尚无训练快照、SQLite 池样本或失效事件时摘除结构。
 * 一旦产生 M5 事实即 loud fail，避免把可追溯关系静默降级回 Python 文件。
 */
export const V64_REVERSE_SQL = `
  CREATE TEMP TABLE _v64_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v64_reverse_guard_check BEFORE INSERT ON _v64_reverse_guard
  WHEN EXISTS (SELECT 1 FROM ml_training_snapshots)
    OR EXISTS (SELECT 1 FROM ml_pool_samples)
    OR EXISTS (SELECT 1 FROM ml_lineage_consumptions)
    OR EXISTS (SELECT 1 FROM ml_upstream_invalidations)
    OR EXISTS (SELECT 1 FROM model_training_candidates WHERE lineage_status!='active')
    OR EXISTS (SELECT 1 FROM model_training_runs WHERE lineage_status!='active')
    OR EXISTS (SELECT 1 FROM model_qualifications WHERE lineage_status!='active')
  BEGIN
    SELECT RAISE(ABORT, 'v64 reverse blocked: ML lineage or invalidation facts exist');
  END;
  INSERT INTO _v64_reverse_guard(id) VALUES (1);
  DROP TRIGGER _v64_reverse_guard_check;
  DROP TABLE _v64_reverse_guard;

  DROP TABLE ml_lineage_consumptions;
  DROP TABLE ml_upstream_invalidations;
  DROP TABLE ml_pool_samples;
  DROP TABLE ml_training_snapshots;
  ALTER TABLE model_qualifications DROP COLUMN lineage_invalidation_reason;
  ALTER TABLE model_qualifications DROP COLUMN lineage_invalidated_at;
  ALTER TABLE model_qualifications DROP COLUMN lineage_status;
  ALTER TABLE model_training_runs DROP COLUMN lineage_invalidation_reason;
  ALTER TABLE model_training_runs DROP COLUMN lineage_invalidated_at;
  ALTER TABLE model_training_runs DROP COLUMN lineage_status;
  ALTER TABLE model_training_candidates DROP COLUMN lineage_invalidation_reason;
  ALTER TABLE model_training_candidates DROP COLUMN lineage_invalidated_at;
  ALTER TABLE model_training_candidates DROP COLUMN lineage_status;
`;

/**
 * v65（V6.1 B5）：historian 大批次查询索引补位。
 *
 * 基线只有 `idx_hist_field_time(field_code, sampled_at)`。用百万测点实测查询计划后，
 * F-40 的原始判断需要修正——**带 `field_dictionary` JOIN 的时间窗聚合并不退化**：
 * 无统计信息时 SQLite 以 `idx_field_process` 驱动外层，再对每个字段走
 * `idx_hist_field_time` 的范围定位，已是最优形态，不需要再补覆盖索引。
 *
 * 真正没有可用索引的是另外两类（均已实测为全表扫描）：
 *  · 不带字段 JOIN 的纯时间窗探测（如批次组装的过程窗有无样本判定）→ 补 `(sampled_at)`。
 *  · 全部按 `batch_id` 的回执维度查询（计数、导出、删除）→ 补 `(batch_id, sampled_at)`。
 *    `historian_samples.batch_id` 此前只有外键、没有索引。
 *
 * 只补真实缺口、不铺宽覆盖索引：historian_samples 是全库最大表，多余的宽索引等于
 * 复制一份表数据，写入放大和体积代价直接落在大批次导入上。
 *
 * 纯索引迁移：不改表结构、不动任何一行数据，对存量库无损，反向也只是摘索引。
 */
function migrateV65HistorianScaleIndexes(db: Database.Database): void {
  // historian_samples 由 legacy 基线（runLegacyBaseline）建，而基线只在 user_version < v1 时执行。
  // 从最小 v1/v2 存量夹具升级的库根本没有这张表，此时无索引可建，直接 no-op——
  // 不能 loud 失败把整包顶掉。真正跑过基线的库（全新安装与所有现场库）一定有该表，
  // 且基线自身也已带上同名索引，两条路径互为兜底。
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get()) {
    return;
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_hist_time ON historian_samples(sampled_at);
    CREATE INDEX IF NOT EXISTS idx_hist_batch_time ON historian_samples(batch_id, sampled_at);
  `);
  verifyV65HistorianScaleIndexes(db);
}

function verifyV65HistorianScaleIndexes(db: Database.Database): void {
  requireIndex(db, '[v65]', 'historian_samples', 'idx_hist_time');
  requireIndex(db, '[v65]', 'historian_samples', 'idx_hist_batch_time');
  // 基线索引必须仍在：B5 只补前导列不同的第二/第三条路径，不替换按字段取序列的既有路径。
  requireIndex(db, '[v65]', 'historian_samples', 'idx_hist_field_time');
}

/** v65 是纯索引包，反向即摘除两条新索引（基线 idx_hist_field_time 保留）。 */
export const V65_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_hist_time;
  DROP INDEX IF EXISTS idx_hist_batch_time;
`;

// ─── v66：观测与回执解耦 + 按工艺必需稳态键 + 批次质量聚合 ────────────────────
//
// 设计（对应 PLAN §8.3-13 与裁定 19）：
//   historian_samples 从「回执拥有观测」改为「canonical observation + 多来源关系 + 冲突版本」。
//   - historian_observations：(field_code, sampled_at) 唯一，承载 canonical 值（首达观测）。
//   - historian_observation_sources：observation_id ↔ batch_id 多来源；同键同值复用并追加来源。
//   - historian_observation_conflicts：同键异值进入冲突队列，人工裁决，禁止 INSERT OR IGNORE 静默吞修订。
//   - field_dictionary.is_steady_required：按工艺必需稳态键（复用既有真相表，不建平行表）。
//
// 批次质量的「受控范围最差等级」**不建视图**：视图依赖的表在反向演练里会被摘除，视图随即变孤儿
//   把迁移链顶掉。该口径的唯一实现在 src/services/batch-quality-summary.ts，服务层与专项共用。
//
// 存量回填：historian_samples 现有行按 (field_code, sampled_at) 去重为 canonical observation，
//   每行生成一条来源关系（batch_id 即原回执）。historian_samples 继续作为「canonical 值 × 首个回执」
//   的兼容投影表（不是视图）由 observation-ingestion-service 同步维护。

function migrateV66ObservationDecoupling(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const columnExists = (table: string, column: string): boolean =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(r => r.name === column);

  // 存量夹具会把 user_version 回拨后重迁，此时 v66 产物可能仍在。
  // 允许重建的条件：观测事实**能够从 historian_samples 无损重建**。
  // 两类事实重建不出来，遇到就 loud 失败，绝不静默丢弃可追溯证据：
  //   ① 冲突记录（含已裁决的）——samples 里根本没有这一维度；
  //   ② 多来源观测——historian_samples 带全局 UNIQUE(field_code, sampled_at)，
  //      一个键只能存一个 batch_id，回填必然把「N 个回执共同上报同一观测」压成 1 条。
  // 首轮的判据是「无冲突即可重建」，理由写的是「多来源必然落冲突表」——不成立：
  //   同键同值走的是复用分支，压根不产生冲突行。按那个判据放行会静默抹掉多来源血缘。
  if (tableExists('historian_observations')) {
    const obsRows = (db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get() as { n: number }).n;
    if (obsRows > 0) {
      const conflictRows = tableExists('historian_observation_conflicts')
        ? (db.prepare('SELECT COUNT(*) AS n FROM historian_observation_conflicts').get() as { n: number }).n : 0;
      if (conflictRows > 0) {
        throw new MigrationError(
          `[v66] 观测表已有 ${obsRows} 行事实且存在 ${conflictRows} 条冲突记录，拒绝重建`
        );
      }
      const multiSourceRows = tableExists('historian_observation_sources')
        ? (db.prepare(`SELECT COUNT(*) AS n FROM (
             SELECT observation_id FROM historian_observation_sources
              GROUP BY observation_id HAVING COUNT(*) > 1)`).get() as { n: number }).n
        : 0;
      if (multiSourceRows > 0) {
        throw new MigrationError(
          `[v66] 观测表已有 ${obsRows} 行事实且存在 ${multiSourceRows} 条多来源观测（无法从兼容投影重建），拒绝重建`
        );
      }
    }
    db.exec('DROP TABLE IF EXISTS historian_observation_conflicts');
    db.exec('DROP TABLE IF EXISTS historian_observation_sources');
    db.exec('DROP TABLE IF EXISTS historian_observations');
  }
  // 首轮曾计划建 production_batch_quality_summary 视图并留下这句 DROP，最终改为不建视图。
  // 保留这一句只为清理「在改主意之前跑过 v66」的开发库残留，正常链路上它是 no-op。
  db.exec('DROP VIEW IF EXISTS production_batch_quality_summary');

  // 1) canonical observation 表
  db.exec(`
    CREATE TABLE historian_observations (
      observation_id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code     TEXT NOT NULL,
      sampled_at     TEXT NOT NULL,
      value          REAL NOT NULL,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(field_code, sampled_at)
    );
    CREATE INDEX idx_obs_field_time ON historian_observations(field_code, sampled_at);
    CREATE INDEX idx_obs_time       ON historian_observations(sampled_at);

    CREATE TABLE historian_observation_sources (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      observation_id INTEGER NOT NULL,
      batch_id       INTEGER NOT NULL,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(observation_id, batch_id),
      FOREIGN KEY (observation_id) REFERENCES historian_observations(observation_id),
      FOREIGN KEY (batch_id)       REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);
    CREATE INDEX idx_obs_src_obs   ON historian_observation_sources(observation_id);

    CREATE TABLE historian_observation_conflicts (
      conflict_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code     TEXT NOT NULL,
      sampled_at     TEXT NOT NULL,
      existing_value REAL NOT NULL,
      incoming_value REAL NOT NULL,
      existing_batch INTEGER,
      incoming_batch INTEGER NOT NULL,
      status         TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESOLVED_KEEP','RESOLVED_REPLACE','REJECTED')),
      resolved_by    TEXT,
      resolved_at    TEXT,
      resolution_note TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (existing_batch) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY (incoming_batch) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_conflict_key ON historian_observation_conflicts(field_code, sampled_at, status);
  `);

  // 2) 按工艺必需稳态键：复用 field_dictionary（既有真相表），不建平行表。
  if (!columnExists('field_dictionary', 'is_steady_required')) {
    db.exec(`ALTER TABLE field_dictionary ADD COLUMN is_steady_required INTEGER NOT NULL DEFAULT 0`);
  }

  // 3) 批次质量聚合：不建视图（视图依赖的表在反向演练时会被摘除，视图变孤儿导致迁移链断裂）。
  //   口径的唯一实现是 src/services/batch-quality-summary.ts，本迁移不产出任何数据库对象。

  // 4) 存量回填：historian_samples → canonical observation + 单来源。
  //   同 (field_code, sampled_at) 多行时取最小 batch_id 的值为 canonical（与旧 INSERT OR IGNORE 语义一致：
  //   首达观测胜出），其余行生成来源关系。异值冲突在旧库不可能存在（UNIQUE 约束保证），故无需回填冲突。
  if (tableExists('historian_samples')) {
    // 回填观测：同 (field_code, sampled_at) 取最小 id 的值为 canonical（首达观测语义）。
    db.exec(`
      INSERT OR IGNORE INTO historian_observations (field_code, sampled_at, value)
        SELECT field_code, sampled_at, value FROM historian_samples
        WHERE id IN (SELECT MIN(id) FROM historian_samples GROUP BY field_code, sampled_at);
    `);
    // 回填来源：只回填 batch_id 在 historian_import_batches 中真实存在的行（过滤孤儿，
    // 夹具库可能构造了指向不存在回执的 samples）。孤儿样本的 canonical 观测仍保留，
    // 但来源关系不建行——服务层写入时会逐条校验回执存在性。
    db.exec(`
      INSERT OR IGNORE INTO historian_observation_sources (observation_id, batch_id)
        SELECT o.observation_id, s.batch_id
        FROM historian_samples s
        JOIN historian_observations o ON o.field_code = s.field_code AND o.sampled_at = s.sampled_at
        WHERE EXISTS (SELECT 1 FROM historian_import_batches b WHERE b.batch_id = s.batch_id);
    `);
  }

  verifyV66ObservationDecoupling(db);
}

function verifyV66ObservationDecoupling(db: Database.Database): void {
  const context = '[v66]';
  requireExactColumns(db, context, 'historian_observations', [
    'observation_id', 'field_code', 'sampled_at', 'value', 'created_at',
  ]);
  requireExactColumns(db, context, 'historian_observation_sources', [
    'id', 'observation_id', 'batch_id', 'created_at',
  ]);
  requireExactColumns(db, context, 'historian_observation_conflicts', [
    'conflict_id', 'field_code', 'sampled_at', 'existing_value', 'incoming_value',
    'existing_batch', 'incoming_batch', 'status', 'resolved_by', 'resolved_at', 'resolution_note', 'created_at',
  ]);
  requireIndex(db, context, 'historian_observations', 'idx_obs_field_time');
  requireIndex(db, context, 'historian_observation_sources', 'idx_obs_src_batch');
  requireIndex(db, context, 'historian_observation_conflicts', 'idx_obs_conflict_key');
  // is_steady_required 列
  const col = (db.prepare(`PRAGMA table_info(field_dictionary)`).all() as Array<{ name: string }>)
    .some(r => r.name === 'is_steady_required');
  if (!col) throw new MigrationError(`${context} field_dictionary.is_steady_required 缺失`);
}

/**
 * v66 反向：只摘除观测三表。
 *
 * 守卫阻断**任何**冲突记录（不止 OPEN）与多来源观测：已裁决的冲突是人工改写测量事实的
 * 唯一证据，多来源关系无法从 historian_samples 的兼容投影重建（该表 (field_code, sampled_at)
 * 全局唯一，一个键只存得下一个回执）。首轮只挡 OPEN，等于允许静默丢弃这两类事实。
 *
 * `field_dictionary.is_steady_required` **保留不摘**：SQLite 的 DROP COLUMN 在本项目的
 * 存量库上不可靠，重建 field_dictionary 会波及大量外键引用；该列默认 0，留着对 v65 及以下
 * 的代码完全无副作用，重迁 v66 时由 columnExists 判据跳过。（首轮注释写"反向用重建法"，
 * 而 SQL 里根本没有这段——注释与代码不符本身就是缺陷，此处按实际行为如实描述。）
 */
export const V66_REVERSE_SQL = `
  CREATE TEMP TABLE _v66_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v66_reverse_guard_check BEFORE INSERT ON _v66_reverse_guard
  WHEN EXISTS (SELECT 1 FROM historian_observation_conflicts)
    OR EXISTS (SELECT 1 FROM historian_observation_sources
                GROUP BY observation_id HAVING COUNT(*) > 1)
  BEGIN
    SELECT RAISE(ABORT, 'v66 反向阻断：存在冲突记录或多来源观测，这两类事实无法从兼容投影重建');
  END;
  INSERT INTO _v66_reverse_guard DEFAULT VALUES;
  DROP TRIGGER _v66_reverse_guard_check;
  DROP TABLE _v66_reverse_guard;
  DROP TABLE IF EXISTS historian_observation_conflicts;
  DROP TABLE IF EXISTS historian_observation_sources;
  DROP TABLE IF EXISTS historian_observations;
`;

// ─── v67：analysis_tasks 标准证据时间窗（M10 / PLAN §8.9 末段）────────────────────
//
// 问题（本轮实测确认的源码事实）：任务上根本没有「这批数据发生在什么时候」这一列。
//   task-context-builder 的 buildEventTimeline 因此拿 `analysis_tasks.created_at`
//   当历史参考时间，取它 ±24h 的 process_events。稳态窗任务的窗可能是 2026-06-27，
//   任务却在今天才落库——查出来的是「今天前后的事件」，与该批数据毫无关系。
//
// 本包只补三列 + 一条索引，不建表、不改既有列、不动任何业务行的语义：
//   evidence_window_start / evidence_window_end  证据窗（半闭区间按 <= 处理，与
//     batch_process_windows / steady_state_windows 既有查询口径一致）；
//   evidence_window_source                       窗从哪来（steady_window /
//     batch_process_window），用于区分「有据可查」与「服务层回填」，不允许写 'created_at'。
//
// 三列均为裸列（不挂 FK）：与 v47 的 analysis_tasks 4 列同理——SQLite 的
//   ALTER TABLE DROP COLUMN 不允许删「被外键定义引用的列」，挂 FK 会让本包的反向脚本
//   只能靠重建 analysis_tasks 回退（SM2 串行纪律要求反向必须可执行）。
//
// 存量回填按「与写侧同一条选窗规则」执行，不臆造：
//   ① 稳态窗任务：steady_state_windows.task_id 命中 → MIN(win_start)/MAX(win_end)。
//      现行 mode='task' 是一窗一任务，MIN/MAX 即该窗本身；用聚合只是防御历史多窗数据。
//   ② 生产批次任务：按 production_batch_id + 批次 process_code，复刻
//      production-batch-task-service.prepare() 的 `ORDER BY confidence DESC,
//      window_end DESC, id DESC LIMIT 1`，回填出的窗与该任务当初实际取数的窗一致。
//   ③ 两者都不命中 → 三列保持 NULL。绝不用 created_at 兜底：那正是本包要消灭的错误口径，
//      写进列里只会把「不知道」伪装成「知道」。

function migrateV67TaskEvidenceWindow(db: Database.Database): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
  );
  const addCol = (name: string, ddl: string): void => {
    if (!cols.has(name)) db.exec(`ALTER TABLE analysis_tasks ADD COLUMN ${ddl}`);
  };
  addCol('evidence_window_start', 'evidence_window_start TEXT');
  addCol('evidence_window_end', 'evidence_window_end TEXT');
  addCol('evidence_window_source', 'evidence_window_source TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_analysis_tasks_evidence_window
             ON analysis_tasks(evidence_window_start, evidence_window_end)`);

  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

  // ① 稳态窗任务。只回填三列仍全空的任务，重迁时不覆盖服务层已写入的更精确的窗。
  if (tableExists('steady_state_windows')) {
    db.exec(`
      UPDATE analysis_tasks SET
        evidence_window_start = (SELECT MIN(w.win_start) FROM steady_state_windows w WHERE w.task_id = analysis_tasks.id),
        evidence_window_end   = (SELECT MAX(w.win_end)   FROM steady_state_windows w WHERE w.task_id = analysis_tasks.id),
        evidence_window_source = 'steady_window'
      WHERE evidence_window_start IS NULL
        AND EXISTS (SELECT 1 FROM steady_state_windows w
                     WHERE w.task_id = analysis_tasks.id
                       AND w.win_start IS NOT NULL AND w.win_end IS NOT NULL)
    `);
  }

  // ② 生产批次任务。production_batch_id 由 v47 补出；最小 v1/v2 夹具升级链上
  //    batch_process_windows / production_batches 由 v47 同包建出，此处必然存在，
  //    但仍按既有成例显式判在，缺表即跳过该分支而不是整包炸掉。
  {
    const nowCols = new Set(
      (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
    );
    if (nowCols.has('production_batch_id') && tableExists('batch_process_windows') && tableExists('production_batches')) {
      db.exec(`
        UPDATE analysis_tasks SET
          evidence_window_start = (
            SELECT w.window_start FROM batch_process_windows w
              JOIN production_batches b ON b.id = w.batch_id
             WHERE w.batch_id = analysis_tasks.production_batch_id AND w.process_code = b.process_code
             ORDER BY w.confidence DESC, w.window_end DESC, w.id DESC LIMIT 1),
          evidence_window_end = (
            SELECT w.window_end FROM batch_process_windows w
              JOIN production_batches b ON b.id = w.batch_id
             WHERE w.batch_id = analysis_tasks.production_batch_id AND w.process_code = b.process_code
             ORDER BY w.confidence DESC, w.window_end DESC, w.id DESC LIMIT 1),
          evidence_window_source = 'batch_process_window'
        WHERE evidence_window_start IS NULL
          AND production_batch_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM batch_process_windows w
              JOIN production_batches b ON b.id = w.batch_id
             WHERE w.batch_id = analysis_tasks.production_batch_id AND w.process_code = b.process_code)
      `);
    }
  }

  verifyV67TaskEvidenceWindow(db);
}

function verifyV67TaskEvidenceWindow(db: Database.Database): void {
  const context = '[v67]';
  const cols = new Set(
    (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
  );
  for (const name of ['evidence_window_start', 'evidence_window_end', 'evidence_window_source']) {
    if (!cols.has(name)) throw new MigrationError(`${context} analysis_tasks 缺列 ${name}`);
  }
  requireIndex(db, context, 'analysis_tasks', 'idx_analysis_tasks_evidence_window');
  // 回填不变式：起止必须同时有或同时无，且 source 只能取两个已定义值。
  // 半个窗比没有窗更危险——消费方会拿它当完整区间去查事件。
  const broken = db.prepare(`
    SELECT COUNT(*) AS n FROM analysis_tasks
     WHERE (evidence_window_start IS NULL) <> (evidence_window_end IS NULL)
        OR (evidence_window_start IS NOT NULL AND evidence_window_start > evidence_window_end)
        OR (evidence_window_source IS NOT NULL
            AND evidence_window_source NOT IN ('steady_window','batch_process_window'))
  `).get() as { n: number };
  if (broken.n > 0) {
    throw new MigrationError(`${context} 证据窗回填不一致（半窗/倒挂/未知来源）共 ${broken.n} 条`);
  }
}

/**
 * v67 是纯加列 + 加索引包，反向即摘掉三列与索引。
 *
 * DROP COLUMN 可行的前提已逐条核实：三列均为裸列（无 FK 引用）、不在任何索引以外的
 * 表达式里、不参与任何触发器或生成列；唯一引用它们的 idx_analysis_tasks_evidence_window
 * 在 DROP COLUMN 之前先摘掉（SQLite 拒绝删「被索引引用的列」）。
 * 三列全为可空且无默认值，摘除后 v66 及以下的代码路径完全无感。
 */
export const V67_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_analysis_tasks_evidence_window;
  ALTER TABLE analysis_tasks DROP COLUMN evidence_window_start;
  ALTER TABLE analysis_tasks DROP COLUMN evidence_window_end;
  ALTER TABLE analysis_tasks DROP COLUMN evidence_window_source;
`;

/**
 * V6.1 M9 · v68：稳态窗特征契约（window_feature_schema）注册与哈希溯源。
 *
 * 三件事：
 *  ① 注册表 `ml_window_feature_schemas`：版本化契约定义 + 规范化 JSON + sha256 哈希。
 *     种子行直接来自共享模块 src/shared/ml/window-feature-schema.ts（唯一事实来源），
 *     不在迁移里复制第二份定义——两份定义漂移正是本契约要消灭的问题。
 *  ② `ml_training_snapshots.window_feature_schema_hash`：训练快照记录本次特征契约哈希
 *     （存量快照为 NULL = 契约建立前的历史数据，如实留空，不回填假哈希）。
 *  ③ `analysis_tasks.window_feature_schema_hash`：稳态窗落表任务记录落表口径哈希
 *     （仅 fillTaskFromWindowStats 写入；手工任务为 NULL——它们不是窗统计任务，如实留空）。
 */
function migrateV68WindowFeatureSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ml_window_feature_schemas (
      version         TEXT PRIMARY KEY,
      definition_json TEXT NOT NULL CHECK(json_valid(definition_json) AND json_type(definition_json)='object'),
      schema_hash     TEXT NOT NULL UNIQUE,
      created_at      TEXT NOT NULL,
      deprecated_at   TEXT
    )
  `);
  const existing = db.prepare('SELECT schema_hash FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_VERSION) as { schema_hash: string } | undefined;
  if (existing && existing.schema_hash !== WINDOW_FEATURE_SCHEMA_V1_HASH) {
    // 同版本号不同哈希 = 有人原地改了定义没升版本。这正是契约纪律禁止的事，loud fail。
    throw new MigrationError(
      `[v68] ${WINDOW_FEATURE_SCHEMA_VERSION} 已登记但哈希漂移（库内=${existing.schema_hash}，` +
      `代码=${WINDOW_FEATURE_SCHEMA_V1_HASH}）：契约定义不得原地修改，请升版本号`
    );
  }
  if (!existing) {
    db.prepare('INSERT INTO ml_window_feature_schemas (version, definition_json, schema_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(WINDOW_FEATURE_SCHEMA_VERSION, WINDOW_FEATURE_SCHEMA_V1_JSON, WINDOW_FEATURE_SCHEMA_V1_HASH, new Date().toISOString());
  }
  const addCol = (table: string, ddl: string): void => {
    const cols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name)
    );
    if (!cols.has('window_feature_schema_hash')) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  addCol('ml_training_snapshots', 'window_feature_schema_hash TEXT');
  addCol('analysis_tasks', 'window_feature_schema_hash TEXT');
  verifyV68WindowFeatureSchema(db);
}

function verifyV68WindowFeatureSchema(db: Database.Database): void {
  const context = '[v68]';
  const row = db.prepare('SELECT schema_hash, definition_json FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_VERSION) as { schema_hash: string; definition_json: string } | undefined;
  if (!row) throw new MigrationError(`${context} 契约种子行缺失（${WINDOW_FEATURE_SCHEMA_VERSION}）`);
  if (row.schema_hash !== WINDOW_FEATURE_SCHEMA_V1_HASH) {
    throw new MigrationError(`${context} 契约种子行哈希与代码定义不一致`);
  }
  // 库内 definition_json 与代码规范化串逐字节一致——JSON 等价但字节不同的也不行：
  // Python 侧按字节串重算哈希，任何空白/键序差异都会导致跨端哈希漂移。
  if (row.definition_json !== WINDOW_FEATURE_SCHEMA_V1_JSON) {
    throw new MigrationError(`${context} 契约 definition_json 与代码规范化串不一致（字节级）`);
  }
  for (const table of ['ml_training_snapshots', 'analysis_tasks']) {
    const cols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name)
    );
    if (!cols.has('window_feature_schema_hash')) {
      throw new MigrationError(`${context} ${table} 缺列 window_feature_schema_hash`);
    }
  }
}

/**
 * v68 是纯加表 + 纯加列包：反向即摘表摘列。
 * 两列均为裸列（无 FK、无索引、无生成列引用），DROP COLUMN 安全；
 * 摘列后存量快照/任务行不受损，只是回到「契约建立前」的溯源空白态。
 */
/**
 * V6.1 R5 · v69：生产批次纠错语义与交付报告实体。
 *
 * 业务规则裁定（本轮定的，写在这里是因为它是数据模型的前提）：
 * **已确认批次不可原地改，也不可硬删**。它是证据锚——任务、训练候选、质量评估、
 * 经济结果和血缘全都指向它。改它等于把已经发生的结论悄悄换掉；删它等于让下游
 * 全部变成孤儿。纠错只有两条合法路径：
 *   · `void`（作废）——仅当**尚无任何下游消费**时可用。有消费方就必须点名拒绝，
 *     不许"作废了但下游还引用着"。
 *   · `supersede`（被取代）——建一个更正后的后继批次指向前身，旧批次转 `superseded`。
 *     历史证据继续指向旧批次（历史保持为真），新工作必须用后继批次。
 *
 * 四列均为裸列（无 FK、无生成列），DROP COLUMN 反向安全；`superseded_by_batch_id`
 * 刻意**不加外键**——加了之后反向摘列会被 SQLite 拒绝，而它的引用完整性由服务层
 * 在同一事务内校验（后继批次必须存在且同工艺）。
 */
function migrateV69BatchLifecycle(db: Database.Database): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(production_batches)').all() as Array<{ name: string }>).map(c => c.name)
  );
  const addCol = (name: string, ddl: string): void => {
    if (!cols.has(name)) db.exec(`ALTER TABLE production_batches ADD COLUMN ${ddl}`);
  };
  addCol('voided_at', 'voided_at TEXT');
  addCol('voided_by', 'voided_by TEXT');
  addCol('void_reason', 'void_reason TEXT');
  addCol('superseded_by_batch_id', 'superseded_by_batch_id TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_lifecycle
             ON production_batches(status, voided_at)`);

  // 批次交付报告：字符串 ID、内容哈希、生成者与生成时刻。报告是**快照**，
  // 生成之后不随批次变化——否则"当时交付了什么"无从对质。
  db.exec(`
    CREATE TABLE IF NOT EXISTS batch_delivery_reports (
      report_id        TEXT PRIMARY KEY,
      batch_id         TEXT NOT NULL,
      process_code     TEXT NOT NULL,
      report_json      TEXT NOT NULL CHECK(json_valid(report_json) AND json_type(report_json)='object'),
      report_sha256    TEXT NOT NULL CHECK(length(report_sha256)=64),
      generated_by     TEXT NOT NULL,
      generated_at     TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id)
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_delivery_reports_scope
             ON batch_delivery_reports(batch_id, generated_at)`);
  verifyV69BatchLifecycle(db);
}

function verifyV69BatchLifecycle(db: Database.Database): void {
  const context = '[v69]';
  const cols = new Set(
    (db.prepare('PRAGMA table_info(production_batches)').all() as Array<{ name: string }>).map(c => c.name)
  );
  for (const c of ['voided_at', 'voided_by', 'void_reason', 'superseded_by_batch_id']) {
    if (!cols.has(c)) throw new MigrationError(`${context} production_batches 缺列 ${c}`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_delivery_reports'").get()) {
    throw new MigrationError(`${context} 批次交付报告表缺失`);
  }
  // 不变式：作废三列同生共死；被取代必须有后继；后继不得指向自身。
  const bad = db.prepare(`SELECT COUNT(*) AS n FROM production_batches
     WHERE ((voided_at IS NULL) <> (voided_by IS NULL))
        OR ((voided_at IS NULL) <> (void_reason IS NULL))
        OR (status='superseded' AND superseded_by_batch_id IS NULL)
        OR (superseded_by_batch_id = id)`).get() as { n: number };
  if (bad.n > 0) throw new MigrationError(`${context} 存在 ${bad.n} 行批次生命周期字段自相矛盾`);
}

/**
 * v70：V6.2 G2 工业字段语义 v1。
 *
 * 设计要点：
 *   ① `semantic_id` 是**一次性分配、永不重算**的身份。刻意不由 `field_code` 派生——
 *      派生身份会在 field_code 重命名或加命名空间前缀时一起变，那就不是不可变身份了。
 *      存量行用 `randomblob(16)` 一次性分配，重迁时因已有值而不覆盖（幂等）。
 *   ② 兼容映射只做**无损**回填：`variable_role` → `decision_role` 按已存在的枚举逐值对应，
 *      `phase_hint` → `phase` 同理。不猜 `quantity_kind`/`canonical_unit`——猜错会让不该
 *      进衡算的字段进衡算，比留 UNKNOWN 危险得多，故一律留 UNKNOWN 由人显式声明。
 *   ③ `lag_minutes`（P0-D3 化验标签时滞）**不**自动回填到 `expected_lag_min/max_s`：
 *      前者是标签相对工艺数据的配对偏移，后者是物料停留时滞区间，语义不同。
 *   ④ `field_semantic_revisions` 是追加式历史；无 UPDATE/DELETE 路径由服务层保证。
 */
function migrateV70IndustrialSemantics(db: Database.Database): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name)
  );
  const addCol = (name: string, ddl: string): void => {
    if (!cols.has(name)) db.exec(`ALTER TABLE field_dictionary ADD COLUMN ${ddl}`);
  };
  addCol('semantic_id', 'semantic_id TEXT');
  addCol('quantity_kind', "quantity_kind TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addCol('canonical_unit', 'canonical_unit TEXT');
  addCol('value_semantics', "value_semantics TEXT NOT NULL DEFAULT 'INSTANT'");
  addCol('instrument_role', "instrument_role TEXT NOT NULL DEFAULT 'NONE'");
  addCol('decision_role', "decision_role TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addCol('medium', 'medium TEXT');
  addCol('phase', "phase TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addCol('basis_mass_or_molar', 'basis_mass_or_molar TEXT');
  addCol('basis_dry_or_wet', 'basis_dry_or_wet TEXT');
  addCol('basis_actual_or_standard', 'basis_actual_or_standard TEXT');
  addCol('basis_ref_temperature_c', 'basis_ref_temperature_c REAL');
  addCol('basis_ref_pressure_kpa', 'basis_ref_pressure_kpa REAL');
  addCol('sampling_period_s', 'sampling_period_s INTEGER');
  addCol('expected_lag_min_s', 'expected_lag_min_s INTEGER');
  addCol('expected_lag_max_s', 'expected_lag_max_s INTEGER');
  addCol('control_relation', "control_relation TEXT NOT NULL DEFAULT 'NONE'");
  addCol('mapping_status', "mapping_status TEXT NOT NULL DEFAULT 'DRAFT'");
  addCol('mapping_confidence', 'mapping_confidence REAL NOT NULL DEFAULT 0');
  addCol('semantic_revision', 'semantic_revision INTEGER NOT NULL DEFAULT 1');
  addCol('source_profile_id', 'source_profile_id TEXT');
  addCol('source_tag', 'source_tag TEXT');
  addCol('asset_id', 'asset_id TEXT');

  // ① 一次性分配不可变身份（已有值的行不动，保证重迁幂等）
  db.exec("UPDATE field_dictionary SET semantic_id = lower(hex(randomblob(16))) WHERE semantic_id IS NULL");

  // ①-b 身份分配与不可变性由**触发器**保证，不靠调用点自觉。
  //     field_dictionary 现有四条写入路径（graph-repository.upsertField、database.ts 种子、
  //     collab-pack-service、industry-pack-service），逐个去改既侵入又必然漏掉未来新增的路径；
  //     而"不可变身份"一旦漏一次就不再是身份。故下沉到数据库层。
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_field_dict_assign_semantic_id
    AFTER INSERT ON field_dictionary
    WHEN NEW.semantic_id IS NULL
    BEGIN
      UPDATE field_dictionary SET semantic_id = lower(hex(randomblob(16)))
        WHERE field_code = NEW.field_code;
    END
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_field_dict_semantic_id_immutable
    BEFORE UPDATE OF semantic_id ON field_dictionary
    WHEN OLD.semantic_id IS NOT NULL AND NEW.semantic_id IS NOT OLD.semantic_id
    BEGIN
      SELECT RAISE(ABORT, 'semantic_id 不可变：字段语义身份一经分配不得改写');
    END
  `);

  // ② 无损兼容回填：仅对已有明确取值的旧列做逐值对应，其余留默认。
  //    ⚠ 源列必须先探再用。`variable_role` 与 `phase_hint` 都是后期追加列，
  //    **实测**在 `M4 clean-v1-to-current`（v1 fixture 整链升至 LATEST）的路径上，
  //    执行到本包时 `phase_hint` 并不存在，直接 UPDATE 会以
  //    `no such column: phase_hint` 整包回滚——即兼容映射反过来炸掉迁移本身。
  //    源列不存在时本就无可回填，跳过即可，不得让可选的回填变成必需的依赖。
  if (cols.has('variable_role')) {
    db.exec(`UPDATE field_dictionary SET decision_role = variable_role
               WHERE decision_role = 'UNKNOWN' AND variable_role IN ('MV','CV','QV','DV')`);
    db.exec(`UPDATE field_dictionary SET decision_role = 'DERIVED'
               WHERE decision_role = 'UNKNOWN' AND variable_role = 'DERIVED'`);
  }
  if (cols.has('phase_hint')) {
    db.exec(`UPDATE field_dictionary SET phase = 'LIQUID' WHERE phase = 'UNKNOWN' AND lower(phase_hint) = 'liquid'`);
    db.exec(`UPDATE field_dictionary SET phase = 'GAS'    WHERE phase = 'UNKNOWN' AND lower(phase_hint) IN ('vapor','gas')`);
  }

  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_field_dict_semantic_id ON field_dictionary(semantic_id) WHERE semantic_id IS NOT NULL');
  // 索引只建在本包自己新增的列上。`process_code` 同样是后期追加列，把它写进索引
  // 会让本包在缺该列的历史库上整包回滚（与上面 phase_hint 同型）。按工艺过滤走既有
  // 的 idx_field_process 即可，不必在此复合。
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_dict_mapping_status ON field_dictionary(mapping_status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_dict_source_scope ON field_dictionary(source_profile_id, source_tag)');

  // ③ 追加式语义修订历史。semantic_json 存整份 IndustrialFieldSemanticV1，
  //    semantic_sha256 供 G3 的失效传播按内容哈希定位受影响快照。
  db.exec(`
    CREATE TABLE IF NOT EXISTS field_semantic_revisions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      semantic_id     TEXT NOT NULL,
      field_code      TEXT NOT NULL,
      revision        INTEGER NOT NULL CHECK(revision>=1),
      semantic_json   TEXT NOT NULL CHECK(json_valid(semantic_json) AND json_type(semantic_json)='object'),
      semantic_sha256 TEXT NOT NULL CHECK(length(semantic_sha256)=64),
      change_reason   TEXT NOT NULL,
      changed_by      TEXT NOT NULL,
      changed_at      TEXT NOT NULL,
      UNIQUE(semantic_id, revision),
      FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_semantic_revisions_field ON field_semantic_revisions(field_code, revision DESC)');

  verifyV70IndustrialSemantics(db);
}

function verifyV70IndustrialSemantics(db: Database.Database): void {
  const context = '[v70]';
  const cols = new Set(
    (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name)
  );
  for (const c of [
    'semantic_id', 'quantity_kind', 'canonical_unit', 'value_semantics', 'instrument_role', 'decision_role',
    'medium', 'phase', 'basis_mass_or_molar', 'basis_dry_or_wet', 'basis_actual_or_standard',
    'basis_ref_temperature_c', 'basis_ref_pressure_kpa', 'sampling_period_s', 'expected_lag_min_s',
    'expected_lag_max_s', 'control_relation', 'mapping_status', 'mapping_confidence', 'semantic_revision',
    'source_profile_id', 'source_tag', 'asset_id',
  ]) {
    if (!cols.has(c)) throw new MigrationError(`${context} field_dictionary 缺列 ${c}`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_semantic_revisions'").get()) {
    throw new MigrationError(`${context} 语义修订表缺失`);
  }
  for (const trigger of ['trg_field_dict_assign_semantic_id', 'trg_field_dict_semantic_id_immutable']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 身份触发器缺失：${trigger}`);
    }
  }
  // 不变式 1：每个字段都必须有不可变身份，且身份全局唯一。
  const noIdentity = db.prepare('SELECT COUNT(*) AS n FROM field_dictionary WHERE semantic_id IS NULL').get() as { n: number };
  if (noIdentity.n > 0) throw new MigrationError(`${context} 存在 ${noIdentity.n} 个字段未分配 semantic_id`);
  const dupIdentity = db.prepare(`SELECT COUNT(*) AS n FROM (
    SELECT semantic_id FROM field_dictionary GROUP BY semantic_id HAVING COUNT(*) > 1)`).get() as { n: number };
  if (dupIdentity.n > 0) throw new MigrationError(`${context} 存在 ${dupIdentity.n} 个重复 semantic_id`);
  // 不变式 2：枚举列不得出现规范外取值（回填错误会在此 loud 失败，不静默带病运行）。
  const badEnum = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary WHERE
       quantity_kind NOT IN ('TEMPERATURE','PRESSURE','MASS_FLOW','MOLAR_FLOW','VOLUME_FLOW','MASS','VOLUME','LEVEL','COMPOSITION','DENSITY','VISCOSITY','ENERGY','POWER','DURATION','RATIO','COUNT','CURRENCY','DIMENSIONLESS','UNKNOWN')
    OR value_semantics NOT IN ('INSTANT','RATE','TOTAL','LAB_RESULT','STATE','SETPOINT')
    OR instrument_role NOT IN ('PV','SP','OP','MODE','NONE')
    OR decision_role   NOT IN ('MV','CV','QV','DV','STATE','DERIVED','UNKNOWN')
    OR phase           NOT IN ('GAS','LIQUID','SOLID','MULTIPHASE','UNKNOWN')
    OR mapping_status  NOT IN ('DRAFT','APPROVED','AMBIGUOUS','REVOKED')
    OR control_relation NOT IN ('CASCADE_PRIMARY','CASCADE_SECONDARY','RATIO','FEEDFORWARD','SPLIT_RANGE','OVERRIDE','NONE')`).get() as { n: number };
  if (badEnum.n > 0) throw new MigrationError(`${context} 存在 ${badEnum.n} 行语义枚举取值越界`);
  // 不变式 3：声明为标准状态却缺参比温压 → 该字段进衡算必然算错，迁移期就拦。
  const badStandard = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
     WHERE basis_actual_or_standard = 'STANDARD'
       AND (basis_ref_temperature_c IS NULL OR basis_ref_pressure_kpa IS NULL)`).get() as { n: number };
  if (badStandard.n > 0) throw new MigrationError(`${context} 存在 ${badStandard.n} 行声明标准状态但缺参比温压`);
  // 不变式 4：置信度必须是 0~1 的有限数。
  const badConfidence = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
     WHERE mapping_confidence < 0 OR mapping_confidence > 1 OR semantic_revision < 1`).get() as { n: number };
  if (badConfidence.n > 0) throw new MigrationError(`${context} 存在 ${badConfidence.n} 行映射置信度或修订号越界`);
}

/**
 * 供 TC62-SEM-027 直接在最小结构库上执行 v70 的测试入口。
 *
 * 存在理由：v70 的自足性（不依赖 `variable_role`/`phase_hint`/`process_code` 等可选旧列）
 * 是本包踩过的真实坑，必须由专项用例直接断言，而不是等主回归的整链演练间接暴露。
 * 不用于生产路径——生产迁移一律走 `finalizeMigrationBaseline`。
 */
export function migrateV70ForTest(db: Database.Database): void {
  migrateV70IndustrialSemantics(db);
}

/**
 * v71 · V6.2 G3 版本与哈希契约。
 *
 * 本包**只新建表**，不读任何既有列，因此在任何历史链路上都自足
 * （v70 的教训：引用后期 ALTER 追加列会让整包在老库上回滚）。
 * 唯一触碰既有表的是给 `decision_run_manifests` 追加一列外键式引用，
 * 且在追加前先探表存在与列是否已有。
 *
 * 身份约束下沉到 CHECK 与触发器，而不是靠服务层自觉：
 * `artifact_uid` 由 `kind@scope#sha256` 三段推导，CHECK 直接钉死这个等式，
 * 于是任何绕过服务层的裸 INSERT 也造不出身份与内容不符的行。
 */
function migrateV71ArtifactVersionContract(db: Database.Database): void {
  const KINDS = "'GRAPH_REVISION','FIELD_SEMANTIC_SET','UNIT_SET','CONSTRAINT_SET','FEATURE_SCHEMA','MECHANISM_SCHEMA','EVIDENCE_SNAPSHOT','COMPILER_MANIFEST','DECISION_RECEIPT'";

  db.exec(`CREATE TABLE IF NOT EXISTS artifact_versions (
    artifact_uid        TEXT PRIMARY KEY,
    kind                TEXT NOT NULL,
    scope_key           TEXT NOT NULL,
    content_sha256      TEXT NOT NULL,
    content_json        TEXT,
    business_ref        TEXT,
    status              TEXT NOT NULL DEFAULT 'ACTIVE',
    superseded_by       TEXT,
    created_by          TEXT NOT NULL,
    created_at          TEXT NOT NULL,
    invalidation_id     TEXT,
    invalidated_at      TEXT,
    invalidation_reason TEXT,
    CHECK (kind IN (${KINDS})),
    CHECK (status IN ('ACTIVE','SUPERSEDED','STALE','REVOKED')),
    CHECK (length(content_sha256) = 64),
    CHECK (length(trim(scope_key)) > 0),
    CHECK (content_json IS NULL OR json_valid(content_json)),
    CHECK (artifact_uid = kind || '@' || scope_key || '#' || content_sha256)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_versions_kind_scope
    ON artifact_versions(kind, scope_key, status)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_versions_business_ref
    ON artifact_versions(business_ref)`);

  // 依赖边只登记"下游钉了哪个上游"。种类层面的合法性（是否为已声明的直接上游）
  // 由 `artifact-version.ts` 的 DAG 在服务层判定——把九种类的邻接表塞进 CHECK
  // 会让每次契约演进都要改迁移，得不偿失；库层只保证不自指、不悬挂。
  db.exec(`CREATE TABLE IF NOT EXISTS artifact_dependency_edges (
    downstream_uid TEXT NOT NULL,
    upstream_uid   TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    PRIMARY KEY (downstream_uid, upstream_uid),
    CHECK (downstream_uid <> upstream_uid),
    FOREIGN KEY (downstream_uid) REFERENCES artifact_versions(artifact_uid),
    FOREIGN KEY (upstream_uid)   REFERENCES artifact_versions(artifact_uid)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_edges_upstream
    ON artifact_dependency_edges(upstream_uid)`);

  db.exec(`CREATE TABLE IF NOT EXISTS artifact_invalidations (
    invalidation_id TEXT PRIMARY KEY,
    root_uid        TEXT NOT NULL,
    trigger         TEXT NOT NULL,
    target_status   TEXT NOT NULL,
    reason          TEXT NOT NULL,
    impact_json     TEXT NOT NULL,
    impact_sha256   TEXT NOT NULL,
    actor           TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    CHECK (target_status IN ('STALE','REVOKED')),
    CHECK (json_valid(impact_json)),
    CHECK (length(impact_sha256) = 64)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_artifact_invalidations_root
    ON artifact_invalidations(root_uid, created_at)`);

  // ── 不可变性与状态单调性：三条触发器 ──────────────────────────────────────
  // 与 G2 的 semantic_id 同一思路：身份与内容的保证不能依赖"所有写入方都记得走服务层"，
  // 漏一次就不再是保证。可变的只有状态列与失效登记列。
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_artifact_version_immutable
    BEFORE UPDATE OF artifact_uid, kind, scope_key, content_sha256, content_json, created_by, created_at
    ON artifact_versions
    WHEN OLD.artifact_uid IS NOT NEW.artifact_uid
      OR OLD.kind IS NOT NEW.kind
      OR OLD.scope_key IS NOT NEW.scope_key
      OR OLD.content_sha256 IS NOT NEW.content_sha256
      OR OLD.content_json IS NOT NEW.content_json
      OR OLD.created_by IS NOT NEW.created_by
      OR OLD.created_at IS NOT NEW.created_at
    BEGIN
      SELECT RAISE(ABORT, '工件版本的身份与内容不可变：改内容必须注册新版本');
    END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_artifact_version_no_reactivate
    BEFORE UPDATE OF status ON artifact_versions
    WHEN NEW.status = 'ACTIVE' AND OLD.status <> 'ACTIVE'
    BEGIN
      SELECT RAISE(ABORT, '工件状态不得回到 ACTIVE：失效后重新生效只能表达为注册新版本');
    END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_artifact_version_revoked_terminal
    BEFORE UPDATE OF status ON artifact_versions
    WHEN OLD.status = 'REVOKED' AND NEW.status <> 'REVOKED'
    BEGIN
      SELECT RAISE(ABORT, 'REVOKED 是终态：被撤销的工件不得降级为 STALE 或 SUPERSEDED');
    END`);

  // ── 既有清单接入 DAG ────────────────────────────────────────────────────────
  // `decision_run_manifests` 是 COMPILER_MANIFEST 的存量形态。补一列指向工件登记，
  // 让"这次运行钉了哪套定义"可从既有表直达 DAG，而不是再建一张平行清单表。
  const hasManifests = !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_run_manifests'"
  ).get();
  if (hasManifests) {
    const cols = new Set(
      (db.prepare('PRAGMA table_info(decision_run_manifests)').all() as Array<{ name: string }>).map(c => c.name)
    );
    if (!cols.has('compiler_artifact_uid')) {
      db.exec('ALTER TABLE decision_run_manifests ADD COLUMN compiler_artifact_uid TEXT');
    }
  }

  verifyV71ArtifactVersionContract(db);
}

function verifyV71ArtifactVersionContract(db: Database.Database): void {
  const context = '[v71]';
  for (const table of ['artifact_versions', 'artifact_dependency_edges', 'artifact_invalidations']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) {
      throw new MigrationError(`${context} 缺表 ${table}`);
    }
  }
  for (const trigger of [
    'trg_artifact_version_immutable',
    'trg_artifact_version_no_reactivate',
    'trg_artifact_version_revoked_terminal',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺触发器 ${trigger}`);
    }
  }
  // 不变式：身份必须等于 kind@scope#sha256（CHECK 已钉死，这里对存量数据再验一次，
  // 因为 CHECK 只在写入时生效，从旧备份恢复的库不会被重新校验）。
  const badUid = db.prepare(`SELECT COUNT(*) AS n FROM artifact_versions
     WHERE artifact_uid <> kind || '@' || scope_key || '#' || content_sha256`).get() as { n: number };
  if (badUid.n > 0) throw new MigrationError(`${context} 存在 ${badUid.n} 行工件身份与内容不符`);
  // 不变式：依赖边不得悬挂——悬挂边会让失效传播漏掉真实下游。
  const dangling = db.prepare(`SELECT COUNT(*) AS n FROM artifact_dependency_edges e
     WHERE NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_uid = e.downstream_uid)
        OR NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_uid = e.upstream_uid)`).get() as { n: number };
  if (dangling.n > 0) throw new MigrationError(`${context} 存在 ${dangling.n} 条悬挂依赖边`);
}

/** 供专项直接在最小结构库上验证 v71 自足性的测试入口（同 v70 的理由）。 */
export function migrateV71ForTest(db: Database.Database): void {
  migrateV71ArtifactVersionContract(db);
}

function migrateV72Governance(db: Database.Database): void {
  const context = '[v72]';
  const tableExists = (name: string): boolean => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
  const columns = (name: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!tableExists(table) || columns(table).has(column)) return;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  db.exec(`CREATE TABLE IF NOT EXISTS governance_acl_grants (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    business_duty TEXT NOT NULL CHECK(business_duty IN (
      'PROCESS_ENGINEER','ANALYST','MODEL_TRAINER','MODEL_VALIDATOR',
      'MODEL_ACTIVATOR','SAFETY_REVIEWER','DECISION_APPROVER','AUDITOR'
    )),
    action TEXT NOT NULL CHECK(action IN (
      'READ','CREATE','EDIT','SUBMIT','REVIEW','APPROVE','VALIDATE','ACTIVATE','EXECUTE','EXPORT','DELETE'
    )),
    resource_type TEXT NOT NULL CHECK(resource_type IN (
      'PRODUCTION_BATCH','GRAPH_REVISION','FIELD_SEMANTIC','MECHANISM_ASSERTION','CAUSAL_ASSERTION',
      'MODEL_VALIDATION','DECISION_CANDIDATE','DECISION','EXPORT','CONFIGURATION_CHANGE_SET'
    )),
    resource_id TEXT NOT NULL CHECK(length(trim(resource_id)) > 0),
    site_code TEXT CHECK(site_code IS NULL OR length(trim(site_code)) > 0),
    plant_code TEXT CHECK(plant_code IS NULL OR length(trim(plant_code)) > 0),
    process_code TEXT CHECK(process_code IS NULL OR length(trim(process_code)) > 0),
    batch_id TEXT CHECK(batch_id IS NULL OR length(trim(batch_id)) > 0),
    granted_by_user_id INTEGER NOT NULL,
    granted_at TEXT NOT NULL,
    revoked_at TEXT,
    revoke_reason TEXT,
    CHECK(resource_id <> '*' OR site_code IS NOT NULL OR plant_code IS NOT NULL OR process_code IS NOT NULL OR batch_id IS NOT NULL),
    FOREIGN KEY(user_id) REFERENCES users(id),
    FOREIGN KEY(granted_by_user_id) REFERENCES users(id)
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_governance_acl_active
    ON governance_acl_grants(
      user_id,business_duty,action,resource_type,resource_id,
      COALESCE(site_code,''),COALESCE(plant_code,''),COALESCE(process_code,''),COALESCE(batch_id,'')
    ) WHERE revoked_at IS NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_governance_acl_lookup
    ON governance_acl_grants(user_id,action,resource_type,resource_id,revoked_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_governance_acl_scope
    ON governance_acl_grants(process_code,batch_id,plant_code,site_code)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_governance_grant_immutable
    BEFORE UPDATE OF user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at
    ON governance_acl_grants
    BEGIN SELECT RAISE(ABORT, 'GOV_GRANT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_governance_conflicting_model_duties
    BEFORE INSERT ON governance_acl_grants
    WHEN (
      NEW.business_duty='MODEL_TRAINER' AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR')
      )
    ) OR (
      NEW.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR') AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty='MODEL_TRAINER'
      )
    ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_governance_revocation_terminal
    BEFORE UPDATE OF revoked_at,revoke_reason ON governance_acl_grants
    WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason))=0
    BEGIN SELECT RAISE(ABORT, 'GOV_REVOCATION_TERMINAL'); END`);

  // 配置域扩展只扩工作流外壳；G4 不创建图谱/机理/因果业务真相表。
  if (tableExists('configuration_change_items')) {
    const expected = ['id', 'change_set_id', 'configuration_domain', 'target_key', 'before_json', 'after_json', 'created_at'];
    const actual = [...columns('configuration_change_items')];
    if (actual.join('|') !== expected.join('|')) {
      throw new MigrationError(`${context} configuration_change_items 结构漂移，拒绝重建`);
    }
    db.exec('DROP TABLE IF EXISTS configuration_change_items_v72');
    db.exec(`CREATE TABLE configuration_change_items_v72 (
      id TEXT PRIMARY KEY,
      change_set_id TEXT NOT NULL,
      configuration_domain TEXT NOT NULL CHECK(configuration_domain IN (
        'RULE','CONSTRAINT_RULE','INDUSTRIAL_LIMIT','FIELD_CLASSIFICATION','ECONOMIC_PRICE_BOOK',
        'GRAPH_REVISION','FIELD_SEMANTIC','MECHANISM_ASSERTION','CAUSAL_ASSERTION','MODEL_QUALIFICATION'
      )),
      target_key TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(change_set_id) REFERENCES configuration_change_sets(id)
    )`);
    db.exec(`INSERT INTO configuration_change_items_v72
      (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
      SELECT id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at
      FROM configuration_change_items`);
    db.exec('DROP TABLE configuration_change_items');
    db.exec('ALTER TABLE configuration_change_items_v72 RENAME TO configuration_change_items');
    db.exec('CREATE INDEX idx_config_change_items_set ON configuration_change_items(change_set_id)');
  }

  addColumn('configuration_change_sets', 'site_code', 'site_code TEXT');
  addColumn('configuration_change_sets', 'plant_code', 'plant_code TEXT');
  addColumn('configuration_change_sets', 'process_code', 'process_code TEXT');
  addColumn('configuration_change_sets', 'batch_id', 'batch_id TEXT');
  addColumn('model_qualifications', 'assessed_by_user_id', 'assessed_by_user_id INTEGER');
  addColumn('model_validation_runs', 'executed_by_user_id', 'executed_by_user_id INTEGER');
  addColumn('production_evidence_snapshots', 'derivation_source',
    "derivation_source TEXT NOT NULL DEFAULT 'UNVERIFIED_LEGACY_INPUT'");
  addColumn('production_evidence_snapshots', 'derived_model_registry_id', 'derived_model_registry_id INTEGER');

  if (tableExists('configuration_change_sets')) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_config_changeset_no_self_review
      BEFORE UPDATE OF reviewed_by_user_id ON configuration_change_sets
      WHEN NEW.requires_four_eyes=1 AND NEW.requested_by_user_id IS NOT NULL
       AND NEW.reviewed_by_user_id=NEW.requested_by_user_id
      BEGIN SELECT RAISE(ABORT, 'GOV_AUTHOR_REVIEWER_SEPARATION'); END`);
  }
  const registryCols = tableExists('ml_model_registry') ? columns('ml_model_registry') : new Set<string>();
  const runCols = tableExists('model_training_runs') ? columns('model_training_runs') : new Set<string>();
  if (registryCols.has('training_run_evidence_id') && registryCols.has('validated_by_user_id')
    && registryCols.has('activated_by_user_id') && runCols.has('created_by_user_id')) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_trainer_not_validator
      BEFORE UPDATE OF validated_by_user_id ON ml_model_registry
      WHEN NEW.validated_by_user_id IS NOT NULL AND NEW.validated_by_user_id=(
        SELECT created_by_user_id FROM model_training_runs WHERE id=NEW.training_run_evidence_id
      ) BEGIN SELECT RAISE(ABORT, 'GOV_TRAINER_VALIDATOR_SEPARATION'); END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_trainer_not_activator
      BEFORE UPDATE OF activated_by_user_id ON ml_model_registry
      WHEN NEW.activated_by_user_id IS NOT NULL AND NEW.activated_by_user_id=(
        SELECT created_by_user_id FROM model_training_runs WHERE id=NEW.training_run_evidence_id
      ) BEGIN SELECT RAISE(ABORT, 'GOV_TRAINER_ACTIVATOR_SEPARATION'); END`);
  }

  requireExactColumns(db, context, 'governance_acl_grants', [
    'id', 'user_id', 'business_duty', 'action', 'resource_type', 'resource_id',
    'site_code', 'plant_code', 'process_code', 'batch_id', 'granted_by_user_id',
    'granted_at', 'revoked_at', 'revoke_reason',
  ]);
  requireForeignKeys(db, context, 'governance_acl_grants', [
    { parent: 'users', from: 'user_id' }, { parent: 'users', from: 'granted_by_user_id' },
  ]);
  const governanceSql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  for (const token of ['MODEL_TRAINER', 'GRAPH_REVISION', "resource_id <> '*'", 'length(trim(resource_id)) > 0']) {
    if (!governanceSql.includes(token)) throw new MigrationError(`${context} governance_acl_grants 缺少约束 ${token}`);
  }
  for (const index of ['ux_governance_acl_active', 'idx_governance_acl_lookup', 'idx_governance_acl_scope']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(index)) {
      throw new MigrationError(`${context} 缺索引 ${index}`);
    }
  }
  for (const trigger of [
    'trg_governance_grant_immutable', 'trg_governance_conflicting_model_duties',
    'trg_governance_revocation_terminal',
  ]) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺触发器 ${trigger}`);
    }
  }
}

function migrateV73ReconciliationV2(db: Database.Database): void {
  const context = '[v73]';
  const tableExists = (name: string): boolean => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
  const columns = (name: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  for (const table of ['reconciliation_models', 'reconciliation_runs', 'field_type_dimensions', 'unit_conversions', 'governance_acl_grants']) {
    if (!tableExists(table)) throw new MigrationError(`${context} 缺少前置表 ${table}`);
  }

  const governanceSql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='governance_acl_grants'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!governanceSql.includes('RECONCILIATION_MODEL')) {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_governance_grant_immutable;
      DROP TRIGGER IF EXISTS trg_governance_conflicting_model_duties;
      DROP TRIGGER IF EXISTS trg_governance_revocation_terminal;
      DROP INDEX IF EXISTS ux_governance_acl_active;
      DROP INDEX IF EXISTS idx_governance_acl_lookup;
      DROP INDEX IF EXISTS idx_governance_acl_scope;
      DROP TABLE IF EXISTS governance_acl_grants_v72;
      ALTER TABLE governance_acl_grants RENAME TO governance_acl_grants_v72;
      CREATE TABLE governance_acl_grants (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        business_duty TEXT NOT NULL CHECK(business_duty IN (
          'PROCESS_ENGINEER','ANALYST','MODEL_TRAINER','MODEL_VALIDATOR',
          'MODEL_ACTIVATOR','SAFETY_REVIEWER','DECISION_APPROVER','AUDITOR'
        )),
        action TEXT NOT NULL CHECK(action IN (
          'READ','CREATE','EDIT','SUBMIT','REVIEW','APPROVE','VALIDATE','ACTIVATE','EXECUTE','EXPORT','DELETE'
        )),
        resource_type TEXT NOT NULL CHECK(resource_type IN (
          'PRODUCTION_BATCH','GRAPH_REVISION','FIELD_SEMANTIC','MECHANISM_ASSERTION','CAUSAL_ASSERTION',
          'MODEL_VALIDATION','RECONCILIATION_MODEL','DECISION_CANDIDATE','DECISION','EXPORT','CONFIGURATION_CHANGE_SET'
        )),
        resource_id TEXT NOT NULL CHECK(length(trim(resource_id)) > 0),
        site_code TEXT CHECK(site_code IS NULL OR length(trim(site_code)) > 0),
        plant_code TEXT CHECK(plant_code IS NULL OR length(trim(plant_code)) > 0),
        process_code TEXT CHECK(process_code IS NULL OR length(trim(process_code)) > 0),
        batch_id TEXT CHECK(batch_id IS NULL OR length(trim(batch_id)) > 0),
        granted_by_user_id INTEGER NOT NULL,
        granted_at TEXT NOT NULL,
        revoked_at TEXT,
        revoke_reason TEXT,
        CHECK(resource_id <> '*' OR site_code IS NOT NULL OR plant_code IS NOT NULL OR process_code IS NOT NULL OR batch_id IS NOT NULL),
        FOREIGN KEY(user_id) REFERENCES users(id),
        FOREIGN KEY(granted_by_user_id) REFERENCES users(id)
      );
      INSERT INTO governance_acl_grants
        (id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
         granted_by_user_id,granted_at,revoked_at,revoke_reason)
        SELECT id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
          granted_by_user_id,granted_at,revoked_at,revoke_reason
        FROM governance_acl_grants_v72;
      DROP TABLE governance_acl_grants_v72;
      CREATE UNIQUE INDEX ux_governance_acl_active
        ON governance_acl_grants(
          user_id,business_duty,action,resource_type,resource_id,
          COALESCE(site_code,''),COALESCE(plant_code,''),COALESCE(process_code,''),COALESCE(batch_id,'')
        ) WHERE revoked_at IS NULL;
      CREATE INDEX idx_governance_acl_lookup
        ON governance_acl_grants(user_id,action,resource_type,resource_id,revoked_at);
      CREATE INDEX idx_governance_acl_scope
        ON governance_acl_grants(process_code,batch_id,plant_code,site_code);
      CREATE TRIGGER trg_governance_grant_immutable
        BEFORE UPDATE OF user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at
        ON governance_acl_grants
        BEGIN SELECT RAISE(ABORT, 'GOV_GRANT_IMMUTABLE'); END;
      CREATE TRIGGER trg_governance_conflicting_model_duties
        BEFORE INSERT ON governance_acl_grants
        WHEN (
          NEW.business_duty='MODEL_TRAINER' AND EXISTS (
            SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
              AND g.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR')
          )
        ) OR (
          NEW.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR') AND EXISTS (
            SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
              AND g.business_duty='MODEL_TRAINER'
          )
        ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END;
      CREATE TRIGGER trg_governance_revocation_terminal
        BEFORE UPDATE OF revoked_at,revoke_reason ON governance_acl_grants
        WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
          OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason))=0
        BEGIN SELECT RAISE(ABORT, 'GOV_REVOCATION_TERMINAL'); END;
    `);
  }

  addColumn('reconciliation_models', 'contract_version',
    "contract_version INTEGER NOT NULL DEFAULT 1 CHECK(contract_version IN (1,2))");
  addColumn('reconciliation_models', 'balance_kind',
    "balance_kind TEXT NOT NULL DEFAULT 'MATERIAL' CHECK(balance_kind IN ('MATERIAL','ENERGY'))");
  addColumn('reconciliation_models', 'system_boundary', 'system_boundary TEXT');
  addColumn('reconciliation_models', 'definition_v2_json', 'definition_v2_json TEXT');
  addColumn('reconciliation_models', 'applicable_modes_json', 'applicable_modes_json TEXT');
  addColumn('reconciliation_models', 'applicable_cycle_phases_json', 'applicable_cycle_phases_json TEXT');
  addColumn('reconciliation_models', 'valid_from', 'valid_from TEXT');
  addColumn('reconciliation_models', 'valid_until', 'valid_until TEXT');
  addColumn('reconciliation_models', 'definition_sha256', 'definition_sha256 TEXT');
  addColumn('reconciliation_models', 'requested_by', 'requested_by TEXT');
  addColumn('reconciliation_models', 'requested_by_user_id', 'requested_by_user_id INTEGER');
  addColumn('reconciliation_models', 'approved_by_user_id', 'approved_by_user_id INTEGER');
  addColumn('reconciliation_models', 'approval_note', 'approval_note TEXT');
  addColumn('reconciliation_models', 'model_series_id', 'model_series_id TEXT');
  addColumn('reconciliation_models', 'supersedes_model_id', 'supersedes_model_id TEXT');
  db.exec(`UPDATE reconciliation_models SET model_series_id=id
    WHERE model_series_id IS NULL OR length(trim(model_series_id))=0`);

  addColumn('reconciliation_runs', 'classification', `classification TEXT CHECK(classification IS NULL OR classification IN (
    'PASSED','DATA_ISSUE','INSTRUMENT_SUSPECT','PROCESS_IMBALANCE','NOT_OBSERVABLE'))`);
  addColumn('reconciliation_runs', 'diagnostics_json', 'diagnostics_json TEXT');
  addColumn('reconciliation_runs', 'evidence_json', 'evidence_json TEXT');
  addColumn('reconciliation_runs', 'model_version', 'model_version INTEGER');
  addColumn('reconciliation_runs', 'model_definition_sha256', 'model_definition_sha256 TEXT');
  addColumn('reconciliation_runs', 'window_start', 'window_start TEXT');
  addColumn('reconciliation_runs', 'window_end', 'window_end TEXT');
  addColumn('reconciliation_runs', 'operating_mode', 'operating_mode TEXT');
  addColumn('reconciliation_runs', 'cycle_phase', 'cycle_phase TEXT');

  // V6.0 的指数表已预留 N（物质的量）的运行时量纲表示，但旧 DDL 没有 n_exp 列。
  // 只扩既有注册表，不建立平行量纲或单位表。
  addColumn('field_type_dimensions', 'n_exp', 'n_exp REAL NOT NULL DEFAULT 0');
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('molar_flow', 0, 0, -1, 0, 0, 'v73', 1);
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('volume_flow', 0, 3, -1, 0, 0, 'v73', 0);
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('energy', 1, 2, -2, 0, 0, 'v73', 0);
  db.prepare(`INSERT OR IGNORE INTO field_type_dimensions
      (standard_field_type,m_exp,l_exp,t_exp,theta_exp,dimensionless,pack_id,n_exp)
    VALUES (?,?,?,?,?,?,?,?)`).run('power', 1, 2, -3, 0, 0, 'v73', 0);

  const unit = db.prepare(`INSERT OR IGNORE INTO unit_conversions
    (from_unit,to_unit,factor,offset,dimension,pack_id) VALUES (?,?,?,?,?,'v73')`);
  for (const row of [
    ['mol/h', 'mol/h', 1, 0, 'molar_flow'], ['kmol/h', 'mol/h', 1000, 0, 'molar_flow'],
    ['m3/h', 'm3/h', 1, 0, 'volume_flow'], ['nm3/h', 'm3/h', 1, 0, 'volume_flow'],
    ['kg/m3', 'kg/m3', 1, 0, 'density'], ['g/cm3', 'kg/m3', 1000, 0, 'density'],
    ['g/ml', 'kg/m3', 1000, 0, 'density'],
    ['fraction', 'fraction', 1, 0, 'ratio'], ['%', 'fraction', 0.01, 0, 'ratio'],
    ['kj', 'kj', 1, 0, 'energy'], ['mj', 'kj', 1000, 0, 'energy'],
    ['gj', 'kj', 1_000_000, 0, 'energy'], ['kwh', 'kj', 3600, 0, 'energy'],
    ['kw', 'kw', 1, 0, 'power'], ['mw', 'kw', 1000, 0, 'power'],
    ['kj/h', 'kw', 1 / 3600, 0, 'power'],
  ] as Array<[string, string, number, number, string]>) unit.run(...row);

  db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_models_v2
    ON reconciliation_models(process_code,contract_version,status,valid_until)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_models_series
    ON reconciliation_models(model_series_id,version DESC)`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_series_version
    ON reconciliation_models(model_series_id,version) WHERE contract_version=2`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_series_active
    ON reconciliation_models(model_series_id) WHERE contract_version=2 AND status='active'`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_series_draft
    ON reconciliation_models(model_series_id) WHERE contract_version=2 AND status='draft'`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_reconciliation_models_supersedes
    ON reconciliation_models(supersedes_model_id)
    WHERE contract_version=2 AND supersedes_model_id IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_classification
    ON reconciliation_runs(batch_id,classification,created_at)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_active_contract
    BEFORE INSERT ON reconciliation_models
    WHEN NEW.contract_version=2 AND NEW.status='active' AND (
      NEW.approved_by IS NULL OR length(trim(NEW.approved_by))=0 OR NEW.approved_at IS NULL
      OR NEW.requested_by_user_id IS NULL OR NEW.approved_by_user_id IS NULL
      OR NEW.requested_by_user_id=NEW.approved_by_user_id
      OR NEW.system_boundary IS NULL OR length(trim(NEW.system_boundary))=0
      OR NEW.definition_v2_json IS NULL OR NEW.definition_sha256 IS NULL
      OR length(NEW.definition_sha256)<>64 OR NEW.valid_from IS NULL OR NEW.valid_until IS NULL
      OR julianday(NEW.valid_from) IS NULL OR julianday(NEW.valid_until) IS NULL
      OR julianday(NEW.valid_from)>=julianday(NEW.valid_until)
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVAL_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_update_contract
    BEFORE UPDATE ON reconciliation_models
    WHEN NEW.contract_version=2 AND NEW.status='active' AND (
      NEW.approved_by IS NULL OR length(trim(NEW.approved_by))=0 OR NEW.approved_at IS NULL
      OR NEW.requested_by_user_id IS NULL OR NEW.approved_by_user_id IS NULL
      OR NEW.requested_by_user_id=NEW.approved_by_user_id
      OR NEW.system_boundary IS NULL OR length(trim(NEW.system_boundary))=0
      OR NEW.definition_v2_json IS NULL OR NEW.definition_sha256 IS NULL
      OR length(NEW.definition_sha256)<>64 OR NEW.valid_from IS NULL OR NEW.valid_until IS NULL
      OR julianday(NEW.valid_from) IS NULL OR julianday(NEW.valid_until) IS NULL
      OR julianday(NEW.valid_from)>=julianday(NEW.valid_until)
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVAL_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_version_monotonic
    BEFORE UPDATE OF definition_sha256,definition_v2_json ON reconciliation_models
    WHEN OLD.contract_version=2 AND NEW.definition_sha256<>OLD.definition_sha256 AND NEW.version<=OLD.version
    BEGIN SELECT RAISE(ABORT, 'BAL_V2_VERSION_NOT_INCREMENTED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_revision_insert
    BEFORE INSERT ON reconciliation_models
    WHEN NEW.contract_version=2 AND (
      NEW.model_series_id IS NULL OR length(trim(NEW.model_series_id))=0
      OR (NEW.supersedes_model_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM reconciliation_models previous
        WHERE previous.id=NEW.supersedes_model_id
          AND previous.contract_version=2
          AND previous.model_series_id=NEW.model_series_id
          AND previous.version<NEW.version
      ))
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_REVISION_CHAIN_INVALID'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_revision_update
    BEFORE UPDATE OF model_series_id,supersedes_model_id ON reconciliation_models
    WHEN OLD.contract_version=2 AND (
      NEW.model_series_id IS NULL OR length(trim(NEW.model_series_id))=0
      OR NEW.model_series_id<>OLD.model_series_id
      OR NEW.supersedes_model_id IS NOT OLD.supersedes_model_id
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_REVISION_CHAIN_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_reconciliation_v2_approved_immutable
    BEFORE UPDATE OF process_code,name,version,input_definition_json,output_definition_json,
      inventory_definition_json,loss_definition_json,tolerance,contract_version,balance_kind,
      system_boundary,definition_v2_json,applicable_modes_json,applicable_cycle_phases_json,
      valid_from,valid_until,definition_sha256,requested_by,requested_by_user_id,
      model_series_id,supersedes_model_id
    ON reconciliation_models
    WHEN OLD.contract_version=2 AND OLD.status IN ('active','inactive')
    BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVED_REVISION_IMMUTABLE'); END`);

  for (const [table, required] of [
    ['reconciliation_models', ['contract_version','balance_kind','system_boundary','definition_v2_json','valid_from','valid_until','definition_sha256',
      'requested_by','requested_by_user_id','approved_by_user_id','approval_note','model_series_id','supersedes_model_id']],
    ['reconciliation_runs', ['classification','diagnostics_json','evidence_json','model_version','model_definition_sha256','window_start','window_end','operating_mode','cycle_phase']],
  ] as Array<[string, string[]]>) {
    const actual = columns(table);
    for (const column of required) if (!actual.has(column)) throw new MigrationError(`${context} ${table} 缺列 ${column}`);
  }
}

/**
 * v74 · V6.2 C1 权威生产证据快照 v2。
 *
 * 只扩展既有 `production_evidence_snapshots`；大对象继续冻结在 evidence_json，
 * 可检索身份/时间窗/四根锚/生命周期提升为列。`graph_snapshot_id` 仅作 nullable
 * legacy 兼容位：G3 已证明 graph_snapshots 是死表，v2 写入必须保持 NULL。
 */
function migrateV74ProductionEvidenceSnapshotV2(db: Database.Database): void {
  const context = '[v74]';
  const tableExists = (name: string): boolean => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
  const columns = (name: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  for (const table of [
    'production_evidence_snapshots', 'analysis_tasks', 'production_batches',
    'artifact_versions', 'artifact_dependency_edges', 'decision_run_manifests',
  ]) {
    if (!tableExists(table)) throw new MigrationError(`${context} 缺少前置表 ${table}`);
  }

  addColumn('production_evidence_snapshots', 'snapshot_contract_version',
    'snapshot_contract_version INTEGER NOT NULL DEFAULT 1 CHECK(snapshot_contract_version IN (1,2))');
  addColumn('production_evidence_snapshots', 'process_code', 'process_code TEXT');
  addColumn('production_evidence_snapshots', 'evidence_window_start', 'evidence_window_start TEXT');
  addColumn('production_evidence_snapshots', 'evidence_window_end', 'evidence_window_end TEXT');
  addColumn('production_evidence_snapshots', 'evidence_timezone', 'evidence_timezone TEXT');
  addColumn('production_evidence_snapshots', 'graph_snapshot_id', 'graph_snapshot_id INTEGER');
  addColumn('production_evidence_snapshots', 'graph_artifact_uid', 'graph_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'graph_sha256', 'graph_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'semantic_artifact_uid', 'semantic_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'semantic_schema_sha256', 'semantic_schema_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'unit_artifact_uid', 'unit_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'unit_set_sha256', 'unit_set_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'constraint_artifact_uid', 'constraint_artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'constraint_set_sha256', 'constraint_set_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'snapshot_sha256', 'snapshot_sha256 TEXT');
  addColumn('production_evidence_snapshots', 'snapshot_status',
    "snapshot_status TEXT NOT NULL DEFAULT 'BLOCKED' CHECK(snapshot_status IN ('VALID','STALE','REVOKED','BLOCKED'))");
  addColumn('production_evidence_snapshots', 'artifact_uid', 'artifact_uid TEXT');
  addColumn('production_evidence_snapshots', 'supersedes_snapshot_id', 'supersedes_snapshot_id TEXT');
  addColumn('production_evidence_snapshots', 'superseded_by_snapshot_id', 'superseded_by_snapshot_id TEXT');
  addColumn('production_evidence_snapshots', 'published_at', 'published_at TEXT');
  addColumn('production_evidence_snapshots', 'invalidated_at', 'invalidated_at TEXT');
  addColumn('production_evidence_snapshots', 'invalidation_reason', 'invalidation_reason TEXT');

  addColumn('decision_run_manifests', 'evidence_snapshot_id', 'evidence_snapshot_id TEXT');
  addColumn('decision_run_manifests', 'evidence_snapshot_artifact_uid', 'evidence_snapshot_artifact_uid TEXT');

  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_hash
    ON production_evidence_snapshots(process_code,snapshot_sha256)
    WHERE snapshot_contract_version=2`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_artifact
    ON production_evidence_snapshots(artifact_uid)
    WHERE artifact_uid IS NOT NULL`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_production_evidence_v2_supersedes
    ON production_evidence_snapshots(supersedes_snapshot_id)
    WHERE supersedes_snapshot_id IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_v2_scope
    ON production_evidence_snapshots(process_code,batch_id,snapshot_status,published_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_decision_manifest_evidence_snapshot
    ON decision_run_manifests(evidence_snapshot_id)`);

  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_insert_contract
    BEFORE INSERT ON production_evidence_snapshots
    WHEN NEW.snapshot_contract_version=2 AND (
      NEW.task_id IS NULL OR NEW.batch_id IS NULL OR NEW.process_code IS NULL
      OR length(trim(NEW.process_code))=0
      OR NEW.evidence_window_start IS NULL OR NEW.evidence_window_end IS NULL
      OR NEW.evidence_timezone IS NULL OR length(trim(NEW.evidence_timezone))=0
      OR julianday(NEW.evidence_window_start) IS NULL OR julianday(NEW.evidence_window_end) IS NULL
      OR julianday(NEW.evidence_window_start)>=julianday(NEW.evidence_window_end)
      OR NEW.graph_snapshot_id IS NOT NULL
      OR NEW.graph_artifact_uid IS NULL OR NEW.semantic_artifact_uid IS NULL
      OR NEW.unit_artifact_uid IS NULL OR NEW.constraint_artifact_uid IS NULL
      OR NEW.graph_sha256 IS NULL OR length(NEW.graph_sha256)<>64
      OR NEW.semantic_schema_sha256 IS NULL OR length(NEW.semantic_schema_sha256)<>64
      OR NEW.unit_set_sha256 IS NULL OR length(NEW.unit_set_sha256)<>64
      OR NEW.constraint_set_sha256 IS NULL OR length(NEW.constraint_set_sha256)<>64
      OR NEW.snapshot_sha256 IS NULL OR length(NEW.snapshot_sha256)<>64
      OR NEW.artifact_uid IS NULL OR NEW.published_at IS NULL
      OR NEW.snapshot_status<>'VALID'
      OR NEW.derivation_source<>'SERVER_DB_FACTS'
      OR NEW.supersedes_snapshot_id=NEW.id
      OR (NEW.supersedes_snapshot_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM production_evidence_snapshots predecessor
        WHERE predecessor.id=NEW.supersedes_snapshot_id
          AND predecessor.snapshot_contract_version=2
          AND predecessor.process_code=NEW.process_code AND predecessor.batch_id=NEW.batch_id
          AND predecessor.superseded_by_snapshot_id IS NULL
          AND predecessor.snapshot_status<>'REVOKED'
      ))
      OR NOT EXISTS (
        SELECT 1 FROM analysis_tasks task JOIN production_batches batch ON batch.id=NEW.batch_id
        WHERE task.id=NEW.task_id AND task.production_batch_id=NEW.batch_id
          AND task.process_code=NEW.process_code AND batch.process_code=NEW.process_code
          AND lower(batch.status)='confirmed'
      )
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.graph_artifact_uid AND v.kind='GRAPH_REVISION'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.graph_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.semantic_artifact_uid AND v.kind='FIELD_SEMANTIC_SET'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.semantic_schema_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.unit_artifact_uid AND v.kind='UNIT_SET'
          AND v.content_sha256=NEW.unit_set_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.constraint_artifact_uid AND v.kind='CONSTRAINT_SET'
          AND v.scope_key=NEW.process_code AND v.content_sha256=NEW.constraint_set_sha256 AND v.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM artifact_versions v
        WHERE v.artifact_uid=NEW.artifact_uid AND v.kind='EVIDENCE_SNAPSHOT'
          AND v.content_sha256=NEW.snapshot_sha256 AND v.status='ACTIVE')
    ) BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_V2_CONTRACT_REQUIRED'); END`);

  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_content_immutable
    BEFORE UPDATE OF id,task_id,recommendation_id,batch_id,evidence_status,data_grade,model_status,
      ood_status,rule_status,safety_status,economic_status,evidence_json,created_at,derivation_source,
      derived_model_registry_id,snapshot_contract_version,process_code,evidence_window_start,
      evidence_window_end,evidence_timezone,graph_snapshot_id,graph_artifact_uid,graph_sha256,
      semantic_artifact_uid,semantic_schema_sha256,unit_artifact_uid,unit_set_sha256,
      constraint_artifact_uid,constraint_set_sha256,snapshot_sha256,artifact_uid,published_at,
      supersedes_snapshot_id
    ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_delete_immutable
    BEFORE DELETE ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_status_monotonic
    BEFORE UPDATE OF snapshot_status ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2 AND OLD.snapshot_status<>NEW.snapshot_status
      AND NOT (
        (OLD.snapshot_status='VALID' AND NEW.snapshot_status IN ('STALE','REVOKED'))
        OR (OLD.snapshot_status IN ('STALE','BLOCKED') AND NEW.snapshot_status='REVOKED')
      )
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_STATUS_TRANSITION_INVALID'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_production_evidence_v2_supersede_chain
    BEFORE UPDATE OF superseded_by_snapshot_id ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2 AND (
      OLD.superseded_by_snapshot_id IS NOT NULL OR NEW.superseded_by_snapshot_id IS NULL
      OR NEW.superseded_by_snapshot_id=OLD.id
      OR NOT EXISTS (
        SELECT 1 FROM production_evidence_snapshots successor
        WHERE successor.id=NEW.superseded_by_snapshot_id
          AND successor.snapshot_contract_version=2
          AND successor.supersedes_snapshot_id=OLD.id
          AND successor.batch_id=OLD.batch_id AND successor.process_code=OLD.process_code
      )
    ) BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_SUPERSEDE_CHAIN_INVALID'); END`);

  const required = [
    'snapshot_contract_version','process_code','evidence_window_start','evidence_window_end','evidence_timezone',
    'graph_snapshot_id','graph_artifact_uid','graph_sha256','semantic_artifact_uid','semantic_schema_sha256',
    'unit_artifact_uid','unit_set_sha256','constraint_artifact_uid','constraint_set_sha256','snapshot_sha256',
    'snapshot_status','artifact_uid','supersedes_snapshot_id','superseded_by_snapshot_id','published_at',
    'invalidated_at','invalidation_reason',
  ];
  const actual = columns('production_evidence_snapshots');
  for (const column of required) if (!actual.has(column)) throw new MigrationError(`${context} production_evidence_snapshots 缺列 ${column}`);
}

/** 供 C1 专项验证 fresh / reverse / re-forward。 */
export function migrateV74ForTest(db: Database.Database): void {
  migrateV74ProductionEvidenceSnapshotV2(db);
}

/**
 * v75 · V6.2 I3 测点语义与计量状态。
 *
 * 继续沿用 G2 的 field_dictionary / field_semantic_revisions 作为测点静态事实，
 * 沿用 V6.1 B6 的 source_profile_mappings 作为来源策略事实：authority_rank 越小
 * 越权威，substitution_order=0 表示主来源，正数表示已批准替代。所有存量值均以
 * UNKNOWN/空值或保守默认进入，迁移不猜安装位置、量程、标定有效期和来源优先级。
 */
function migrateV75MeasurementSemantics(db: Database.Database): void {
  const tableExists = (table: string): boolean => !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
  ).get(table);
  const columns = (table: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, known: Set<string>, name: string, ddl: string): void => {
    if (!known.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    known.add(name);
  };

  if (!tableExists('field_dictionary')) throw new MigrationError('[v75] field_dictionary 缺失');
  const fieldColumns = columns('field_dictionary');
  addColumn('field_dictionary', fieldColumns, 'installation_position', 'installation_position TEXT');
  addColumn('field_dictionary', fieldColumns, 'instrument_range_min', 'instrument_range_min REAL');
  addColumn('field_dictionary', fieldColumns, 'instrument_range_max', 'instrument_range_max REAL');
  addColumn('field_dictionary', fieldColumns, 'calibration_valid_from', 'calibration_valid_from TEXT');
  addColumn('field_dictionary', fieldColumns, 'calibration_valid_until', 'calibration_valid_until TEXT');
  addColumn('field_dictionary', fieldColumns, 'measurement_status', "measurement_status TEXT NOT NULL DEFAULT 'UNKNOWN'");
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_dict_measurement_status ON field_dictionary(measurement_status)');

  if (!tableExists('source_profile_mappings')) throw new MigrationError('[v75] source_profile_mappings 缺失');
  const mappingColumns = columns('source_profile_mappings');
  addColumn('source_profile_mappings', mappingColumns, 'authority_rank', 'authority_rank INTEGER NOT NULL DEFAULT 1000');
  addColumn('source_profile_mappings', mappingColumns, 'substitution_order', 'substitution_order INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_source_mappings_measurement_priority
    ON source_profile_mappings(process_code, field_code, substitution_order, authority_rank, mapping_revision DESC)`);

  verifyV75MeasurementSemantics(db);
}

/**
 * v76 · V6.2 I4。
 *
 * 稳态必需字段不能继续只靠全局 is_steady_required 表达：同一工艺的不同产品
 * 和运行工况可能需要不同的判稳字段，同时多速率/标签时滞也必须冻结为配置事实。
 * 不在迁移中猜任何现场值；空表表示尚未配置，服务端会显式降级或阻断。
 */
function migrateV76SteadyAlignment(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS steady_state_requirement_profiles (
    profile_id              TEXT PRIMARY KEY,
    process_code            TEXT NOT NULL,
    product_field_code      TEXT NOT NULL DEFAULT '',
    operating_condition_key TEXT NOT NULL DEFAULT 'DEFAULT',
    required_fields_json    TEXT NOT NULL,
    multi_rate_policy_json  TEXT NOT NULL DEFAULT '{}',
    lag_policy_json         TEXT NOT NULL DEFAULT '{}',
    feature_schema_hash     TEXT NOT NULL,
    policy_sha256           TEXT NOT NULL,
    enabled                 INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    created_at              TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(process_code, product_field_code, operating_condition_key)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_steady_requirement_process ON steady_state_requirement_profiles(process_code, enabled)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_steady_requirement_product ON steady_state_requirement_profiles(product_field_code, operating_condition_key, enabled)');
  verifyV76SteadyAlignment(db);
}

function verifyV76SteadyAlignment(db: Database.Database): void {
  const context = '[v76]';
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='steady_state_requirement_profiles'").get();
  if (!table) throw new MigrationError(`${context} steady_state_requirement_profiles 缺失`);
  const columns = new Set((db.prepare('PRAGMA table_info(steady_state_requirement_profiles)').all() as Array<{ name: string }>).map(row => row.name));
  for (const column of [
    'profile_id', 'process_code', 'product_field_code', 'operating_condition_key',
    'required_fields_json', 'multi_rate_policy_json', 'lag_policy_json',
    'feature_schema_hash', 'policy_sha256', 'enabled', 'created_at', 'updated_at',
  ]) {
    if (!columns.has(column)) throw new MigrationError(`${context} steady_state_requirement_profiles 缺列 ${column}`);
  }
  requireIndex(db, context, 'steady_state_requirement_profiles', 'idx_steady_requirement_process');
  requireIndex(db, context, 'steady_state_requirement_profiles', 'idx_steady_requirement_product');
  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM steady_state_requirement_profiles
    WHERE trim(profile_id)='' OR trim(process_code)='' OR trim(required_fields_json)=''
       OR length(policy_sha256) <> 64`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError(`${context} 存在空 profile 或非法 policy_sha256`);
}

/** 供 I4 专项验证最小结构、自足迁移与反向重迁。 */
export function migrateV76ForTest(db: Database.Database): void {
  migrateV76SteadyAlignment(db);
}

/**
 * v77 · V6.2 C6 携证据决策收据。
 *
 * 收据正文只引用既有 manifest/production evidence snapshot；历史正文和哈希
 * 不可更新或删除，人工决策变化通过新行 + supersede 指针完成。
 */
function migrateV77DecisionProof(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS decision_proof_receipts (
    receipt_id                TEXT PRIMARY KEY,
    manifest_id               INTEGER NOT NULL,
    evidence_snapshot_id     TEXT NOT NULL,
    task_id                  INTEGER NOT NULL,
    process_code             TEXT NOT NULL,
    proof_status             TEXT NOT NULL CHECK(proof_status IN ('QUALIFIED','CONDITIONAL','EXPERIMENTAL','BLOCKED')),
    human_decision_status    TEXT NOT NULL CHECK(human_decision_status IN ('PENDING','ACCEPTED','PARTIALLY_ACCEPTED','REJECTED','NOT_APPLICABLE')),
    supersedes_receipt_id    TEXT,
    superseded_by_receipt_id TEXT,
    receipt_json             TEXT NOT NULL,
    receipt_sha256           TEXT NOT NULL,
    created_by_user_id       INTEGER,
    created_by_name          TEXT NOT NULL,
    created_at               TEXT NOT NULL,
    FOREIGN KEY(manifest_id) REFERENCES decision_run_manifests(id),
    FOREIGN KEY(evidence_snapshot_id) REFERENCES production_evidence_snapshots(id),
    FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
    FOREIGN KEY(supersedes_receipt_id) REFERENCES decision_proof_receipts(receipt_id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_proof_manifest ON decision_proof_receipts(manifest_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_proof_task ON decision_proof_receipts(task_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_proof_snapshot ON decision_proof_receipts(evidence_snapshot_id)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_decision_proof_insert_contract
    BEFORE INSERT ON decision_proof_receipts
    WHEN trim(NEW.receipt_id)='' OR trim(NEW.evidence_snapshot_id)='' OR trim(NEW.process_code)=''
      OR trim(NEW.receipt_json)='' OR trim(NEW.created_by_name)=''
      OR length(NEW.receipt_sha256)<>64
      OR (NEW.supersedes_receipt_id=NEW.receipt_id)
      OR (NEW.supersedes_receipt_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM decision_proof_receipts predecessor
        WHERE predecessor.receipt_id=NEW.supersedes_receipt_id
          AND predecessor.manifest_id=NEW.manifest_id
          AND predecessor.superseded_by_receipt_id IS NULL
      ))
    BEGIN SELECT RAISE(ABORT, 'C6_DECISION_RECEIPT_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_decision_proof_immutable_update
    BEFORE UPDATE ON decision_proof_receipts
    WHEN NEW.receipt_id<>OLD.receipt_id
      OR NEW.manifest_id<>OLD.manifest_id
      OR NEW.evidence_snapshot_id<>OLD.evidence_snapshot_id
      OR NEW.task_id<>OLD.task_id
      OR NEW.process_code<>OLD.process_code
      OR NEW.proof_status<>OLD.proof_status
      OR NEW.human_decision_status<>OLD.human_decision_status
      OR NEW.supersedes_receipt_id IS NOT OLD.supersedes_receipt_id
      OR NEW.receipt_json<>OLD.receipt_json
      OR NEW.receipt_sha256<>OLD.receipt_sha256
      OR NEW.created_by_user_id IS NOT OLD.created_by_user_id
      OR NEW.created_by_name<>OLD.created_by_name
      OR NEW.created_at<>OLD.created_at
      OR OLD.superseded_by_receipt_id IS NOT NULL
      OR NEW.superseded_by_receipt_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM decision_proof_receipts successor
        WHERE successor.receipt_id=NEW.superseded_by_receipt_id
          AND successor.manifest_id=OLD.manifest_id
          AND successor.supersedes_receipt_id=OLD.receipt_id
      )
    BEGIN SELECT RAISE(ABORT, 'C6_DECISION_RECEIPT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_decision_proof_immutable_delete
    BEFORE DELETE ON decision_proof_receipts
    BEGIN SELECT RAISE(ABORT, 'C6_DECISION_RECEIPT_IMMUTABLE'); END`);
  verifyV77DecisionProof(db);
}

function verifyV77DecisionProof(db: Database.Database): void {
  const context = '[v77]';
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_proof_receipts'").get();
  if (!table) throw new MigrationError(`${context} decision_proof_receipts 缺失`);
  for (const index of ['idx_decision_proof_manifest', 'idx_decision_proof_task', 'idx_decision_proof_snapshot']) {
    requireIndex(db, context, 'decision_proof_receipts', index);
  }
  for (const trigger of ['trg_decision_proof_insert_contract', 'trg_decision_proof_immutable_update', 'trg_decision_proof_immutable_delete']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
    }
  }
  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM decision_proof_receipts
    WHERE trim(receipt_id)='' OR trim(evidence_snapshot_id)='' OR trim(process_code)=''
       OR length(receipt_sha256)<>64 OR trim(receipt_json)='' OR trim(created_by_name)=''`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError(`${context} 存在不完整决策收据`);
}

/** 供 C6 专项验证 fresh / reverse / re-forward。 */
export function migrateV77ForTest(db: Database.Database): void {
  migrateV77DecisionProof(db);
}

/**
 * v78 · V6.2 I6 事件—周期—设备健康证据闭环。
 *
 * 事件字段采用追加列保持旧事件可读；设备健康使用追加式证据表，
 * 不把“运行天数”升级成伪健康结论。健康证据修正只能追加新行。
 */
function migrateV78EquipmentHealth(db: Database.Database): void {
  // 最小 v1 fixture / 极早期存量库可能尚未承载 P0-A3/A4 的两张表；
  // 先幂等补齐旧事实骨架，再追加 I6 字段，不能把“缺表”误报成迁移失败。
  db.exec(`CREATE TABLE IF NOT EXISTS operation_cycles (
    cycle_id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT NOT NULL,
    cycle_type TEXT NOT NULL DEFAULT 'campaign',
    cycle_no INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    notes TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS process_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    started_at TEXT NOT NULL,
    ended_at TEXT,
    affected_node_ids_json TEXT,
    description TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    legacy_id INTEGER UNIQUE
  )`);
  const addColumn = (table: string, column: string, ddl: string): void => {
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    );
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  addColumn('process_events', 'process_code', 'process_code TEXT');
  addColumn('process_events', 'production_batch_id', 'production_batch_id TEXT');
  addColumn('process_events', 'confirmation_status', "confirmation_status TEXT NOT NULL DEFAULT 'UNCONFIRMED'");
  addColumn('process_events', 'trigger_variable', 'trigger_variable TEXT');
  addColumn('process_events', 'human_action', 'human_action TEXT');
  addColumn('process_events', 'recovery_action', 'recovery_action TEXT');
  addColumn('process_events', 'root_cause_status', "root_cause_status TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addColumn('process_events', 'impact_scope_json', "impact_scope_json TEXT NOT NULL DEFAULT '{}' ");
  addColumn('process_events', 'feedback_ids_json', "feedback_ids_json TEXT NOT NULL DEFAULT '[]'");

  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_process_time
    ON process_events(process_code, started_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_batch_time
    ON process_events(production_batch_id, started_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_confirmation
    ON process_events(confirmation_status, root_cause_status)`);

  db.exec(`CREATE TABLE IF NOT EXISTS equipment_health_evidence (
    evidence_id              TEXT PRIMARY KEY,
    node_id                  TEXT NOT NULL,
    cycle_id                 INTEGER,
    process_code             TEXT,
    observed_at              TEXT NOT NULL,
    cumulative_throughput   REAL,
    throughput_unit          TEXT,
    severe_exposure_json     TEXT NOT NULL DEFAULT '{}',
    startup_count            INTEGER NOT NULL DEFAULT 0,
    switch_count             INTEGER NOT NULL DEFAULT 0,
    regeneration_count       INTEGER NOT NULL DEFAULT 0,
    maintenance_quality      TEXT NOT NULL DEFAULT 'UNKNOWN',
    performance_decay_json   TEXT NOT NULL DEFAULT '{}',
    uncertainty_json         TEXT NOT NULL DEFAULT '{}',
    source                    TEXT NOT NULL,
    source_record_id         TEXT,
    created_by               TEXT,
    evidence_sha256          TEXT NOT NULL,
    created_at                TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id),
    FOREIGN KEY (cycle_id) REFERENCES operation_cycles(cycle_id)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_health_evidence_node_time
    ON equipment_health_evidence(node_id, observed_at, evidence_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_health_evidence_cycle_time
    ON equipment_health_evidence(cycle_id, observed_at, evidence_id)`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_health_evidence_immutable_update
    BEFORE UPDATE ON equipment_health_evidence
    BEGIN SELECT RAISE(ABORT, 'I6_HEALTH_EVIDENCE_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_health_evidence_immutable_delete
    BEFORE DELETE ON equipment_health_evidence
    BEGIN SELECT RAISE(ABORT, 'I6_HEALTH_EVIDENCE_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_health_evidence_contract
    BEFORE INSERT ON equipment_health_evidence
    WHEN trim(NEW.evidence_id)='' OR trim(NEW.node_id)=''
      OR trim(NEW.observed_at)='' OR trim(NEW.source)=''
      OR length(NEW.evidence_sha256)<>64
      OR NEW.startup_count < 0 OR NEW.switch_count < 0 OR NEW.regeneration_count < 0
      OR NEW.maintenance_quality NOT IN ('UNKNOWN','ACCEPTED','DEGRADED','FAILED')
    BEGIN SELECT RAISE(ABORT, 'I6_HEALTH_EVIDENCE_CONTRACT_REQUIRED'); END`);

  verifyV78EquipmentHealth(db);
}

function verifyV78EquipmentHealth(db: Database.Database): void {
  const context = '[v78]';
  const eventColumns = new Set(
    (db.prepare('PRAGMA table_info(process_events)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of [
    'process_code', 'production_batch_id', 'confirmation_status', 'trigger_variable',
    'human_action', 'recovery_action', 'root_cause_status', 'impact_scope_json', 'feedback_ids_json',
  ]) {
    if (!eventColumns.has(column)) throw new MigrationError(`${context} process_events 缺列 ${column}`);
  }
  const healthColumns = new Set(
    (db.prepare('PRAGMA table_info(equipment_health_evidence)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of [
    'evidence_id', 'node_id', 'cycle_id', 'process_code', 'observed_at', 'cumulative_throughput',
    'throughput_unit', 'severe_exposure_json', 'startup_count', 'switch_count', 'regeneration_count',
    'maintenance_quality', 'performance_decay_json', 'uncertainty_json', 'source', 'source_record_id',
    'created_by', 'evidence_sha256', 'created_at',
  ]) {
    if (!healthColumns.has(column)) throw new MigrationError(`${context} equipment_health_evidence 缺列 ${column}`);
  }
  for (const index of ['idx_events_process_time', 'idx_events_batch_time', 'idx_events_confirmation',
    'idx_health_evidence_node_time', 'idx_health_evidence_cycle_time']) {
    const table = index.startsWith('idx_health_') ? 'equipment_health_evidence' : 'process_events';
    requireIndex(db, context, table, index);
  }
  for (const trigger of ['trg_health_evidence_immutable_update', 'trg_health_evidence_immutable_delete', 'trg_health_evidence_contract']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
    }
  }
  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM equipment_health_evidence
    WHERE trim(evidence_id)='' OR trim(node_id)='' OR trim(observed_at)='' OR trim(source)=''
       OR length(evidence_sha256)<>64 OR startup_count < 0 OR switch_count < 0 OR regeneration_count < 0
       OR maintenance_quality NOT IN ('UNKNOWN','ACCEPTED','DEGRADED','FAILED')`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError(`${context} 存在非法设备健康证据`);
}

/** 供 I6 专项验证 fresh / reverse / re-forward。 */
export function migrateV78ForTest(db: Database.Database): void {
  migrateV78EquipmentHealth(db);
}

/**
 * v79 · V6.2 I7 经济分层、结构化动作包与反馈证据。
 *
 * I7 扩展既有建议、反馈和经济运行事实，不建立第二套建议/经济真相表。
 * JSON 字段保留动作轨迹与批次/工况快照，哈希用于重放与训练准入反查。
 */
function migrateV79RecommendationAction(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const addColumn = (table: string, column: string, ddl: string): void => {
    if (!tableExists(table)) throw new MigrationError(`[v79] 前置表 ${table} 缺失`);
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name),
    );
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };

  addColumn('recommendations', 'action_package_json', 'action_package_json TEXT');
  addColumn('recommendations', 'action_package_sha256', 'action_package_sha256 TEXT');

  addColumn('execution_feedbacks', 'execution_trajectory_json', 'execution_trajectory_json TEXT');
  addColumn('execution_feedbacks', 'executed_at', 'executed_at TEXT');
  addColumn('execution_feedbacks', 'observation_started_at', 'observation_started_at TEXT');
  addColumn('execution_feedbacks', 'observation_ended_at', 'observation_ended_at TEXT');
  addColumn('execution_feedbacks', 'observation_window_json', 'observation_window_json TEXT');
  addColumn('execution_feedbacks', 'production_batch_id', 'production_batch_id TEXT');
  addColumn('execution_feedbacks', 'operating_snapshot_json', 'operating_snapshot_json TEXT');
  addColumn('execution_feedbacks', 'actual_quality_json', 'actual_quality_json TEXT');
  addColumn('execution_feedbacks', 'actual_energy_json', 'actual_energy_json TEXT');
  addColumn('execution_feedbacks', 'actual_revenue', 'actual_revenue REAL');
  addColumn('execution_feedbacks', 'abort_reason', 'abort_reason TEXT');
  addColumn('execution_feedbacks', 'feedback_evidence_status', 'feedback_evidence_status TEXT');
  addColumn('execution_feedbacks', 'feedback_evidence_sha256', 'feedback_evidence_sha256 TEXT');

  addColumn('economic_calculation_runs', 'economic_result_layer', "economic_result_layer TEXT NOT NULL DEFAULT 'OPPORTUNITY_ESTIMATE'");
  addColumn('economic_calculation_runs', 'economic_result_json', "economic_result_json TEXT NOT NULL DEFAULT '{}' ");
  addColumn('economic_calculation_runs', 'economic_result_sha256', 'economic_result_sha256 TEXT');
  addColumn('economic_calculation_runs', 'source_run_id', 'source_run_id TEXT');
  addColumn('economic_calculation_runs', 'confirmed_by', 'confirmed_by TEXT');
  addColumn('economic_calculation_runs', 'confirmed_at', 'confirmed_at TEXT');

  // v52/v60 时代的 ACTUAL 运行没有 I7 分层列；按既有 calculation_type 回填，
  // 不把历史 ACTUAL 误归到估计层。后续新写入由 service 显式绑定层级。
  db.exec(`UPDATE economic_calculation_runs
    SET economic_result_layer = CASE
      WHEN calculation_type='ACTUAL' THEN 'PRODUCTION_ACTUAL'
      ELSE 'OPPORTUNITY_ESTIMATE'
    END
    WHERE economic_result_layer='OPPORTUNITY_ESTIMATE'`);

  db.exec(`CREATE INDEX IF NOT EXISTS idx_recommendations_action_package
    ON recommendations(action_package_sha256)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_feedback_evidence_status
    ON execution_feedbacks(feedback_evidence_status, feedback_time)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_economic_result_layer
    ON economic_calculation_runs(task_id, economic_result_layer, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_economic_source_run
    ON economic_calculation_runs(source_run_id)`);

  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_i7_economic_layer_insert_contract
    BEFORE INSERT ON economic_calculation_runs
    WHEN NEW.economic_result_layer NOT IN ('OPPORTUNITY_ESTIMATE','PRODUCTION_ACTUAL','FINANCE_CONFIRMED')
      OR (NEW.economic_result_layer='FINANCE_CONFIRMED'
        AND (trim(COALESCE(NEW.confirmed_by,''))=''
          OR trim(COALESCE(NEW.confirmed_at,''))=''
          OR length(COALESCE(NEW.economic_result_sha256,''))<>64))
    BEGIN SELECT RAISE(ABORT, 'I7_ECONOMIC_RESULT_LAYER_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_i7_economic_layer_legacy_actual
    AFTER INSERT ON economic_calculation_runs
    WHEN NEW.calculation_type='ACTUAL' AND NEW.economic_result_layer='OPPORTUNITY_ESTIMATE'
    BEGIN
      UPDATE economic_calculation_runs
         SET economic_result_layer='PRODUCTION_ACTUAL'
       WHERE id=NEW.id;
    END`);

  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM economic_calculation_runs
    WHERE economic_result_layer NOT IN ('OPPORTUNITY_ESTIMATE','PRODUCTION_ACTUAL','FINANCE_CONFIRMED')
       OR trim(COALESCE(economic_result_json,''))=''`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError('[v79] 存在非法经济分层或空经济结果正文');
  for (const table of ['recommendations', 'execution_feedbacks', 'economic_calculation_runs']) {
    if (!tableExists(table)) throw new MigrationError(`[v79] ${table} 未建立`);
  }
}

/** 供 I7 专项验证 fresh / reverse / re-forward。 */
export function migrateV79ForTest(db: Database.Database): void {
  migrateV79RecommendationAction(db);
}

/**
 * v80 · V6.2 H4 时态因果—机理断言与证据修订。
 *
 * 新表只追加 revision，不改写旧 causal_edges。旧边仍由消费者降级为
 * CAUSAL_HYPOTHESIS；经过显式数据/代码 hash、lag、混杂、负对照和复核协议的
 * 新断言才可能进入 CAUSAL_VALIDATED。
 */
function migrateV80CausalAssertionRevisions(db: Database.Database): void {
  const context = '[v80]';
  db.exec([
    "CREATE TABLE IF NOT EXISTS causal_assertion_revisions (",
    "  revision_id TEXT PRIMARY KEY,",
    "  assertion_key TEXT NOT NULL,",
    "  revision INTEGER NOT NULL CHECK(revision > 0),",
    "  process_code TEXT NOT NULL,",
    "  asset_scope_json TEXT NOT NULL CHECK(json_valid(asset_scope_json) AND json_type(asset_scope_json)='object'),",
    "  parent_ref TEXT NOT NULL,",
    "  child_ref TEXT NOT NULL,",
    "  evidence_family TEXT NOT NULL CHECK(evidence_family IN ('MECHANISM','OPERATIONAL_EVENT','DAG_BBN','STATISTICAL_ASSOCIATION','MODEL_ATTRIBUTION','CAUSAL_HYPOTHESIS','CAUSAL_VALIDATED')),",
    "  claim_level TEXT NOT NULL CHECK(claim_level IN ('OBSERVED','RELATED','INFERRED','VALIDATED')),",
    "  lag_seconds REAL CHECK(lag_seconds IS NULL OR lag_seconds >= 0),",
    "  condition_codes_json TEXT NOT NULL CHECK(json_valid(condition_codes_json) AND json_type(condition_codes_json)='array'),",
    "  effect_json TEXT NOT NULL CHECK(json_valid(effect_json) AND json_type(effect_json)='object'),",
    "  data_hash TEXT NOT NULL,",
    "  code_hash TEXT NOT NULL,",
    "  confounders_json TEXT NOT NULL CHECK(json_valid(confounders_json) AND json_type(confounders_json)='array'),",
    "  negative_controls_json TEXT NOT NULL CHECK(json_valid(negative_controls_json) AND json_type(negative_controls_json)='array'),",
    "  review_json TEXT NOT NULL CHECK(json_valid(review_json) AND json_type(review_json)='object'),",
    "  supersedes_revision_id TEXT,",
    "  status TEXT NOT NULL CHECK(status IN ('RECORDED','DEGRADED','VALIDATED')),",
    "  degradation_code TEXT,",
    "  assertion_json TEXT NOT NULL CHECK(json_valid(assertion_json) AND json_type(assertion_json)='object'),",
    "  assertion_sha256 TEXT NOT NULL UNIQUE,",
    "  created_by TEXT NOT NULL,",
    "  created_at TEXT NOT NULL DEFAULT (datetime('now')),",
    "  UNIQUE(assertion_key, revision),",
    "  FOREIGN KEY(supersedes_revision_id) REFERENCES causal_assertion_revisions(revision_id)",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_causal_assertion_latest ON causal_assertion_revisions(assertion_key, revision DESC);",
    "CREATE INDEX IF NOT EXISTS idx_causal_assertion_scope ON causal_assertion_revisions(process_code, parent_ref, child_ref, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_causal_assertion_family ON causal_assertion_revisions(evidence_family, claim_level, status);",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_causal_assertion_supersedes ON causal_assertion_revisions(supersedes_revision_id) WHERE supersedes_revision_id IS NOT NULL;",
    "CREATE TRIGGER IF NOT EXISTS trg_causal_assertion_revision_immutable_update",
    "BEFORE UPDATE ON causal_assertion_revisions BEGIN SELECT RAISE(ABORT, 'CAUSAL_ASSERTION_REVISION_IMMUTABLE'); END;",
    "CREATE TRIGGER IF NOT EXISTS trg_causal_assertion_revision_immutable_delete",
    "BEFORE DELETE ON causal_assertion_revisions BEGIN SELECT RAISE(ABORT, 'CAUSAL_ASSERTION_REVISION_IMMUTABLE'); END;",
    "CREATE TRIGGER IF NOT EXISTS trg_causal_assertion_revision_chain",
    "BEFORE INSERT ON causal_assertion_revisions",
    "WHEN (NEW.revision = 1 AND NEW.supersedes_revision_id IS NOT NULL)",
    "  OR (NEW.revision > 1 AND (NEW.supersedes_revision_id IS NULL OR NOT EXISTS (",
    "    SELECT 1 FROM causal_assertion_revisions previous",
    "    WHERE previous.revision_id=NEW.supersedes_revision_id",
    "      AND previous.assertion_key=NEW.assertion_key",
    "      AND previous.revision=NEW.revision-1",
    "  )))",
    "BEGIN SELECT RAISE(ABORT, 'CAUSAL_ASSERTION_REVISION_CHAIN_INVALID'); END;",
  ].join('\n'));

  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='causal_assertion_revisions'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} causal_assertion_revisions 未建立`);
  const triggerNames = [
    'trg_causal_assertion_revision_immutable_update',
    'trg_causal_assertion_revision_immutable_delete',
    'trg_causal_assertion_revision_chain',
  ];
  for (const trigger of triggerNames) {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger) as { ok?: number } | undefined;
    if (!row?.ok) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }
}

/** 供 H4 专项验证 fresh / reverse / re-forward。 */
export function migrateV80ForTest(db: Database.Database): void {
  migrateV80CausalAssertionRevisions(db);
}

/**
 * v81 · V6.2 H6 Champion/Challenger 资格决策账。
 *
 * `model_qualifications` 和 `model_validation_runs` 保持既有职责；本表只追加保存
 * H6 的服务端判定、预注册门槛、同快照影子证据和拒绝原因。决策账不可更新/删除，
 * 部署动作仍写入既有 `model_deployment_history`，避免建立第二套发布状态机。
 */
function migrateV81ChampionDecisions(db: Database.Database): void {
  const context = '[v81]';
  db.exec(`CREATE TABLE IF NOT EXISTS model_champion_decisions (
    id TEXT PRIMARY KEY,
    process_code TEXT NOT NULL,
    candidate_model_registry_id INTEGER NOT NULL,
    champion_model_registry_id INTEGER,
    decision TEXT NOT NULL CHECK(decision IN ('PROMOTE_ELIGIBLE','HOLD','BLOCKED','ROLLBACK_REQUIRED')),
    criteria_json TEXT NOT NULL CHECK(json_valid(criteria_json) AND json_type(criteria_json)='object'),
    gate_results_json TEXT NOT NULL CHECK(json_valid(gate_results_json) AND json_type(gate_results_json)='object'),
    evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json) AND json_type(evidence_json)='object'),
    reason_codes_json TEXT NOT NULL CHECK(json_valid(reason_codes_json) AND json_type(reason_codes_json)='array'),
    assessment_sha256 TEXT NOT NULL CHECK(length(assessment_sha256)=64),
    evaluated_by_user_id INTEGER,
    evaluated_by_name TEXT,
    evaluated_at TEXT NOT NULL,
    FOREIGN KEY(candidate_model_registry_id) REFERENCES ml_model_registry(id),
    FOREIGN KEY(champion_model_registry_id) REFERENCES ml_model_registry(id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_model_champion_decisions_scope ON model_champion_decisions(process_code,evaluated_at,decision)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_champion_decisions_immutable_update
    BEFORE UPDATE ON model_champion_decisions
    BEGIN SELECT RAISE(ABORT, 'H6_CHAMPION_DECISION_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_model_champion_decisions_immutable_delete
    BEFORE DELETE ON model_champion_decisions
    BEGIN SELECT RAISE(ABORT, 'H6_CHAMPION_DECISION_IMMUTABLE'); END`);
  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='model_champion_decisions'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} model_champion_decisions 未建立`);
  for (const trigger of ['trg_model_champion_decisions_immutable_update', 'trg_model_champion_decisions_immutable_delete']) {
    const row = db.prepare('SELECT 1 AS ok FROM sqlite_master WHERE type=\'trigger\' AND name=?').get(trigger) as { ok?: number } | undefined;
    if (!row?.ok) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }
}

/** 供 H6 专项验证 fresh / replay。 */
export function migrateV81ForTest(db: Database.Database): void {
  migrateV81ChampionDecisions(db);
}

/**
 * v82 · V6.2 O2 统一候选信封与准入追加式明细账。
 *
 * 每个候选保存完整信封、固定顺序检查、状态与稳定拒绝码；正文和哈希不可改删，
 * 相同 manifest+candidate 的同一信封可幂等重放，换信封复用 candidate_id 必须失败。
 */
function migrateV82CandidateAdmission(db: Database.Database): void {
  const context = '[v82]';
  db.exec(`CREATE TABLE IF NOT EXISTS decision_candidate_admissions (
    admission_id          TEXT PRIMARY KEY,
    manifest_id           INTEGER NOT NULL,
    candidate_id          TEXT NOT NULL,
    process_code          TEXT NOT NULL,
    snapshot_id           TEXT NOT NULL,
    source                TEXT NOT NULL CHECK(source IN ('WHAT_IF','REVERSE','GPBO','DE_STRATEGY')),
    envelope_sha256       TEXT NOT NULL,
    constraint_set_sha256 TEXT NOT NULL,
    status                TEXT NOT NULL CHECK(status IN ('ACCEPTED','CONDITIONAL','REJECTED')),
    reason_codes_json     TEXT NOT NULL CHECK(json_valid(reason_codes_json) AND json_type(reason_codes_json)='array'),
    checks_json           TEXT NOT NULL CHECK(json_valid(checks_json) AND json_type(checks_json)='array'),
    envelope_json         TEXT NOT NULL CHECK(json_valid(envelope_json) AND json_type(envelope_json)='object'),
    decision_json         TEXT NOT NULL CHECK(json_valid(decision_json) AND json_type(decision_json)='object'),
    decision_sha256       TEXT NOT NULL,
    created_by_user_id    INTEGER,
    created_by_name       TEXT NOT NULL,
    created_at            TEXT NOT NULL,
    FOREIGN KEY(manifest_id) REFERENCES decision_run_manifests(id),
    FOREIGN KEY(snapshot_id) REFERENCES production_evidence_snapshots(id),
    UNIQUE(manifest_id, candidate_id, envelope_sha256)
  )`);
  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} decision_candidate_admissions 未建立`);
  // 先校验同名存量表，再建索引/触发器；否则畸形表会以“缺列”低层错误
  // 中断，无法给出明确的 schema drift 诊断，也可能留下部分 DDL。
  requireExactColumns(db, context, 'decision_candidate_admissions', [
    'admission_id', 'manifest_id', 'candidate_id', 'process_code', 'snapshot_id', 'source',
    'envelope_sha256', 'constraint_set_sha256', 'status', 'reason_codes_json', 'checks_json',
    'envelope_json', 'decision_json', 'decision_sha256', 'created_by_user_id', 'created_by_name', 'created_at',
  ]);
  db.exec('CREATE INDEX IF NOT EXISTS idx_candidate_admission_manifest ON decision_candidate_admissions(manifest_id, created_at, candidate_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_candidate_admission_snapshot ON decision_candidate_admissions(snapshot_id, process_code, status)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_candidate_admission_insert_contract
    BEFORE INSERT ON decision_candidate_admissions
    WHEN trim(NEW.admission_id)='' OR trim(NEW.candidate_id)='' OR trim(NEW.process_code)=''
      OR trim(NEW.snapshot_id)='' OR length(NEW.envelope_sha256)<>64
      OR length(NEW.constraint_set_sha256)<>64 OR length(NEW.decision_sha256)<>64
      OR trim(NEW.envelope_json)='' OR trim(NEW.decision_json)='' OR trim(NEW.created_by_name)=''
    BEGIN SELECT RAISE(ABORT, 'O2_CANDIDATE_ADMISSION_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_candidate_admission_immutable_update
    BEFORE UPDATE ON decision_candidate_admissions
    BEGIN SELECT RAISE(ABORT, 'O2_CANDIDATE_ADMISSION_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_candidate_admission_immutable_delete
    BEFORE DELETE ON decision_candidate_admissions
    BEGIN SELECT RAISE(ABORT, 'O2_CANDIDATE_ADMISSION_IMMUTABLE'); END`);
  requireForeignKeys(db, context, 'decision_candidate_admissions', [
    { parent: 'decision_run_manifests', from: 'manifest_id' },
    { parent: 'production_evidence_snapshots', from: 'snapshot_id' },
  ]);
  for (const index of ['idx_candidate_admission_manifest', 'idx_candidate_admission_snapshot']) {
    if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='index' AND name=?").get(index)) throw new MigrationError(`${context} 缺少索引 ${index}`);
  }
  for (const trigger of ['trg_candidate_admission_insert_contract', 'trg_candidate_admission_immutable_update', 'trg_candidate_admission_immutable_delete']) {
    if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }
}

/** 供 O2 专项验证 fresh / reverse / re-forward。 */
export function migrateV82ForTest(db: Database.Database): void {
  migrateV82CandidateAdmission(db);
}

export const V82_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_candidate_admission_insert_contract;
  DROP TRIGGER IF EXISTS trg_candidate_admission_immutable_update;
  DROP TRIGGER IF EXISTS trg_candidate_admission_immutable_delete;
  DROP INDEX IF EXISTS idx_candidate_admission_manifest;
  DROP INDEX IF EXISTS idx_candidate_admission_snapshot;
  DROP TABLE IF EXISTS decision_candidate_admissions;
`;

export const V81_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_model_champion_decisions_immutable_update;
  DROP TRIGGER IF EXISTS trg_model_champion_decisions_immutable_delete;
  DROP INDEX IF EXISTS idx_model_champion_decisions_scope;
  DROP TABLE IF EXISTS model_champion_decisions;
`;

function verifyV75MeasurementSemantics(db: Database.Database): void {
  const context = '[v75]';
  const fieldColumns = new Set(
    (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of [
    'installation_position', 'instrument_range_min', 'instrument_range_max',
    'calibration_valid_from', 'calibration_valid_until', 'measurement_status',
  ]) {
    if (!fieldColumns.has(column)) throw new MigrationError(`${context} field_dictionary 缺列 ${column}`);
  }
  const mappingColumns = new Set(
    (db.prepare('PRAGMA table_info(source_profile_mappings)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of ['authority_rank', 'substitution_order']) {
    if (!mappingColumns.has(column)) throw new MigrationError(`${context} source_profile_mappings 缺列 ${column}`);
  }
  requireIndex(db, context, 'field_dictionary', 'idx_field_dict_measurement_status');
  requireIndex(db, context, 'source_profile_mappings', 'idx_source_mappings_measurement_priority');
  const invalidStatus = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
    WHERE measurement_status NOT IN ('ACTIVE','MAINTENANCE','OUT_OF_SERVICE','UNKNOWN')`).get() as { n: number };
  if (invalidStatus.n > 0) throw new MigrationError(`${context} measurement_status 取值越界`);
  const invalidPolicy = db.prepare(`SELECT COUNT(*) AS n FROM source_profile_mappings
    WHERE authority_rank < 0 OR substitution_order < 0`).get() as { n: number };
  if (invalidPolicy.n > 0) throw new MigrationError(`${context} 来源权威/替代顺序不得为负数`);
}

/** 供 I3 专项直接验证最小结构、自足迁移与反向重迁。 */
export function migrateV75ForTest(db: Database.Database): void {
  migrateV75MeasurementSemantics(db);
}

/** 供 I2 专项验证最小结构、自足迁移与反向重迁。 */
export function migrateV73ForTest(db: Database.Database): void {
  migrateV73ReconciliationV2(db);
}

/** 供 G4 专项直接验证最小结构自足性。 */
export function migrateV72ForTest(db: Database.Database): void {
  migrateV72Governance(db);
}

const V73_RESTORE_GOVERNANCE_V72_SQL = `
  DROP TRIGGER IF EXISTS trg_governance_grant_immutable;
  DROP TRIGGER IF EXISTS trg_governance_conflicting_model_duties;
  DROP TRIGGER IF EXISTS trg_governance_revocation_terminal;
  DROP INDEX IF EXISTS ux_governance_acl_active;
  DROP INDEX IF EXISTS idx_governance_acl_lookup;
  DROP INDEX IF EXISTS idx_governance_acl_scope;
  DROP TABLE IF EXISTS governance_acl_grants_v73;
  ALTER TABLE governance_acl_grants RENAME TO governance_acl_grants_v73;
  CREATE TABLE governance_acl_grants (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    business_duty TEXT NOT NULL CHECK(business_duty IN (
      'PROCESS_ENGINEER','ANALYST','MODEL_TRAINER','MODEL_VALIDATOR',
      'MODEL_ACTIVATOR','SAFETY_REVIEWER','DECISION_APPROVER','AUDITOR'
    )),
    action TEXT NOT NULL CHECK(action IN (
      'READ','CREATE','EDIT','SUBMIT','REVIEW','APPROVE','VALIDATE','ACTIVATE','EXECUTE','EXPORT','DELETE'
    )),
    resource_type TEXT NOT NULL CHECK(resource_type IN (
      'PRODUCTION_BATCH','GRAPH_REVISION','FIELD_SEMANTIC','MECHANISM_ASSERTION','CAUSAL_ASSERTION',
      'MODEL_VALIDATION','DECISION_CANDIDATE','DECISION','EXPORT','CONFIGURATION_CHANGE_SET'
    )),
    resource_id TEXT NOT NULL CHECK(length(trim(resource_id)) > 0),
    site_code TEXT CHECK(site_code IS NULL OR length(trim(site_code)) > 0),
    plant_code TEXT CHECK(plant_code IS NULL OR length(trim(plant_code)) > 0),
    process_code TEXT CHECK(process_code IS NULL OR length(trim(process_code)) > 0),
    batch_id TEXT CHECK(batch_id IS NULL OR length(trim(batch_id)) > 0),
    granted_by_user_id INTEGER NOT NULL,
    granted_at TEXT NOT NULL,
    revoked_at TEXT,
    revoke_reason TEXT,
    CHECK(resource_id <> '*' OR site_code IS NOT NULL OR plant_code IS NOT NULL OR process_code IS NOT NULL OR batch_id IS NOT NULL),
    FOREIGN KEY(user_id) REFERENCES users(id),
    FOREIGN KEY(granted_by_user_id) REFERENCES users(id)
  );
  INSERT INTO governance_acl_grants
    (id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
     granted_by_user_id,granted_at,revoked_at,revoke_reason)
    SELECT id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,
      granted_by_user_id,granted_at,revoked_at,revoke_reason
    FROM governance_acl_grants_v73 WHERE resource_type<>'RECONCILIATION_MODEL';
  DROP TABLE governance_acl_grants_v73;
  CREATE UNIQUE INDEX ux_governance_acl_active
    ON governance_acl_grants(
      user_id,business_duty,action,resource_type,resource_id,
      COALESCE(site_code,''),COALESCE(plant_code,''),COALESCE(process_code,''),COALESCE(batch_id,'')
    ) WHERE revoked_at IS NULL;
  CREATE INDEX idx_governance_acl_lookup
    ON governance_acl_grants(user_id,action,resource_type,resource_id,revoked_at);
  CREATE INDEX idx_governance_acl_scope
    ON governance_acl_grants(process_code,batch_id,plant_code,site_code);
  CREATE TRIGGER trg_governance_grant_immutable
    BEFORE UPDATE OF user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,process_code,batch_id,granted_by_user_id,granted_at
    ON governance_acl_grants
    BEGIN SELECT RAISE(ABORT, 'GOV_GRANT_IMMUTABLE'); END;
  CREATE TRIGGER trg_governance_conflicting_model_duties
    BEFORE INSERT ON governance_acl_grants
    WHEN (
      NEW.business_duty='MODEL_TRAINER' AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR')
      )
    ) OR (
      NEW.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR') AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty='MODEL_TRAINER'
      )
    ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END;
  CREATE TRIGGER trg_governance_revocation_terminal
    BEFORE UPDATE OF revoked_at,revoke_reason ON governance_acl_grants
    WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
      OR NEW.revoke_reason IS NULL OR length(trim(NEW.revoke_reason))=0
    BEGIN SELECT RAISE(ABORT, 'GOV_REVOCATION_TERMINAL'); END;
`;

export const V75_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_source_mappings_measurement_priority;
  DROP INDEX IF EXISTS idx_field_dict_measurement_status;
  ALTER TABLE source_profile_mappings DROP COLUMN substitution_order;
  ALTER TABLE source_profile_mappings DROP COLUMN authority_rank;
  ALTER TABLE field_dictionary DROP COLUMN measurement_status;
  ALTER TABLE field_dictionary DROP COLUMN calibration_valid_until;
  ALTER TABLE field_dictionary DROP COLUMN calibration_valid_from;
  ALTER TABLE field_dictionary DROP COLUMN instrument_range_max;
  ALTER TABLE field_dictionary DROP COLUMN instrument_range_min;
  ALTER TABLE field_dictionary DROP COLUMN installation_position;
`;

export const V76_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_steady_requirement_product;
  DROP INDEX IF EXISTS idx_steady_requirement_process;
  DROP TABLE IF EXISTS steady_state_requirement_profiles;
`;

export const V77_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_decision_proof_insert_contract;
  DROP TRIGGER IF EXISTS trg_decision_proof_immutable_update;
  DROP TRIGGER IF EXISTS trg_decision_proof_immutable_delete;
  DROP INDEX IF EXISTS idx_decision_proof_snapshot;
  DROP INDEX IF EXISTS idx_decision_proof_task;
  DROP INDEX IF EXISTS idx_decision_proof_manifest;
  DROP TABLE IF EXISTS decision_proof_receipts;
`;

export const V78_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_health_evidence_contract;
  DROP TRIGGER IF EXISTS trg_health_evidence_immutable_update;
  DROP TRIGGER IF EXISTS trg_health_evidence_immutable_delete;
  DROP INDEX IF EXISTS idx_health_evidence_cycle_time;
  DROP INDEX IF EXISTS idx_health_evidence_node_time;
  DROP TABLE IF EXISTS equipment_health_evidence;
  DROP INDEX IF EXISTS idx_events_confirmation;
  DROP INDEX IF EXISTS idx_events_batch_time;
  DROP INDEX IF EXISTS idx_events_process_time;
  ALTER TABLE process_events DROP COLUMN feedback_ids_json;
  ALTER TABLE process_events DROP COLUMN impact_scope_json;
  ALTER TABLE process_events DROP COLUMN root_cause_status;
  ALTER TABLE process_events DROP COLUMN recovery_action;
  ALTER TABLE process_events DROP COLUMN human_action;
  ALTER TABLE process_events DROP COLUMN trigger_variable;
  ALTER TABLE process_events DROP COLUMN confirmation_status;
  ALTER TABLE process_events DROP COLUMN production_batch_id;
  ALTER TABLE process_events DROP COLUMN process_code;
`;

export const V79_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_i7_economic_layer_legacy_actual;
  DROP TRIGGER IF EXISTS trg_i7_economic_layer_insert_contract;
  DROP INDEX IF EXISTS idx_economic_source_run;
  DROP INDEX IF EXISTS idx_economic_result_layer;
  DROP INDEX IF EXISTS idx_feedback_evidence_status;
  DROP INDEX IF EXISTS idx_recommendations_action_package;
  ALTER TABLE economic_calculation_runs DROP COLUMN confirmed_at;
  ALTER TABLE economic_calculation_runs DROP COLUMN confirmed_by;
  ALTER TABLE economic_calculation_runs DROP COLUMN source_run_id;
  ALTER TABLE economic_calculation_runs DROP COLUMN economic_result_sha256;
  ALTER TABLE economic_calculation_runs DROP COLUMN economic_result_json;
  ALTER TABLE economic_calculation_runs DROP COLUMN economic_result_layer;
  ALTER TABLE execution_feedbacks DROP COLUMN feedback_evidence_sha256;
  ALTER TABLE execution_feedbacks DROP COLUMN feedback_evidence_status;
  ALTER TABLE execution_feedbacks DROP COLUMN abort_reason;
  ALTER TABLE execution_feedbacks DROP COLUMN actual_revenue;
  ALTER TABLE execution_feedbacks DROP COLUMN actual_energy_json;
  ALTER TABLE execution_feedbacks DROP COLUMN actual_quality_json;
  ALTER TABLE execution_feedbacks DROP COLUMN operating_snapshot_json;
  ALTER TABLE execution_feedbacks DROP COLUMN production_batch_id;
  ALTER TABLE execution_feedbacks DROP COLUMN observation_window_json;
  ALTER TABLE execution_feedbacks DROP COLUMN observation_ended_at;
  ALTER TABLE execution_feedbacks DROP COLUMN observation_started_at;
  ALTER TABLE execution_feedbacks DROP COLUMN executed_at;
  ALTER TABLE execution_feedbacks DROP COLUMN execution_trajectory_json;
  ALTER TABLE recommendations DROP COLUMN action_package_sha256;
  ALTER TABLE recommendations DROP COLUMN action_package_json;
`;

export const V74_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_insert_contract;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_content_immutable;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_delete_immutable;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_status_monotonic;
  DROP TRIGGER IF EXISTS trg_production_evidence_v2_supersede_chain;
  DROP INDEX IF EXISTS ux_production_evidence_v2_hash;
  DROP INDEX IF EXISTS ux_production_evidence_v2_artifact;
  DROP INDEX IF EXISTS ux_production_evidence_v2_supersedes;
  DROP INDEX IF EXISTS idx_production_evidence_v2_scope;
  DROP INDEX IF EXISTS idx_decision_manifest_evidence_snapshot;
  ALTER TABLE decision_run_manifests DROP COLUMN evidence_snapshot_artifact_uid;
  ALTER TABLE decision_run_manifests DROP COLUMN evidence_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN invalidation_reason;
  ALTER TABLE production_evidence_snapshots DROP COLUMN invalidated_at;
  ALTER TABLE production_evidence_snapshots DROP COLUMN published_at;
  ALTER TABLE production_evidence_snapshots DROP COLUMN superseded_by_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN supersedes_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_status;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN constraint_set_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN constraint_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN unit_set_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN unit_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN semantic_schema_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN semantic_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN graph_sha256;
  ALTER TABLE production_evidence_snapshots DROP COLUMN graph_artifact_uid;
  ALTER TABLE production_evidence_snapshots DROP COLUMN graph_snapshot_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN evidence_timezone;
  ALTER TABLE production_evidence_snapshots DROP COLUMN evidence_window_end;
  ALTER TABLE production_evidence_snapshots DROP COLUMN evidence_window_start;
  ALTER TABLE production_evidence_snapshots DROP COLUMN process_code;
  ALTER TABLE production_evidence_snapshots DROP COLUMN snapshot_contract_version;
`;

export const V73_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_active_contract;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_update_contract;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_version_monotonic;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_revision_insert;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_revision_update;
  DROP TRIGGER IF EXISTS trg_reconciliation_v2_approved_immutable;
  DROP INDEX IF EXISTS idx_reconciliation_models_v2;
  DROP INDEX IF EXISTS idx_reconciliation_models_series;
  DROP INDEX IF EXISTS ux_reconciliation_models_series_version;
  DROP INDEX IF EXISTS ux_reconciliation_models_series_active;
  DROP INDEX IF EXISTS ux_reconciliation_models_series_draft;
  DROP INDEX IF EXISTS ux_reconciliation_models_supersedes;
  DROP INDEX IF EXISTS idx_reconciliation_runs_classification;
  ${V73_RESTORE_GOVERNANCE_V72_SQL}
  DELETE FROM unit_conversions WHERE pack_id='v73';
  DELETE FROM field_type_dimensions WHERE pack_id='v73';
  ALTER TABLE reconciliation_runs DROP COLUMN classification;
  ALTER TABLE reconciliation_runs DROP COLUMN diagnostics_json;
  ALTER TABLE reconciliation_runs DROP COLUMN evidence_json;
  ALTER TABLE reconciliation_runs DROP COLUMN model_version;
  ALTER TABLE reconciliation_runs DROP COLUMN model_definition_sha256;
  ALTER TABLE reconciliation_runs DROP COLUMN window_start;
  ALTER TABLE reconciliation_runs DROP COLUMN window_end;
  ALTER TABLE reconciliation_runs DROP COLUMN operating_mode;
  ALTER TABLE reconciliation_runs DROP COLUMN cycle_phase;
  ALTER TABLE reconciliation_models DROP COLUMN contract_version;
  ALTER TABLE reconciliation_models DROP COLUMN balance_kind;
  ALTER TABLE reconciliation_models DROP COLUMN system_boundary;
  ALTER TABLE reconciliation_models DROP COLUMN definition_v2_json;
  ALTER TABLE reconciliation_models DROP COLUMN applicable_modes_json;
  ALTER TABLE reconciliation_models DROP COLUMN applicable_cycle_phases_json;
  ALTER TABLE reconciliation_models DROP COLUMN valid_from;
  ALTER TABLE reconciliation_models DROP COLUMN valid_until;
  ALTER TABLE reconciliation_models DROP COLUMN definition_sha256;
  ALTER TABLE reconciliation_models DROP COLUMN requested_by;
  ALTER TABLE reconciliation_models DROP COLUMN requested_by_user_id;
  ALTER TABLE reconciliation_models DROP COLUMN approved_by_user_id;
  ALTER TABLE reconciliation_models DROP COLUMN approval_note;
  ALTER TABLE reconciliation_models DROP COLUMN supersedes_model_id;
  ALTER TABLE reconciliation_models DROP COLUMN model_series_id;
  ALTER TABLE field_type_dimensions DROP COLUMN n_exp;
`;

export const V72_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_config_changeset_no_self_review;
  DROP TRIGGER IF EXISTS trg_model_trainer_not_validator;
  DROP TRIGGER IF EXISTS trg_model_trainer_not_activator;
  DROP TRIGGER IF EXISTS trg_governance_grant_immutable;
  DROP TRIGGER IF EXISTS trg_governance_conflicting_model_duties;
  DROP TRIGGER IF EXISTS trg_governance_revocation_terminal;
  DROP INDEX IF EXISTS ux_governance_acl_active;
  DROP INDEX IF EXISTS idx_governance_acl_lookup;
  DROP INDEX IF EXISTS idx_governance_acl_scope;
  DROP TABLE IF EXISTS governance_acl_grants;
  DROP TABLE IF EXISTS configuration_change_items_v71;
  CREATE TABLE configuration_change_items_v71 (
    id TEXT PRIMARY KEY,
    change_set_id TEXT NOT NULL,
    configuration_domain TEXT NOT NULL CHECK(configuration_domain IN ('RULE','INDUSTRIAL_LIMIT','FIELD_CLASSIFICATION','ECONOMIC_PRICE_BOOK')),
    target_key TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(change_set_id) REFERENCES configuration_change_sets(id)
  );
  INSERT INTO configuration_change_items_v71
    (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
    SELECT id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at
    FROM configuration_change_items;
  DROP TABLE configuration_change_items;
  ALTER TABLE configuration_change_items_v71 RENAME TO configuration_change_items;
  CREATE INDEX idx_config_change_items_set ON configuration_change_items(change_set_id);
  ALTER TABLE configuration_change_sets DROP COLUMN site_code;
  ALTER TABLE configuration_change_sets DROP COLUMN plant_code;
  ALTER TABLE configuration_change_sets DROP COLUMN process_code;
  ALTER TABLE configuration_change_sets DROP COLUMN batch_id;
  ALTER TABLE model_qualifications DROP COLUMN assessed_by_user_id;
  ALTER TABLE model_validation_runs DROP COLUMN executed_by_user_id;
  ALTER TABLE production_evidence_snapshots DROP COLUMN derivation_source;
  ALTER TABLE production_evidence_snapshots DROP COLUMN derived_model_registry_id;
`;

/** v71 反向：先摘触发器与索引，再摘表，最后摘既有表上追加的列。 */
export const V71_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_artifact_version_immutable;
  DROP TRIGGER IF EXISTS trg_artifact_version_no_reactivate;
  DROP TRIGGER IF EXISTS trg_artifact_version_revoked_terminal;
  DROP INDEX IF EXISTS idx_artifact_versions_kind_scope;
  DROP INDEX IF EXISTS idx_artifact_versions_business_ref;
  DROP INDEX IF EXISTS idx_artifact_edges_upstream;
  DROP INDEX IF EXISTS idx_artifact_invalidations_root;
  DROP TABLE IF EXISTS artifact_dependency_edges;
  DROP TABLE IF EXISTS artifact_invalidations;
  DROP TABLE IF EXISTS artifact_versions;
  ALTER TABLE decision_run_manifests DROP COLUMN compiler_artifact_uid;
`;

/** v70 反向：先摘触发器与索引再摘列（两者都引用 semantic_id 列），最后摘修订表。 */
export const V70_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_field_dict_assign_semantic_id;
  DROP TRIGGER IF EXISTS trg_field_dict_semantic_id_immutable;
  DROP INDEX IF EXISTS ux_field_dict_semantic_id;
  DROP INDEX IF EXISTS idx_field_dict_mapping_status;
  DROP INDEX IF EXISTS idx_field_dict_source_scope;
  DROP INDEX IF EXISTS idx_field_semantic_revisions_field;
  DROP TABLE IF EXISTS field_semantic_revisions;
  ALTER TABLE field_dictionary DROP COLUMN semantic_id;
  ALTER TABLE field_dictionary DROP COLUMN quantity_kind;
  ALTER TABLE field_dictionary DROP COLUMN canonical_unit;
  ALTER TABLE field_dictionary DROP COLUMN value_semantics;
  ALTER TABLE field_dictionary DROP COLUMN instrument_role;
  ALTER TABLE field_dictionary DROP COLUMN decision_role;
  ALTER TABLE field_dictionary DROP COLUMN medium;
  ALTER TABLE field_dictionary DROP COLUMN phase;
  ALTER TABLE field_dictionary DROP COLUMN basis_mass_or_molar;
  ALTER TABLE field_dictionary DROP COLUMN basis_dry_or_wet;
  ALTER TABLE field_dictionary DROP COLUMN basis_actual_or_standard;
  ALTER TABLE field_dictionary DROP COLUMN basis_ref_temperature_c;
  ALTER TABLE field_dictionary DROP COLUMN basis_ref_pressure_kpa;
  ALTER TABLE field_dictionary DROP COLUMN sampling_period_s;
  ALTER TABLE field_dictionary DROP COLUMN expected_lag_min_s;
  ALTER TABLE field_dictionary DROP COLUMN expected_lag_max_s;
  ALTER TABLE field_dictionary DROP COLUMN control_relation;
  ALTER TABLE field_dictionary DROP COLUMN mapping_status;
  ALTER TABLE field_dictionary DROP COLUMN mapping_confidence;
  ALTER TABLE field_dictionary DROP COLUMN semantic_revision;
  ALTER TABLE field_dictionary DROP COLUMN source_profile_id;
  ALTER TABLE field_dictionary DROP COLUMN source_tag;
  ALTER TABLE field_dictionary DROP COLUMN asset_id;
`;

/** v69 反向：先摘索引再摘列（SQLite 拒绝摘掉被索引引用的列），最后摘报告表。 */
export const V69_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_batch_lifecycle;
  DROP INDEX IF EXISTS idx_batch_delivery_reports_scope;
  DROP TABLE IF EXISTS batch_delivery_reports;
  ALTER TABLE production_batches DROP COLUMN voided_at;
  ALTER TABLE production_batches DROP COLUMN voided_by;
  ALTER TABLE production_batches DROP COLUMN void_reason;
  ALTER TABLE production_batches DROP COLUMN superseded_by_batch_id;
`;

export const V68_REVERSE_SQL = `
  DROP TABLE IF EXISTS ml_window_feature_schemas;
  ALTER TABLE ml_training_snapshots DROP COLUMN window_feature_schema_hash;
  ALTER TABLE analysis_tasks DROP COLUMN window_feature_schema_hash;
`;

/**
 * v47 ⚑ 欠账清偿：给 `data_lineage_records.batch_id` 补回 → `production_batches(id)` 外键。
 *
 * SQLite 无 `ALTER TABLE ADD CONSTRAINT`，只能建表重建法（12 步法的事务内变体）：
 *   零孤儿预检 → 建新表（新 DDL 含 FK）→ 逐列 INSERT SELECT（保 id、保全部列值）→
 *   DROP 旧表 → RENAME 新表 → 重建索引 → 行数/FK 双核对。
 *
 * 几处必须成立的前提（已逐条核实）：
 *  · 无任何表以 FK 引用 data_lineage_records（data_transformations / data_usage_links 均为裸列），
 *    故 foreign_keys=ON 下 DROP 旧表不会触发子表违例，也无需关 PRAGMA（PRAGMA 在事务内为 no-op）。
 *  · 该表无触发器；两条既有索引（entity / import_batch）在重建后显式补回，并按 §17 加 batch/source 两条。
 *  · 零孤儿预检采「非空即中止」（成例 v43）：production_batches 此刻必为空表，任何非空 batch_id
 *    都是孤儿；与其静默 NULL 掉用户数据，不如整包回滚 + 明确报错（迁移失败不推进 user_version）。
 */
function migrateV47AddLineageBatchFk(db: Database.Database): void {
  // 前置父表齐备才重建：老 fixture 升级链（M4 的 v1/v2 库）里 data_lineage_records 的既有
  // 外键父表尚未建出，foreign_keys=ON 下往子表插数据会直接 "no such table" 整包炸掉。
  // 缺前置时跳过重建（该库此刻也没有批次数据可关联），待宿主表齐备后由后续包补。
  const tableExists = (name: string): boolean =>
    !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);
  for (const parent of ['data_lineage_records', 'historian_import_batches', 'field_dictionary', 'production_batches']) {
    if (!tableExists(parent)) {
      log.info(`[v47] 前置表 ${parent} 缺席，跳过 data_lineage_records.batch_id 外键重建（老库升级路径）`);
      return;
    }
  }

  const already = (db.prepare('PRAGMA foreign_key_list(data_lineage_records)').all() as Array<{
    table: string; from: string;
  }>).some(f => f.table === 'production_batches' && f.from === 'batch_id');
  if (already) return; // 幂等：存量库回退 user_version 重迁时不重复重建

  const orphan = (db.prepare(
    `SELECT COUNT(*) AS n FROM data_lineage_records
      WHERE batch_id IS NOT NULL
        AND batch_id NOT IN (SELECT id FROM production_batches)`
  ).get() as { n: number }).n;
  if (orphan > 0) {
    throw new MigrationError(
      `[v47] data_lineage_records 存在 ${orphan} 行 batch_id 未指向 production_batches(id)，` +
      '补 FK 会静默丢弃该关联，已中止。请先把这些批次标识实体化进 production_batches（或清空该列）后重启。'
    );
  }

  const nBefore = (db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get() as { n: number }).n;

  db.exec(`CREATE TABLE _v47_data_lineage_records_new (
    id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    field_code TEXT,
    value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
    acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
    verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
    quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
    source_system TEXT,
    source_tag TEXT,
    source_record_id TEXT,
    source_file_sha256 TEXT,
    source_locator TEXT,
    import_batch_id INTEGER,
    source_declared_by TEXT,
    source_declared_at TEXT,
    verified_by TEXT,
    verified_at TEXT,
    verification_note TEXT,
    original_value_json TEXT,
    current_value_json TEXT,
    unit TEXT,
    timestamp TEXT,
    quality_code TEXT,
    batch_id TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
    FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
    FOREIGN KEY (batch_id) REFERENCES production_batches(id),
    CHECK (
      acquisition_source <> 'FILE'
      OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL
          AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL
          AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)
    ),
    CHECK (
      acquisition_source <> 'MANUAL'
      OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL)
    )
  )`);

  const COLS = [
    'id', 'entity_type', 'entity_id', 'field_code', 'value_kind', 'acquisition_source',
    'verification_status', 'quality_grade', 'source_system', 'source_tag', 'source_record_id',
    'source_file_sha256', 'source_locator', 'import_batch_id', 'source_declared_by',
    'source_declared_at', 'verified_by', 'verified_at', 'verification_note',
    'original_value_json', 'current_value_json', 'unit', 'timestamp', 'quality_code',
    'batch_id', 'version', 'created_at',
  ].join(', ');
  db.exec(`INSERT INTO _v47_data_lineage_records_new (${COLS}) SELECT ${COLS} FROM data_lineage_records`);

  db.exec('DROP TABLE data_lineage_records');
  db.exec('ALTER TABLE _v47_data_lineage_records_new RENAME TO data_lineage_records');

  // 索引随旧表一并消失，此处补回（前两条=v46 既有，后两条=DB 清单 §17 必建）
  db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_entity ON data_lineage_records(entity_type, entity_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_import_batch ON data_lineage_records(import_batch_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_lineage_batch ON data_lineage_records(batch_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_lineage_source ON data_lineage_records(source_system, source_record_id)`);

  const nAfter = (db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get() as { n: number }).n;
  if (nAfter !== nBefore) {
    throw new MigrationError(`[v47] data_lineage_records 重建后行数 ${nAfter} ≠ 重建前 ${nBefore}`);
  }
}

/**
 * 迁移专属错误（V5.2 M2 / 审计 R-1）：标记「版本化迁移执行失败」，供 `initDatabase` 区分——
 * 迁移失败必须**硬停并保留原库**，绝不可掉进 fallback 空库路径（会孤儿化真实数据）。
 */
export class MigrationError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'MigrationError';
  }
}

/** ml_model_registry 重建后新 DDL（v34 逐列不变，仅 training_job_id → training_run_evidence_id）。 */
const V42_ML_MODEL_REGISTRY_DDL = `CREATE TABLE ml_model_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_version TEXT NOT NULL UNIQUE,
  process_code TEXT NOT NULL,
  training_run_evidence_id INTEGER NOT NULL UNIQUE,
  training_run_id TEXT NOT NULL UNIQUE,
  dataset_sha256 TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL UNIQUE,
  training_metrics_json TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  artifact_paths_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','approved','active','retired')),
  created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  validated_by_user_id INTEGER, validated_by_name TEXT, validated_at TEXT,
  approved_by_user_id INTEGER, approved_by_name TEXT, approved_at TEXT, approval_note TEXT,
  activated_by_user_id INTEGER, activated_by_name TEXT, activated_at TEXT,
  retired_at TEXT, retired_reason TEXT,
  FOREIGN KEY(training_run_evidence_id) REFERENCES model_training_runs(id)
)`;

/** ml_model_registry 两索引（含每工艺唯一 active 部分索引）——rebuild 后重建。 */
const V42_ML_MODEL_REGISTRY_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_ml_model_registry_process_status ON ml_model_registry(process_code, status, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_registry_one_active_process ON ml_model_registry(process_code) WHERE status = 'active'`,
];

/**
 * ml_model_cards（v35 逐列不变）——重建 ml_model_registry 时必须同步重建它。
 * 原因：RENAME TABLE 会把子表 FK 引用改写到临时名（`legacy_alter_table` 仅管 trigger/view，不管 FK），
 * 若只重建父表、drop 临时父表，子表 FK 会指向已删表 → 后续写 cards 时 "no such table" 报错。
 * ml_model_cards 是叶子（无表引用它），随父表一并 rename→重建→回填→drop 旧表，外键干净锚定新注册表。
 */
const V42_ML_MODEL_CARDS_DDL = `CREATE TABLE ml_model_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_registry_id INTEGER NOT NULL UNIQUE,
  model_version TEXT NOT NULL,
  process_code TEXT NOT NULL,
  card_json TEXT NOT NULL,
  card_sha256 TEXT NOT NULL,
  industrial_validation_json TEXT NOT NULL DEFAULT '{}',
  generated_by_user_id INTEGER,
  generated_by_name TEXT NOT NULL,
  generated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(model_registry_id) REFERENCES ml_model_registry(id)
)`;
const V42_ML_MODEL_CARDS_INDEX = `CREATE INDEX IF NOT EXISTS idx_ml_model_cards_process ON ml_model_cards(process_code, updated_at DESC)`;

interface V42TrainingJobRow {
  id: number; staging_item_id: number | null; process_code: string; status: string; execution_status: string | null;
  dataset_snapshot_json: string; dataset_sha256: string; model_version: string | null;
  validation_json: string | null; training_config_json: string | null; training_run_id: string | null;
  training_metrics_json: string | null; artifact_paths_json: string | null; training_log_json: string | null;
  failure_reason: string | null; created_by_user_id: number | null; created_by_name: string | null;
  created_at: string | null; started_at: string | null; finished_at: string | null;
}

interface V42RegistryRow {
  id: number; model_version: string | null; process_code: string; training_job_id: number;
  training_run_id: string | null; dataset_sha256: string; evidence_sha256: string;
  training_metrics_json: string; validation_json: string; artifact_paths_json: string; status: string;
  created_by_user_id: number | null; created_by_name: string; created_at: string;
  validated_by_user_id: number | null; validated_by_name: string | null; validated_at: string | null;
  approved_by_user_id: number | null; approved_by_name: string | null; approved_at: string | null; approval_note: string | null;
  activated_by_user_id: number | null; activated_by_name: string | null; activated_at: string | null;
  retired_at: string | null; retired_reason: string | null;
}

interface V42StagingRow {
  id: number; process_code: string; status: string; dataset_snapshot_json: string; dataset_sha256: string;
  created_by_name: string | null; created_at: string | null; experiment_id: number | null;
}

/**
 * V6.0 Q1 · v42 训练解耦数据迁移（在 v42 包事务内、statements 建表后执行）。
 * 仅迁移被 ml_model_registry 引用的训练收据（孤儿 job 不迁，随 v43 消亡），逐行核对
 * process_code/dataset_sha256/training_run_id/model_version 与数据集哈希；随后以 legacy_alter_table
 * 改名法重建 ml_model_registry（保 id 护 ml_model_cards 外键），training_job_id → training_run_evidence_id。
 * 任一不符 → 抛 MigrationError（框架整包回滚、user_version 停在 v41）。
 */
function migrateV42TrainingDecoupling(db: Database.Database): void {
  // 包头断言 A/B
  const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
  const nReg = (db.prepare('SELECT COUNT(*) AS n FROM ml_model_registry').get() as { n: number }).n;

  // 第 2 步：迁移训练收据（仅被 registry 引用的行）
  const regs = db.prepare('SELECT * FROM ml_model_registry ORDER BY id').all() as V42RegistryRow[];
  const jobToRun = new Map<number, number>();
  const insCandidate = db.prepare(`INSERT INTO model_training_candidates
    (process_code, source_type, source_reference, dataset_snapshot_json, dataset_sha256, status, created_by_name, created_at)
    VALUES (?,?,?,?,?,?,?,?)`);
  const insRun = db.prepare(`INSERT INTO model_training_runs
    (candidate_id, process_code, source_type, source_reference, training_run_id, training_config_json,
     dataset_snapshot_json, dataset_sha256, training_metrics_json, validation_json, artifact_paths_json,
     training_log_json, failure_reason, status, created_by_user_id, created_by_name, created_at, started_at, finished_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  for (const r of regs) {
    const job = db.prepare('SELECT * FROM experiment_training_jobs WHERE id=?').get(r.training_job_id) as V42TrainingJobRow | undefined;
    const fail = (why: string): never => {
      throw new MigrationError(`[v42] 训练收据迁移核对失败（ml_model_registry.id=${r.id}，training_job_id=${r.training_job_id}）：${why}`);
    };
    if (!job) fail('引用的 experiment_training_jobs 行不存在');
    const j = job as V42TrainingJobRow;
    if (j.process_code !== r.process_code) fail(`process_code 不符（job=${j.process_code} / reg=${r.process_code}）`);
    if (j.dataset_sha256 !== r.dataset_sha256) fail('dataset_sha256 不符');
    if (j.training_run_id !== r.training_run_id) fail('training_run_id 不符');
    // model_version 两侧均 NULL 合法（未回写场景理论上不可达——registry.model_version NOT NULL）；
    // 单侧 NULL 或值漂移均为证据不连续（Fable 评审修正：设计 §1 要求值相等，原实现只查了单侧 NULL）
    if (j.model_version !== r.model_version) fail(`model_version 不符（job=${j.model_version ?? 'null'} / reg=${r.model_version ?? 'null'}）`);
    // 重算数据集哈希，防库内篡改
    const recomputed = createHash('sha256').update(j.dataset_snapshot_json).digest('hex');
    if (recomputed !== j.dataset_sha256) fail('dataset_snapshot_json 重算哈希与 dataset_sha256 不符');
    // 旧双条件 = 新表 status='validated' 语义
    if (j.status !== 'validated' || j.execution_status !== 'succeeded') {
      fail(`job 非 validated+succeeded（status=${j.status} / execution_status=${j.execution_status ?? 'null'}）`);
    }
    if (j.training_metrics_json == null || j.validation_json == null || j.artifact_paths_json == null) {
      fail('job 缺少 training_metrics_json/validation_json/artifact_paths_json，无法搬运为训练证据');
    }

    // staging（存在则建/复用候选）
    let candidateId: number | null = null;
    if (j.staging_item_id != null) {
      const staging = db.prepare('SELECT * FROM training_staging_items WHERE id=?').get(j.staging_item_id) as V42StagingRow | undefined;
      if (staging) {
        const existing = db.prepare('SELECT id FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?')
          .get(staging.process_code, staging.dataset_sha256) as { id: number } | undefined;
        if (existing) {
          candidateId = existing.id;
        } else {
          candidateId = Number(insCandidate.run(
            staging.process_code, 'FEEDBACK', `legacy:experiment_records:${staging.experiment_id ?? ''}`,
            staging.dataset_snapshot_json, staging.dataset_sha256, staging.status,
            staging.created_by_name || 'legacy-migration', staging.created_at || new Date().toISOString(),
          ).lastInsertRowid);
        }
      }
    }

    const runId = Number(insRun.run(
      candidateId, j.process_code, 'LEGACY_MIGRATED', `legacy:experiment_training_jobs:${j.id}`,
      j.training_run_id, j.training_config_json, j.dataset_snapshot_json, j.dataset_sha256,
      j.training_metrics_json, j.validation_json, j.artifact_paths_json, j.training_log_json, j.failure_reason,
      'validated', j.created_by_user_id, j.created_by_name || 'legacy-migration',
      j.created_at || new Date().toISOString(), j.started_at, j.finished_at,
    ).lastInsertRowid);
    jobToRun.set(r.training_job_id, runId);
  }

  // 第 3 步：重建 ml_model_registry（保 id，training_job_id → training_run_evidence_id）。
  // 父表有子表 ml_model_cards 的外键；事务内 FK=ON 无法用官方 FK-OFF 重建配方，故随父表一并重建叶子子表，
  // 让子表外键干净锚定重建后的新注册表（RENAME 会把子表 FK 改写到临时名，只重建父表会留悬空引用）。
  db.exec('ALTER TABLE ml_model_cards RENAME TO _v42_ml_model_cards_old');
  db.exec('ALTER TABLE ml_model_registry RENAME TO _v42_ml_model_registry_old');
  db.exec(V42_ML_MODEL_REGISTRY_DDL);
  const insReg = db.prepare(`INSERT INTO ml_model_registry
    (id, model_version, process_code, training_run_evidence_id, training_run_id, dataset_sha256, evidence_sha256,
     training_metrics_json, validation_json, artifact_paths_json, status, created_by_user_id, created_by_name, created_at,
     validated_by_user_id, validated_by_name, validated_at, approved_by_user_id, approved_by_name, approved_at, approval_note,
     activated_by_user_id, activated_by_name, activated_at, retired_at, retired_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const oldRows = db.prepare('SELECT * FROM _v42_ml_model_registry_old ORDER BY id').all() as V42RegistryRow[];
  for (const o of oldRows) {
    const runEvidenceId = jobToRun.get(o.training_job_id);
    if (runEvidenceId == null) {
      throw new MigrationError(`[v42] 双保险失败：ml_model_registry.id=${o.id} 的 training_job_id=${o.training_job_id} 未生成训练证据行`);
    }
    insReg.run(
      o.id, o.model_version, o.process_code, runEvidenceId, o.training_run_id, o.dataset_sha256, o.evidence_sha256,
      o.training_metrics_json, o.validation_json, o.artifact_paths_json, o.status, o.created_by_user_id, o.created_by_name, o.created_at,
      o.validated_by_user_id, o.validated_by_name, o.validated_at, o.approved_by_user_id, o.approved_by_name, o.approved_at, o.approval_note,
      o.activated_by_user_id, o.activated_by_name, o.activated_at, o.retired_at, o.retired_reason,
    );
  }
  // 叶子子表回建 + 回填（外键锚定新 ml_model_registry），保 id
  db.exec(V42_ML_MODEL_CARDS_DDL);
  db.exec(`INSERT INTO ml_model_cards SELECT * FROM _v42_ml_model_cards_old`);
  db.exec('DROP TABLE _v42_ml_model_cards_old'); // 先删子（其 FK 已被 RENAME 改写指向旧父，无所谓）
  db.exec('DROP TABLE _v42_ml_model_registry_old'); // 再删旧父：新子表已指向新父，旧父无引用 → 安全
  for (const idx of V42_ML_MODEL_REGISTRY_INDEXES) db.exec(idx);
  db.exec(V42_ML_MODEL_CARDS_INDEX);

  // 包尾断言 C/D/E/F
  const nRegAfter = (db.prepare('SELECT COUNT(*) AS n FROM ml_model_registry').get() as { n: number }).n;
  if (nRegAfter !== nReg) throw new MigrationError(`[v42] 重建后 ml_model_registry 行数 ${nRegAfter} ≠ 迁移前 ${nReg}`);
  const nRuns = (db.prepare('SELECT COUNT(*) AS n FROM model_training_runs').get() as { n: number }).n;
  if (nRuns !== nReg) throw new MigrationError(`[v42] model_training_runs 行数 ${nRuns} ≠ 注册模型数 ${nReg}`);
  const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
  if (fkAfter > fkBefore) throw new MigrationError(`[v42] foreign_key_check 命中数由 ${fkBefore} 升至 ${fkAfter}（迁移引入孤儿）`);
  const drifted = db.prepare(`SELECT reg.id AS id FROM ml_model_registry reg
    LEFT JOIN model_training_runs run ON run.id = reg.training_run_evidence_id
    WHERE run.id IS NULL OR run.dataset_sha256 <> reg.dataset_sha256
       OR IFNULL(run.training_run_id,'') <> IFNULL(reg.training_run_id,'')`).all() as Array<{ id: number }>;
  if (drifted.length > 0) {
    throw new MigrationError(`[v42] 抽验失败：${drifted.length} 行注册模型与训练证据 dataset_sha256/training_run_id 不一致`);
  }
}

/**
 * v43 退役删表序（严格子→父）。DROP TABLE 会自动删除各表专属索引/触发器，无需显式 DROP INDEX。
 * 删除序中 doe_* 先于 experiment_records（experiment_records 有指向 doe_* 的外键），
 * 因预检保证 experiment_records 为 0 行，先删父不触发外键违例（隐式 DELETE 无子行）。
 */
export const V43_RETIRE_TABLES: readonly string[] = [
  'doe_campaign_constraints', 'doe_campaign_factors', 'doe_runs', 'doe_campaigns',
  'experiment_training_jobs', 'training_staging_items', 'experiment_sample_events',
  'experiment_feedback_candidates', 'experiment_attachments', 'experiment_measurements',
  'experiment_samples', 'experiment_assignments', 'experiment_records',
  'hazop_rows', 'hazop_studies', 'moc_requests',
];

/**
 * 空表豁免面：experiment_training_jobs / training_staging_items 允许存在**已由 v42 迁移进
 * model_training_runs**（source_reference='legacy:experiment_training_jobs:'+job.id）的行——
 * v42 只复制不删除，本包才删除来源。其余 14 张表必须 0 行；任一豁免面之外的行 → 中止并报表名+行数。
 */
const V43_MIGRATED_EXEMPT_TABLES = new Set(['experiment_training_jobs', 'training_staging_items']);

/**
 * V6.0 Q4：非核心模块（DOE/实验/HAZOP/MOC）退役删表。
 * 预检不满足任一 → 抛 MigrationError（框架整包回滚、user_version 停在 v42、原库结构与数据不变）。
 */
function migrateV43RetireNonCore(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const rowCount = (name: string): number =>
    Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);

  // —— 预检 ①：生成待删除对象清单（表名 + 专属索引名），供审计留痕 ——
  const dropManifest: Array<{ table: string; rows: number; indexes: string[] }> = [];
  for (const tbl of V43_RETIRE_TABLES) {
    if (!tableExists(tbl)) continue; // 防御：库若从未建过该表（异常态），跳过而非崩溃
    const indexes = (db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND name NOT LIKE 'sqlite_autoindex_%'"
    ).all(tbl) as Array<{ name: string }>).map(r => r.name);
    dropManifest.push({ table: tbl, rows: rowCount(tbl), indexes });
  }
  log.info(`[v43] 退役删表待删清单：${JSON.stringify(dropManifest)}`);

  // —— 预检 ②：记录提交前 foreign_key_check（仅记数，不阻断）——
  // 不硬断言 fkBefore===0：Q1 设计的「空表豁免面」（experiment_training_jobs/training_staging_items
  // 保留已迁移行、而其 FK 祖先 experiment_records 须为 0 行）本身就会产生指向空表的孤儿；
  // 强行 fkBefore===0 会误杀正是要放行的已迁移场景。真正的安全保证由「删净后 fkAfter===0」承担
  // （16 张表连同其相互外键一并删除，保留表对退役表零外键——已核验）。
  const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
  log.info(`[v43] 迁移前 foreign_key_check 命中数=${fkBefore}（仅记录；退役表相互外键将随删表消失）`);

  // —— 预检 ③：空表断言（豁免已迁移训练收据）——
  const violations: Array<{ table: string; count: number }> = [];
  for (const tbl of V43_RETIRE_TABLES) {
    if (!tableExists(tbl)) continue;
    if (!V43_MIGRATED_EXEMPT_TABLES.has(tbl)) {
      const n = rowCount(tbl);
      if (n > 0) violations.push({ table: tbl, count: n });
    }
  }
  // experiment_training_jobs：非豁免行 = 未被 model_training_runs.source_reference 引用的 job
  if (tableExists('experiment_training_jobs') && tableExists('model_training_runs')) {
    const orphanJobs = Number((db.prepare(
      `SELECT COUNT(*) AS n FROM experiment_training_jobs j
        WHERE NOT EXISTS (
          SELECT 1 FROM model_training_runs r
           WHERE r.source_reference = 'legacy:experiment_training_jobs:' || j.id
        )`
    ).get() as { n: number }).n);
    if (orphanJobs > 0) violations.push({ table: 'experiment_training_jobs', count: orphanJobs });
  } else if (tableExists('experiment_training_jobs') && rowCount('experiment_training_jobs') > 0) {
    // model_training_runs 不存在（异常态）却仍有 job 行 → 无从证明已迁移，一律中止
    violations.push({ table: 'experiment_training_jobs', count: rowCount('experiment_training_jobs') });
  }
  // training_staging_items：非豁免行 = 其不是任何「已迁移 job」的 staging_item_id
  if (tableExists('training_staging_items')) {
    const migratedRunsExist = tableExists('model_training_runs');
    const orphanStaging = migratedRunsExist ? Number((db.prepare(
      `SELECT COUNT(*) AS n FROM training_staging_items s
        WHERE NOT EXISTS (
          SELECT 1 FROM experiment_training_jobs j
            JOIN model_training_runs r
              ON r.source_reference = 'legacy:experiment_training_jobs:' || j.id
           WHERE j.staging_item_id = s.id
        )`
    ).get() as { n: number }).n) : rowCount('training_staging_items');
    if (orphanStaging > 0) violations.push({ table: 'training_staging_items', count: orphanStaging });
  }
  if (violations.length > 0) {
    const detail = violations.map(v => `${v.table}(${v.count} 行)`).join('、');
    throw new MigrationError(`[v43] 退役删表预检失败：以下表存在豁免面之外的未迁移记录，已中止：${detail}`);
  }

  // —— 执行删表（子→父）——
  for (const tbl of V43_RETIRE_TABLES) {
    db.exec(`DROP TABLE IF EXISTS "${tbl}"`);
  }

  // —— 提交前收尾断言：全部退役表已删除 + foreign_key_check 仍为 0 ——
  const residual = V43_RETIRE_TABLES.filter(tableExists);
  if (residual.length > 0) {
    throw new MigrationError(`[v43] 删表后仍残留退役表：${residual.join('、')}`);
  }
  const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
  if (fkAfter !== 0) {
    throw new MigrationError(`[v43] 删表后 foreign_key_check 命中 ${fkAfter} 处外键孤儿（退役删表引入悬挂外键）`);
  }
}

/**
 * V6.0 · 存量库升级前置工具（`scripts/db-retire-noncore.js` 与其测试段共用）。
 *
 * v43 采「非空即中止」防静默删数据（Q4 评审结论）；代价是**存量库**（V6.0 前已积累
 * DOE/HAZOP/MOC/实验数据的开发库或现场部署库）启动即撞 v43 预检、迁移整包回滚、应用拒启。
 * 本组函数提供唯一被批准的逃生路径：操作员**显式**运行 CLI → 先把退役表整表导出成 JSON 存档 →
 * 清空这些表的行 → 重启应用，v43 预检见空表即放行。裁定 1（开发环境数据=合成/演示）下清空安全；
 * 现场部署由 JSON 存档兜底，绝不"静默"（自动迁移期删=静默，此处操作员手动跑=显式）。
 * 三函数一律复用 V43_RETIRE_TABLES 单一清单（裁定 5），不在别处再列退役表名。
 * 只清行、不删表——删表仍由 v43 迁移在下一次启动时完成（保持删表序与外键收尾断言的唯一权威）。
 */
function _v43TableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function _v43RowCount(db: Database.Database, name: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);
}

/** 列出仍存在且非空的退役表及其行数（空库 / 已迁移库返回空数组）。 */
export function collectRetiredNonCoreRows(
  db: Database.Database,
): Array<{ table: string; rows: number }> {
  const out: Array<{ table: string; rows: number }> = [];
  for (const tbl of V43_RETIRE_TABLES) {
    if (!_v43TableExists(db, tbl)) continue;
    const n = _v43RowCount(db, tbl);
    if (n > 0) out.push({ table: tbl, rows: n });
  }
  return out;
}

/** 导出所有非空退役表的全部行（键=表名），供 CLI 落 JSON 存档。 */
export function dumpRetiredNonCoreRows(db: Database.Database): Record<string, unknown[]> {
  const dump: Record<string, unknown[]> = {};
  for (const { table } of collectRetiredNonCoreRows(db)) {
    dump[table] = db.prepare(`SELECT * FROM "${table}"`).all();
  }
  return dump;
}

/**
 * 清空退役表行（不删表）。退役表之间既有 DOE 内部子→父依赖，也有
 * experiment_records → doe_* 的跨组反向依赖，无法靠 V43_RETIRE_TABLES 的单一静态顺序
 * 同时满足所有即时外键检查。事务内开启 defer_foreign_keys，把约束校验推迟到所有退役行
 * 都清空后的提交点；若仍有保留表引用退役行，提交仍会失败并整体回滚。返回被删总行数。
 */
export function purgeRetiredNonCoreRows(db: Database.Database): number {
  let total = 0;
  const tx = db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    for (const tbl of V43_RETIRE_TABLES) {
      if (!_v43TableExists(db, tbl)) continue;
      const n = _v43RowCount(db, tbl);
      if (n > 0) {
        db.exec(`DELETE FROM "${tbl}"`);
        total += n;
      }
    }
  });
  tx();
  return total;
}

/**
 * 注册表最新版本（= 全新库建成 / 存量库升级完成后应达到的 user_version）。
 * 供升级前快照（M2）判断「是否有待迁移包」与迁移后版本终检（M3）复用。
 */
export const LATEST_MIGRATION_VERSION: number =
  VERSIONED_MIGRATIONS.length > 0
    ? VERSIONED_MIGRATIONS[VERSIONED_MIGRATIONS.length - 1].version
    : LEGACY_BASELINE_VERSION;

/**
 * dry-run 预览（审计 D-1 最小实现）：给定当前 user_version，返回将要应用的迁移包（**不执行**）。
 * 升级前快照与后续 M4 演练脚本复用，避免「要知道会跑哪些包只能真跑一遍」。
 */
export function getMigrationPlan(currentVersion: number): Array<{ version: number; label: string }> {
  return VERSIONED_MIGRATIONS
    .filter(m => m.version > currentVersion)
    .map(m => ({ version: m.version, label: m.label }));
}

/** V-2（M3）：v3 全局唯一索引因历史脏数据被跳过时的持久化标记键（app_settings）。 */
const PENDING_UNIQUE_INDEX_SETTING = 'migration_pending__unique_idx_node_metrics_field';

/**
 * 安全写迁移标记到 app_settings（advisory，不阻断迁移主体）。value=null 删除。
 * app_settings 若尚未建表（极早期）则静默跳过。
 */
function _setMigrationSetting(db: Database.Database, key: string, value: string | null): void {
  try {
    const exists = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='app_settings'"
    ).get();
    if (!exists) return;
    if (value === null) {
      db.prepare('DELETE FROM app_settings WHERE setting_key = ?').run(key);
    } else {
      db.prepare(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`
      ).run(key, value);
    }
  } catch { /* advisory：标记写失败不阻断迁移 */ }
}

/**
 * 迁移后哨兵表（存在性检查）：核心表 + 各波次代表性迁移表，缺一即视为结构漂移。
 * ⚠ 不含 idx_node_metrics_field 唯一索引——它在存量脏库上会被 v3 优雅降级跳过（合法），不能当硬指标。
 */
const POST_MIGRATION_SENTINEL_TABLES = [
  'analysis_tasks', 'recommendations', 'field_classification', 'app_settings', 'audit_logs',
  'cp_graph_nodes', 'cp_graph_node_metrics', 'decision_snapshots',
  'model_champion_decisions',
  // V6.0 Q4（v43 退役）：moc_requests / doe_campaigns / experiment_records 三张哨兵随退役删表一并摘除
  // （删了表却仍列为必备表会令 verifyPostMigration 硬停）。
  'workflow_action_logs', 'decision_run_manifests', // v23：工作流/复现底座
  'whatif_runs',
  'model_training_runs', // v42：训练解耦通用训练证据表
  'system_runtime_profiles', // v44：运行模式档案（PRODUCTION 证据门的开关所在）
  'batch_economic_results', 'recommendation_effectiveness', 'causal_attribution_reports',
];

// 已知历史兼容面：早期 decision_snapshots 未强制任务父行，现装机可能留有孤儿。
// 只有这里显式列出的旧表可降级为告警；V6 正式事实表及其余表一律 fail-closed。
const NON_BLOCKING_LEGACY_FK_TABLES = new Set(['decision_snapshots']);

/**
 * M3 迁移后校验（审计 V-1/V-2/V-3）：所有迁移应用完毕后运行。
 * - **版本终检**：user_version 应 == LATEST（< 视为迁移未完成→硬停；> 视为降级→仅告警不阻断）。
 * - **哨兵表存在性**（总是跑，廉价）：缺失 → 硬停。
 * - **结构完整性**：V6 最新事实表结构与 `foreign_key_check` 每次启动都校验；
 *   `integrity_check` 仅在本次确有迁移应用时运行。
 * - 外键孤儿默认硬停；仅 `NON_BLOCKING_LEGACY_FK_TABLES` 中具名历史表可告警放行。
 * 任何硬停都抛 `MigrationError`，复用 M2 的 `initDatabase` 硬停链路（不落 fallback 空库、原库不动）。
 */
export function verifyPostMigration(database: Database.Database, appliedAny: boolean): void {
  const version = database.pragma('user_version', { simple: true }) as number;
  if (version < LATEST_MIGRATION_VERSION) {
    throw new MigrationError(
      `[DB Migration Verify] 迁移未达最新版本：库在 v${version}，应为 v${LATEST_MIGRATION_VERSION}（迁移可能中断）`
    );
  }
  if (version > LATEST_MIGRATION_VERSION) {
    throw new MigrationError(
      `[DB Migration Verify] 库版本 v${version} 高于本程序已知最新 v${LATEST_MIGRATION_VERSION}`
      + `——当前程序过旧，已阻断写入以保护未知结构。`
    );
  }

  const missing = POST_MIGRATION_SENTINEL_TABLES.filter(tbl =>
    !database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl)
  );
  if (missing.length > 0) {
    throw new MigrationError(
      `[DB Migration Verify] 迁移后关键表缺失（结构漂移）：${missing.join('、')}`
    );
  }

  const fieldIndexes = database.prepare('PRAGMA index_list(cp_graph_node_metrics)').all() as Array<{
    name: string; unique: number;
  }>;
  const uniqueFieldIndex = fieldIndexes.some(
    row => row.name === 'idx_node_metrics_field' && Number(row.unique) === 1
  );
  const pendingUnique = database.prepare(
    'SELECT setting_value FROM app_settings WHERE setting_key = ?'
  ).get(PENDING_UNIQUE_INDEX_SETTING) as { setting_value: string } | undefined;
  if (!uniqueFieldIndex || pendingUnique?.setting_value) {
    throw new MigrationError(
      `[DB Migration Verify] field_code 全局唯一 DB 约束未成立`
      + (pendingUnique?.setting_value ? `（历史重复：${pendingUnique.setting_value}）` : '')
    );
  }

  verifyV53Schema(database);
  verifyV54Schema(database);
  verifyBatchEconomicResultSchema(database, '[DB Migration Verify]');
  verifyConfigChangeOwnershipSchema(database, '[DB Migration Verify]');
  verifyV59SourceProfiles(database);
  verifyV75MeasurementSemantics(database);
  verifyV76SteadyAlignment(database);
  verifyV77DecisionProof(database);

  if (appliedAny) {
    const integrity = database.pragma('integrity_check', { simple: true }) as unknown as string;
    if (integrity !== 'ok') {
      throw new MigrationError(
        `[DB Migration Verify] 迁移后 integrity_check 未通过：${String(integrity).slice(0, 200)}`
      );
    }
  }

  try {
    const fk = database.pragma('foreign_key_check') as Array<{ table?: string; rowid?: number }>;
    const blocking = fk.filter(row => !row.table || !NON_BLOCKING_LEGACY_FK_TABLES.has(row.table));
    const tolerated = fk.filter(row => !!row.table && NON_BLOCKING_LEGACY_FK_TABLES.has(row.table));
    if (blocking.length > 0) {
      const details = blocking.slice(0, 12)
        .map(row => `${row.table ?? '<unknown>'}#${row.rowid ?? '?'}`).join('、');
      throw new MigrationError(
        `[DB Migration Verify] foreign_key_check 命中 ${blocking.length} 处非豁免孤儿：${details}`
      );
    }
    if (tolerated.length > 0) {
      const tables = Array.from(new Set(tolerated.map(v => v.table))).join('、');
      log.warn(
        `[DB Migration Verify] foreign_key_check 命中 ${tolerated.length} 处具名历史豁免孤儿（表：${tables}），`
        + `已按兼容白名单放行；建议后续数据清理。`
      );
    }
  } catch (e) {
    if (e instanceof MigrationError) throw e;
    throw new MigrationError(
      `[DB Migration Verify] foreign_key_check 执行失败：${(e as Error).message}`,
      e
    );
  }
}

/**
 * 基线第一遍（createAllTables 的第一步，主 schema CREATE 之前）：
 * 存量库在此补列/改造旧表。此时不 stamp——部分列只存在于基线数组的 ALTER 中
 * （主 CREATE 块没有），全新库须等主 CREATE 建完表后由第二遍
 * finalizeMigrationBaseline 补齐这些列，两遍都过了才 stamp v1。
 */
export function migrateOldTables(database: Database.Database): void {
  // 全新库判定必须在任何建表之前做（migrateOldTables 是 createAllTables 的第一步）
  const tableCount = (database.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'"
  ).get() as { n: number }).n;
  const isFreshDb = tableCount === 0;

  const currentVersion = database.pragma('user_version', { simple: true }) as number;

  if (currentVersion < LEGACY_BASELINE_VERSION) {
    database.transaction(() => {
      runLegacyBaseline(database, isFreshDb);
    })();
  }

  // 模板种子保持"每次启动、空表才插"语义（不随版本 stamp 跳过）
  seedLegacyTemplateData(database);
}

/**
 * 基线第二遍 + stamp + 版本化迁移（主 schema CREATE 之后调用）：
 * 补齐"目标表刚由主 CREATE 建出"的 ALTER 类语句（此遍 no such table 一律静默——
 * 缺表即真不在 schema 中，第一遍已对存量库告警过），随后 stamp v1；
 * v2+ 的 VERSIONED_MIGRATIONS 在完整 schema 上逐包执行。
 */
export function finalizeMigrationBaseline(database: Database.Database): void {
  let currentVersion = database.pragma('user_version', { simple: true }) as number;
  let appliedAny = false;

  if (currentVersion < LEGACY_BASELINE_VERSION) {
    try {
      database.transaction(() => {
        runLegacyBaseline(database, true);
        database.pragma(`user_version = ${LEGACY_BASELINE_VERSION}`);
      })();
    } catch (e) {
      // 基线 stamp 失败同样属迁移失败：包成 MigrationError，让启动层硬停、保留原库（R-1）。
      throw new MigrationError(
        `[DB Migration] legacy 基线 stamp v${LEGACY_BASELINE_VERSION} 失败，已回滚：${(e as Error).message}`,
        e
      );
    }
    currentVersion = LEGACY_BASELINE_VERSION;
    appliedAny = true;
  }

  for (const m of VERSIONED_MIGRATIONS) {
    if (m.version <= currentVersion) continue;
    if (m.version !== currentVersion + 1) {
      throw new MigrationError(
        `[DB Migration] 迁移版本不连续：库在 v${currentVersion}，下一包却是 v${m.version}（${m.label}）`
      );
    }
    // 每包独立事务：失败整包回滚、user_version 不前进。
    // R-1：任何失败都包成 MigrationError 上抛，阻止半迁移库继续运行、并让 initDatabase 硬停（不落 fallback 空库）。
    try {
      database.transaction(() => {
        for (const sql of m.statements) database.exec(sql);
        if (m.run) m.run(database);
        database.pragma(`user_version = ${m.version}`);
      })();
    } catch (e) {
      throw new MigrationError(
        `[DB Migration] 应用 v${m.version}（${m.label}）失败，已回滚该包、user_version 仍为 v${currentVersion}：${(e as Error).message}`,
        e
      );
    }
    currentVersion = m.version;
    appliedAny = true;
    log.info(`[DB Migration] 已应用 v${m.version}：${m.label}`);
  }

  // M3：迁移后校验（版本终检 + 哨兵表 + 结构完整性）。失败抛 MigrationError → initDatabase 硬停。
  verifyPostMigration(database, appliedAny);
}

/**
 * v0→v1 legacy 基线：历史累积的幂等迁移数组。已冻结，新迁移走 VERSIONED_MIGRATIONS。
 * 错误策略：duplicate column / already exists = 幂等预期，静默；
 * no such table = 仅全新库第一/二遍预期（ALTER 排在主 schema CREATE 之前）静默；
 * 存量库的缺表及其余非幂等错误一律抛出，整包回滚且不得 stamp v1。
 */
function runLegacyBaseline(database: Database.Database, isFreshDb: boolean): void {
  const tableExists = (tableName: string): boolean => {
    const row = database.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
    ).get(tableName);
    return !!row;
  };

  const columnExists = (tableName: string, columnName: string): boolean => {
    const rows = database.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
    return rows.some(r => r.name === columnName);
  };

  if (tableExists('task_field_mappings') && !columnExists('task_field_mappings', 'external_call_id')) {
    database.exec(`DROP TABLE IF EXISTS task_field_mappings`);
  }

  const migrations = [
    'ALTER TABLE process_metric_definitions ADD COLUMN safe_range_min REAL',
    'ALTER TABLE process_metric_definitions ADD COLUMN safe_range_max REAL',
    'ALTER TABLE process_metric_definitions ADD COLUMN constraint_type TEXT DEFAULT \'soft\'',
    'ALTER TABLE process_metric_definitions ADD COLUMN unit_type_group TEXT',
    'ALTER TABLE task_process_metric_values ADD COLUMN cpk REAL',
    'ALTER TABLE task_process_metric_values ADD COLUMN exceed_duration_minutes REAL',
    'ALTER TABLE task_process_metric_values ADD COLUMN process_state TEXT',
    'ALTER TABLE task_stage_result_values ADD COLUMN sample_process_state TEXT',
    'ALTER TABLE task_stage_result_values ADD COLUMN sample_time_minutes REAL',
    // 软归档字段：is_archived=1 时从活跃列表隐藏，支持随时恢复
    'ALTER TABLE analysis_tasks ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE analysis_tasks ADD COLUMN archived_at TEXT',
    'ALTER TABLE analysis_tasks ADD COLUMN pre_archive_status TEXT',
    // 分析完成时间：模型调用完成进入 result_generated 状态时记录
    'ALTER TABLE analysis_tasks ADD COLUMN analysis_completed_at TEXT',
    // 回填：对 analysis_completed_at 为 NULL 但已处于分析完成后状态的历史任务，
    // 用 updated_at 作近似值（updated_at 与 analysis_completed_at 在同一事务内设置，误差极小）
    `UPDATE analysis_tasks SET analysis_completed_at = updated_at
     WHERE analysis_completed_at IS NULL
       AND task_status IN ('result_generated','awaiting_expert_decision','decision_finalized',
                           'awaiting_feedback','feedback_completed','reviewing',
                           'review_completed','archived')`,

    // ── 字段元数据扩展：支持多级脱敏匹配 ────────────────────────────────
    // process_metric_definitions（工序过程指标）
    'ALTER TABLE process_metric_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE process_metric_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE process_metric_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',
    // raw_material_metric_definitions（原料指标）
    'ALTER TABLE raw_material_metric_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE raw_material_metric_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE raw_material_metric_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',
    // stage_result_definitions（中间检测结果）
    'ALTER TABLE stage_result_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE stage_result_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE stage_result_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',
    // product_quality_metric_definitions（成品质量指标）
    'ALTER TABLE product_quality_metric_definitions ADD COLUMN standard_field_type TEXT',
    'ALTER TABLE product_quality_metric_definitions ADD COLUMN sensitivity_level TEXT DEFAULT \'medium\'',
    'ALTER TABLE product_quality_metric_definitions ADD COLUMN masking_required INTEGER DEFAULT 0',

    // F10②：raw_material_catalog_metrics 新增 enabled + description 字段
    'ALTER TABLE raw_material_catalog_metrics ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE raw_material_catalog_metrics ADD COLUMN description TEXT',

    // F6：策略模板按任务类型激活映射表
    `CREATE TABLE IF NOT EXISTS strategy_template_activations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      task_type    TEXT NOT NULL UNIQUE,
      template_id  INTEGER NOT NULL,
      activated_at TEXT NOT NULL DEFAULT (datetime('now')),
      activated_by TEXT,
      FOREIGN KEY (template_id) REFERENCES desensitization_strategy_templates(id) ON DELETE CASCADE
    )`,
    'CREATE INDEX IF NOT EXISTS idx_sta_task_type ON strategy_template_activations(task_type)',

    // ── desensitization_rules 扩展：支持多级匹配模式 ─────────────────────
    // match_mode: field_exact | standard_type | sensitivity | category_default | system_default
    // 现有规则默认 field_exact，行为与改动前完全一致
    'ALTER TABLE desensitization_rules ADD COLUMN match_mode TEXT DEFAULT \'field_exact\'',
    // 当 match_mode = standard_type 时，用此字段匹配（如 temperature/pressure/purity）
    'ALTER TABLE desensitization_rules ADD COLUMN match_standard_type TEXT',
    // 当 match_mode = sensitivity 时，用此字段匹配（如 low/medium/high/critical）
    'ALTER TABLE desensitization_rules ADD COLUMN match_sensitivity_level TEXT',

    // ── 标准字段模板库 ────────────────────────────────────────────
    `CREATE TABLE IF NOT EXISTS standard_field_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_name TEXT NOT NULL,
      standard_field_type TEXT NOT NULL,
      sensitivity_level TEXT NOT NULL DEFAULT 'medium',
      default_unit TEXT,
      description TEXT,
      typical_range_min REAL,
      typical_range_max REAL
    )`,

    // ── V2.0 P1-T7：字段分级矩阵 ────────────────────────────────────────
    // classification: A=必须可逆（restore 白名单） / B=仅标签（保留脱敏代号） / C=永不外发
    // restore_whitelist: 是否允许 pipelineRestore() 还原（1=允许，0=不允许）
    // external_send_allowed: 是否允许外发给大模型（C类强制0）
    `CREATE TABLE IF NOT EXISTS field_classification (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL UNIQUE,
      field_category TEXT NOT NULL DEFAULT 'process_metric',
      classification TEXT NOT NULL DEFAULT 'B',
      restore_whitelist INTEGER NOT NULL DEFAULT 0,
      external_send_allowed INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_field_classification_code ON field_classification(field_code)`,
    // T10 逐字段恢复审计表
    `CREATE TABLE IF NOT EXISTS restore_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      snapshot_id TEXT,
      field_code TEXT NOT NULL,
      restore_mode TEXT NOT NULL,
      operator_name TEXT NOT NULL DEFAULT '系统',
      restored_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_restore_audit_task ON restore_audit_logs(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_restore_audit_field ON restore_audit_logs(field_code)`,

    // ── V2.0 P2-T2：综合可信度评分 ─────────────────────────────────────────
    // confidence_score: 0-1 数值，综合 OOD 状态 + 预测区间宽度 + SHAP 集中度
    // 保留原有 confidence_level（high/medium/low）字段，两者并存
    'ALTER TABLE recommendations ADD COLUMN confidence_score REAL',

    // ── ADV-1：5 维 TrustScore 几何平均 ──────────────────────────────────────
    // trust_score: 5 维加权几何平均（OOD+区间+SHAP+物理+反馈），范围 [0,1]
    // trust_score_breakdown_json: 各维度明细 JSON（d1_ood/d2_interval/d3_shap/d4_physics/d5_feedback）
    'ALTER TABLE recommendations ADD COLUMN trust_score REAL',
    'ALTER TABLE recommendations ADD COLUMN trust_score_breakdown_json TEXT',

    // ── V2.0 P2-T7：结构化驳回原因 ─────────────────────────────────────────
    // rejection_tags_json: 多级驳回标签数组的 JSON 字符串（驳回时强制非空）
    'ALTER TABLE recommendations ADD COLUMN rejection_tags_json TEXT',

    // ── V2.0 P2-T9：反馈样本权重分层 ───────────────────────────────────────
    // sample_class: A（全采纳/正样本）/ B（混合/部分采纳）/ C（全驳回/负样本）
    // sample_weight: 训练权重（A=1.0, B=0.5, C=2.0），由 completeReview() 自动写入
    'ALTER TABLE execution_feedbacks ADD COLUMN sample_class TEXT',
    'ALTER TABLE execution_feedbacks ADD COLUMN sample_weight REAL',

    // ── V2.0 P2-T5：分析快照机制 ────────────────────────────────────────────
    // 每次 callExternalModel() 生成一条快照，用于追溯当时的版本状态
    `CREATE TABLE IF NOT EXISTS decision_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id TEXT NOT NULL UNIQUE,
      task_id INTEGER NOT NULL,
      desens_version TEXT,
      prompt_template_code TEXT,
      prompt_version_no INTEGER,
      rule_version TEXT,
      ml_model_version TEXT,
      ood_status TEXT,
      confidence_score REAL,
      raw_input_hash TEXT,
      physics_corrected_value REAL,
      triggered_rules TEXT,
      llm_explanation TEXT,
      diagnosis_json TEXT,
      tool_trace_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_decision_snapshots_task ON decision_snapshots(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_decision_snapshots_snapshot ON decision_snapshots(snapshot_id)`,

    // ── DR-8（Phase 4）：贝叶斯 BBN 因果边条件概率表 ───────────────────────
    // 规范来源：深度执行版 §四.2 + 架构书 §2.3.2 "贝叶斯 DAG 因果引擎"
    // 每次专家驳回后通过 Laplace 平滑增量更新，实现"越用越像老总工"的特征
    `CREATE TABLE IF NOT EXISTS causal_edges (
      parent       VARCHAR(64) NOT NULL,          -- 父节点（如 '设备限制'、'传感器漂移'）
      child        VARCHAR(64) NOT NULL,           -- 子节点（如 '物理损坏'、'温度异常'）
      p_value      REAL NOT NULL DEFAULT 0.5,     -- 条件概率权重 P(child|parent)
      sample_count INTEGER NOT NULL DEFAULT 0,    -- 累积观测次数
      edge_type    TEXT DEFAULT 'inferred',       -- 'initial'（P&ID 导入）/ 'inferred'（PC 算法）
      updated_at   DATETIME DEFAULT (datetime('now')),
      PRIMARY KEY (parent, child)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_causal_edges_parent ON causal_edges(parent)`,
    `CREATE INDEX IF NOT EXISTS idx_causal_edges_child ON causal_edges(child)`,

    // ── DR-7（Phase 4）：decision_snapshots 缺失字段补全 ────────────────────
    // 规范来源：深度执行版 §一.A.1 "决策链快照表" DDL
    // 补充 4 个规范书要求的字段，构建不可篡改的完整证据链
    `ALTER TABLE decision_snapshots ADD COLUMN raw_input_hash TEXT`,
    `ALTER TABLE decision_snapshots ADD COLUMN physics_corrected_value REAL`,
    `ALTER TABLE decision_snapshots ADD COLUMN triggered_rules TEXT`,
    `ALTER TABLE decision_snapshots ADD COLUMN llm_explanation TEXT`,

    // ── DR-1（Phase 4）：跨任务持久 FPE UUID 锚点映射表 ────────────────────
    // 规范来源：深度执行版 §二.A "FPE 格式保留加密映射表"
    // 与 task_field_mappings（按任务隔离）不同，此表全局共享，保证同一设备位号
    // 在不同任务中始终映射为同一 FPE 密文，支持跨任务归档溯源
    `CREATE TABLE IF NOT EXISTS desens_uuid_map (
      uuid_anchor VARCHAR(64) PRIMARY KEY,     -- FPE 输出密文，如 'X-AB-4819-Y'
      raw_value   VARCHAR(128) NOT NULL,       -- 真实原始值，如 'R-102A'
      fpe_cipher  VARCHAR(128) NOT NULL,       -- 与 uuid_anchor 一致（规范书冗余字段）
      created_at  DATETIME DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_desens_map_raw ON desens_uuid_map(raw_value)`,

    // ── DR-2（Phase 4）：绝对物理极值沙箱表（Double-Gatekeeper 强依赖）────
    // 规范来源：深度执行版 §一.B.2 DDL + §三.1 DimensionlessTransformer
    // 与 process_metric_definitions 中的设计值不同，此表存储设备/物质的绝对安全极限
    // Buckingham π 公式和 Double-Gatekeeper restore 拦截均从此表读取极值
    `CREATE TABLE IF NOT EXISTS industrial_limits (
      param_code  VARCHAR(32) PRIMARY KEY,     -- 与 field_code 对应，如 'TEMP_REACT_01'
      param_name  VARCHAR(64) NOT NULL,        -- 可读名称，如 '一号反应器温度'
      min_value   REAL NOT NULL,               -- 物理极限下界（绝对安全最低值）
      max_value   REAL NOT NULL,               -- 物理极限上界（绝对安全最高值）
      unit        VARCHAR(16),                 -- 物理单位，如 '℃'、'MPa'、'kg/h'
      enabled     INTEGER NOT NULL DEFAULT 1,  -- 问题#9：启用/禁用（禁用=对脱敏网关视同未配置，回退历史统计）
      updated_at  DATETIME DEFAULT (datetime('now')),
      pack_id     TEXT                          -- G0：行业包来源标记
    )`,

    // ── Phase 5.1（CogniGraph）：工艺拓扑图谱节点表 ─────────────────────────
    // 与现有六层 JSON 数据表双轨并行，旧表不删除，渐进迁移
    // node_type: reactor/tank/heat-exchanger/pump/valve/sensor/unit
    // z 坐标用于液压头单调性验证（Phase 5.4 物理验证器）
    // linked_field_code: 可选关联到 field_classification.field_code（同一物理位置的工艺指标）
    `CREATE TABLE IF NOT EXISTS cp_graph_nodes (
      node_id      TEXT PRIMARY KEY,                           -- UUID
      node_type    TEXT NOT NULL DEFAULT 'unit',              -- 节点类型
      display_name TEXT NOT NULL,                              -- 可读名称，如 '一号反应器'
      x            REAL NOT NULL DEFAULT 0,                   -- 画布 X 坐标（像素）
      y            REAL NOT NULL DEFAULT 0,                   -- 画布 Y 坐标（像素）
      z            REAL NOT NULL DEFAULT 0,                   -- 高程（米），用于液压头验证
      physical_constraints_json TEXT,                         -- 物理约束 JSON，如 {"max_temp":250}
      unit         VARCHAR(16),                               -- 主要工程单位（辅助标注）
      linked_field_code TEXT,                                 -- 关联 field_code（可选）
      node_code    TEXT,                                       -- 物理位号，如 R-101、T-201
      parent_area_code TEXT,                                   -- 区域归属（软属性，UI 过滤分组用）
      health_baseline_at TEXT,                                 -- P0-A3：上次烧焦/检修完成时刻（运行时长=now-此值）
      cumulative_throughput REAL,                              -- P0-A3：累计处理量（吨，可选人工维护）
      equipment_class TEXT,                                    -- P0-A1：设备类目（→ equipment_class_defs.class_code，NULL=未分类）
      class_attrs_json TEXT,                                   -- P0-A1：设备类属性实例值 JSON {key: value}
      is_active    INTEGER NOT NULL DEFAULT 1,               -- 软删除标记（0=已删除）
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_type ON cp_graph_nodes(node_type)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_active ON cp_graph_nodes(is_active)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_field ON cp_graph_nodes(linked_field_code)`,

    // ── Phase 5.1（CogniGraph）：工艺拓扑图谱边表 ────────────────────────────
    // edge_type: material（物料流）/ energy（能量流）/ signal（信号流）
    // is_feedback_loop: 标记反馈回路（Phase 5.4 液压头验证器特殊处理）
    `CREATE TABLE IF NOT EXISTS cp_graph_edges (
      edge_id      TEXT PRIMARY KEY,                           -- UUID
      from_node    TEXT NOT NULL,                              -- 源节点 node_id
      to_node      TEXT NOT NULL,                              -- 目标节点 node_id
      edge_type    TEXT NOT NULL DEFAULT 'material',          -- 边类型
      flow_quantity REAL,                                     -- 设计流量值（数值）
      flow_unit    TEXT,                                       -- 流量单位，如 'kg/h'
      design_params_json TEXT,                                -- 其他设计参数 JSON
      medium       TEXT,                                       -- 介质名称，如 高压氢气、循环水
      design_pressure REAL,                                   -- 额定操作压力（MPa）
      design_temperature REAL,                                -- 额定操作温度（°C）
      is_feedback_loop INTEGER NOT NULL DEFAULT 0,           -- 是否为反馈回路（1=是）
      from_port    TEXT,                                     -- P0-A2：源节点端口（枚举来自 equipment_class_defs.ports_json）
      to_port      TEXT,                                     -- P0-A2：目标节点端口
      linked_flow_field_code TEXT,                           -- P0-D4：边绑定的流量字段（任务中该字段 actual_value=本边实际流量，DVR 衡算校正用）
      is_active    INTEGER NOT NULL DEFAULT 1,               -- 软删除标记
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (from_node) REFERENCES cp_graph_nodes(node_id),
      FOREIGN KEY (to_node) REFERENCES cp_graph_nodes(node_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_edges_from ON cp_graph_edges(from_node)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_edges_to ON cp_graph_edges(to_node)`,
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_edges_active ON cp_graph_edges(is_active)`,

    // ── Phase 8-T1（V3.0）：图谱 Schema 精化 ────────────────────────────────
    // cp_graph_nodes 补全：物理位号 + 区域归属软属性
    `ALTER TABLE cp_graph_nodes ADD COLUMN node_code TEXT`,           // 物理位号，如 R-101、T-201
    `ALTER TABLE cp_graph_nodes ADD COLUMN parent_area_code TEXT`,    // 区域归属（软属性，UI 过滤分组用）
    `CREATE INDEX IF NOT EXISTS idx_cp_graph_nodes_code ON cp_graph_nodes(node_code)`,
    // cp_graph_edges 补全：介质 + 设计压力 + 设计温度（从 design_params_json 提升为独立列）
    `ALTER TABLE cp_graph_edges ADD COLUMN medium TEXT`,              // 介质名称，如 高压氢气、循环水
    `ALTER TABLE cp_graph_edges ADD COLUMN design_pressure REAL`,     // 额定操作压力（MPa）
    `ALTER TABLE cp_graph_edges ADD COLUMN design_temperature REAL`,  // 额定操作温度（°C）

    // ── Phase 8-T2（V3.0）：四维时空时序切片 ───────────────────────────────────
    // 在工艺参数值表追加 T-2/T-1/T₀ 历史切片 + 采样间隔 + 操作员趋势判断标签
    // current_value: T₀ 当前值（等同于旧 value_number，提供命名别名语义）
    // value_t_minus_1: T-1 时刻值（默认 2 小时前，由 sample_interval_mins 定义）
    // value_t_minus_2: T-2 时刻值（默认 4 小时前）
    // operator_trend_tag: 操作员判断趋势（RAPID_UP/SLOW_UP/STABLE/SLOW_DOWN/RAPID_DOWN）
    `ALTER TABLE task_process_metric_values ADD COLUMN current_value REAL`,
    `ALTER TABLE task_process_metric_values ADD COLUMN value_t_minus_1 REAL`,
    `ALTER TABLE task_process_metric_values ADD COLUMN value_t_minus_2 REAL`,
    `ALTER TABLE task_process_metric_values ADD COLUMN sample_interval_mins INTEGER DEFAULT 120`,
    `ALTER TABLE task_process_metric_values ADD COLUMN operator_trend_tag TEXT`,

    // ── ADV-4：K-Means 工况分群标签缓存表 ──────────────────────────────────
    // 记录每次预测时路由到的工况簇，用于离线回溯和分布分析
    // feature_hash: 输入特征向量的 MD5 指纹（区分不同工况组合）
    // cluster_id: 归属簇编号（0-based）
    // distance_to_center: 特征点到簇中心的欧氏距离（标准化空间）
    `CREATE TABLE IF NOT EXISTS cp_cluster_labels (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      feature_hash       TEXT NOT NULL,
      cluster_id         INTEGER NOT NULL,
      distance_to_center REAL,
      n_clusters_total   INTEGER NOT NULL,
      assigned_at        TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cplabel_hash ON cp_cluster_labels(feature_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_cplabel_cluster ON cp_cluster_labels(cluster_id)`,

    // ── ADV-5：特征谱系表 ────────────────────────────────────────────────────
    // 记录每个特征字段的来源、变换方式和适用版本，供模型解释性分析
    // source_table: 原始来源表名（如 task_process_metric_values）
    // transformation: 特征工程变换描述（如 'lag_1'、'rolling_mean_3'、'raw'）
    // model_version_range: 该特征生效的 ML 模型版本区间，JSON {from, to}
    // deprecated_at: 若非空表示该特征已废弃（不影响旧模型历史）
    `CREATE TABLE IF NOT EXISTS feature_lineage (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      feature_code        TEXT NOT NULL UNIQUE,
      feature_name        TEXT NOT NULL,
      source_table        TEXT NOT NULL,
      transformation      TEXT NOT NULL DEFAULT 'raw',
      added_at            TEXT NOT NULL DEFAULT (datetime('now')),
      deprecated_at       TEXT,
      model_version_range TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_feature_lineage_code ON feature_lineage(feature_code)`,

    // ── Phase 11-T3（V3.0）：ISA-101 物理拦截字段落库 ───────────────────────
    // block_reason: 物理验证拦截原因（如 HYDRAULIC_HEAD_VIOLATION / MASS_BALANCE_VIOLATION）
    //   为空表示已通过校验（P4 状态），非空表示被拦截（P1 状态）
    // physics_check_passed: NULL=无图谱模式不展示卡，1=通过（P4 蓝边灰卡），0=被拦截（P1 红光卡）
    // 注意：原迁移用 DEFAULT 1，导致历史记录误触 P4；下方 fixup 更正旧数据
    `ALTER TABLE recommendations ADD COLUMN block_reason TEXT`,
    `ALTER TABLE recommendations ADD COLUMN physics_check_passed INTEGER`,
    // Fixup：将因旧 DEFAULT 1 被误设为 1 的非图谱建议（无 GR- 前缀、无 block_reason）清零为 NULL
    `UPDATE recommendations SET physics_check_passed = NULL WHERE physics_check_passed = 1 AND block_reason IS NULL AND recommendation_code NOT LIKE 'GR-%'`,

    // ══════════════════════════════════════════════════════════════════════
    // Phase 8 Stage 0 — 全局契约层（GD-1~7）五张新表
    // 设计文档：PHASE8_DESIGN.md（冻结版）
    // 非破坏：全部 CREATE TABLE IF NOT EXISTS；不 ALTER 任何现有表
    // ══════════════════════════════════════════════════════════════════════

    // ── T1：ai_routing_config（GD-3 路由策略=数据）──────────────────────────
    // 单活动行（config_key='active'），所有路由决策在代码外可配。
    // policy: cloud_only（现状默认） | local_only | hybrid
    // 无 local provider 注册时 effectivePolicy() 强制返回 cloud_only（代码层守卫）。
    `CREATE TABLE IF NOT EXISTS ai_routing_config (
      id                              INTEGER PRIMARY KEY AUTOINCREMENT,
      config_key                      TEXT NOT NULL UNIQUE DEFAULT 'active',
      policy                          TEXT NOT NULL DEFAULT 'cloud_only',
      trust_escalation_threshold      REAL NOT NULL DEFAULT 0.60,
      confidence_escalation_threshold REAL NOT NULL DEFAULT 0.50,
      ood_escalation_states           TEXT NOT NULL DEFAULT 'out_of_dist',
      escalate_on_rule_violation      INTEGER NOT NULL DEFAULT 1,
      interactive_provider_id         TEXT,
      deep_provider_id                TEXT,
      cloud_provider_id               TEXT,
      require_outbound_approval       INTEGER NOT NULL DEFAULT 1,
      local_timeout_ms                INTEGER NOT NULL DEFAULT 120000,
      call_mode                       TEXT NOT NULL DEFAULT 'single',
      tool_loop_enabled               INTEGER NOT NULL DEFAULT 0,
      updated_at                      DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_by                      TEXT
    )`,

    // ── T2：local_knowledge_docs（本地上下文层：SOP/HAZOP 全文等）────────────
    // is_local_only 恒为 1：绝不外发、永不进脱敏管道。
    // vector_id 为 Python RAG 向量库的引用（corpus_uuid 或自定义 ID）。
    `CREATE TABLE IF NOT EXISTS local_knowledge_docs (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_uuid            TEXT NOT NULL UNIQUE,
      doc_type            TEXT NOT NULL,
      title               TEXT NOT NULL,
      content_full        TEXT NOT NULL,
      related_device_codes TEXT,
      related_field_codes TEXT,
      vector_id           TEXT,
      is_local_only       INTEGER NOT NULL DEFAULT 1,
      doc_class           TEXT NOT NULL DEFAULT 'plant_doc', -- G9: plant_doc=本厂资料(SOP/HAZOP/事故复盘) | industry_ref=行业参考(手册/设计规范/标准)
      citation_label      TEXT,                              -- G9: 引用标注文字（"[1] GB/T 1234"），供建议卡脚注
      created_at          DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at          DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_uuid   ON local_knowledge_docs(doc_uuid)`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_type   ON local_knowledge_docs(doc_type)`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_vector ON local_knowledge_docs(vector_id)`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_class  ON local_knowledge_docs(doc_class)`,

    // ── T3：outbound_security_audits（GD-2 脱敏安全闸 + 独立出站审批）────────
    // 独立出站审批机制（非 Capability Token）：pending→approved→sent→completed。
    // 状态机守卫：cloud 发送前必须 consume(approval_uuid).allowed===true；
    //   超过 expires_at 的 approved 单视为 expired，需重新 prepare。
    // system_sign = sha256(决策内容)，实现系统侧双签；operator_approved 是人工侧签。
    // desens_field_map_json = [{real_label,alias,class}] 快照，供审批弹窗展示。
    `CREATE TABLE IF NOT EXISTS outbound_security_audits (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      approval_uuid           TEXT NOT NULL UNIQUE,
      task_id                 INTEGER NOT NULL,
      snapshot_id             TEXT,
      target_provider_id      TEXT NOT NULL,
      target_provider_type    TEXT NOT NULL DEFAULT 'cloud',
      target_endpoint         TEXT,
      desensitization_required INTEGER NOT NULL DEFAULT 1,
      desensitization_applied  INTEGER NOT NULL DEFAULT 0,
      field_total_count        INTEGER,
      field_a_count            INTEGER,
      field_b_count            INTEGER,
      field_c_blocked_count    INTEGER,
      desens_field_map_json    TEXT,
      payload_hash             TEXT NOT NULL,
      payload_token_estimate   INTEGER,
      payload_cost_estimate    REAL,
      skeleton_included        INTEGER NOT NULL DEFAULT 0,
      skeleton_text            TEXT,
      escalation_reason        TEXT,
      escalation_detail_json   TEXT,
      system_sign              TEXT NOT NULL,
      status                   TEXT NOT NULL DEFAULT 'pending',
      operator_name            TEXT,
      operator_approved        INTEGER,
      approval_at              DATETIME,
      approval_note            TEXT,
      sent_at                  DATETIME,
      send_result              TEXT,
      expires_at               DATETIME,
      created_at               DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_outbound_audit_task   ON outbound_security_audits(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_outbound_audit_status ON outbound_security_audits(status)`,
    `CREATE INDEX IF NOT EXISTS idx_outbound_audit_uuid   ON outbound_security_audits(approval_uuid)`,

    // ── T4：distillation_corpus（GD-4 反哺语料超集）────────────────────────────
    // 一张表同时服务 RAG / Few-Shot / SFT / DPO 四种下游，用途位图标记。
    // 从第一天全保真采集（CoT / 偏好对 / 脱敏态 / 血缘），将来微调零字段缺失。
    // contains_raw_check：系统自动扫描疑似原始敏感词（应为0；>0 需人工复核后才可训练）。
    // validated：经人工审核，可进入训练集。
    // rule_vector_id = corpus_uuid，指向 Python 向量库（向量与明文分离）。
    `CREATE TABLE IF NOT EXISTS distillation_corpus (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      corpus_uuid             TEXT NOT NULL UNIQUE,
      task_id                 INTEGER,
      snapshot_id             TEXT,
      outbound_approval_uuid  TEXT,
      usable_for_rag          INTEGER NOT NULL DEFAULT 0,
      usable_for_fewshot      INTEGER NOT NULL DEFAULT 0,
      usable_for_sft          INTEGER NOT NULL DEFAULT 0,
      usable_for_dpo          INTEGER NOT NULL DEFAULT 0,
      system_prompt           TEXT,
      desensitized_prompt     TEXT,
      logic_skeleton          TEXT,
      cloud_response_full     TEXT,
      cloud_cot               TEXT,
      candidate_a             TEXT,
      candidate_b             TEXT,
      preferred_label         TEXT,
      preference_reason       TEXT,
      preference_judge        TEXT,
      distilled_rule          TEXT,
      rule_vector_id          TEXT,
      rule_category           TEXT,
      fewshot_question        TEXT,
      fewshot_answer          TEXT,
      fewshot_task_type       TEXT,
      cloud_model_id          TEXT,
      cloud_model_version     TEXT,
      local_model_id          TEXT,
      local_model_version     TEXT,
      prompt_template_code    TEXT,
      prompt_version_no       INTEGER,
      desens_state            TEXT NOT NULL DEFAULT 'desensitized',
      contains_raw_check      INTEGER NOT NULL DEFAULT 0,
      quality_score           REAL,
      validated               INTEGER NOT NULL DEFAULT 0,
      validated_by            TEXT,
      validated_at            DATETIME,
      task_type               TEXT,
      call_stage              TEXT DEFAULT 'single',
      feature_vector_json     TEXT,                -- P5-2：源任务过程参数归一化余弦向量 {field_code: normalized_value}
      created_at              DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_uuid    ON distillation_corpus(corpus_uuid)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_task    ON distillation_corpus(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_sft     ON distillation_corpus(usable_for_sft, validated)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_dpo     ON distillation_corpus(usable_for_dpo, validated)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_rag     ON distillation_corpus(usable_for_rag)`,
    `CREATE INDEX IF NOT EXISTS idx_corpus_vector  ON distillation_corpus(rule_vector_id)`,

    // ── T5：ai_inference_lineage（GD-5 模型血缘）─────────────────────────────
    // 与 decision_snapshots 互补不重复：
    //   snapshots  记"用了哪个模板/规则/ML 版本"
    //   lineage    记"走了哪条路由、哪些大脑、是否升级、谁产出最终结果"
    // 两者经 snapshot_id 关联。
    // route_path_json = ["xgboost","local_llm","cloud_llm"]（执行顺序）
    // brains_used_json = [{model_id, version, kind, trust_score}]（所有参与大脑）
    `CREATE TABLE IF NOT EXISTS ai_inference_lineage (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id                 INTEGER NOT NULL,
      snapshot_id             TEXT,
      recommendation_id       INTEGER,
      routing_mode            TEXT NOT NULL,
      route_path_json         TEXT,
      brains_used_json        TEXT,
      final_brain             TEXT,
      escalated               INTEGER NOT NULL DEFAULT 0,
      escalation_reason       TEXT,
      outbound_approval_uuid  TEXT,
      desens_state            TEXT,
      total_latency_ms        INTEGER,
      created_at              DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_lineage_task ON ai_inference_lineage(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_lineage_snap ON ai_inference_lineage(snapshot_id)`,
    `CREATE INDEX IF NOT EXISTS idx_lineage_rec  ON ai_inference_lineage(recommendation_id)`,

    // ══════════════════════════════════════════════════════════════════════
    // CogniGraph Builder Phase 0 — 数据地基
    // 目标：把"字段元数据"从四层定义表解耦、支持节点挂多测点、补全节点软属性
    // ══════════════════════════════════════════════════════════════════════

    // ── P0-1：字段字典表（field_dictionary）─────────────────────────────────
    // 唯一真相源：以 field_code 为全局主键存储字段元数据。
    // 解耦前：rule-engine/脱敏/layer6 从四层定义表读 safe_range/sensitivity 等。
    // 解耦后：全部改查此表，四层结构表才能安全删除（Phase 5）。
    `CREATE TABLE IF NOT EXISTS field_dictionary (
      field_code          TEXT PRIMARY KEY,        -- 全局唯一（校验在 IPC 层）
      field_name          TEXT NOT NULL,
      unit                TEXT,
      data_type           TEXT NOT NULL DEFAULT 'number',
      field_category      TEXT,                    -- raw_material/process/intermediate/product
      standard_field_type TEXT,                    -- 与脱敏规则 match_standard_type 对齐
      sensitivity_level   TEXT NOT NULL DEFAULT 'medium', -- low/medium/high/critical
      masking_required    INTEGER NOT NULL DEFAULT 0,     -- 1=强制脱敏，0=按规则
      safe_range_min      REAL,                    -- 规则引擎软/硬约束下界
      safe_range_max      REAL,                    -- 规则引擎软/硬约束上界
      constraint_type     TEXT NOT NULL DEFAULT 'soft',  -- soft/hard
      description         TEXT,                   -- 字段说明（可选）
      is_steady_key       INTEGER NOT NULL DEFAULT 0,    -- P0-B1：1=参与稳态窗判定的关键字段
      precision_abs       REAL,                    -- P0-C：绝对精度（仪表精度/化验方法再现性），如 0.5(°C)
      test_method         TEXT,                    -- P0-C：检测标准号，如 GB/T 8929
      aliases_json        TEXT,                    -- P0-C：别名 JSON 数组，如 ["TIC-1101","顶温"]
      monotonic_json      TEXT,                    -- P6-2：单调约束 JSON {target_field_code: 1|-1}（该特征对各目标的单调方向，0/缺失=不约束）
      lag_minutes         INTEGER NOT NULL DEFAULT 0, -- P0-D3：标签字段相对工艺数据的时滞（分钟，产品/中间产物配置；工艺/原料恒 0）
      fluid               TEXT,                    -- G6：关联流体名（CoolProp/关联式通用，如 'Water'/'Propane'/'CO2'）
      phase_hint          TEXT,                    -- G6：已知相态（'liquid'|'vapor'|null），录入时校验相合理性
      is_computed         INTEGER NOT NULL DEFAULT 0, -- G6：1=派生字段（由 compute_expr 计算，不直接录入）
      compute_expr        TEXT,                    -- G6：派生表达式，如 'Tsat(Water,{P_field_code})-{T_field_code}'
      pack_id             TEXT,                    -- G0：行业包来源标记（NULL=本厂自建）
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_field_dict_category ON field_dictionary(field_category)`,
    `CREATE INDEX IF NOT EXISTS idx_field_dict_std_type ON field_dictionary(standard_field_type)`,

    // ── P0-2：节点-测点绑定表（cp_graph_node_metrics）─────────────────────
    // 一个图谱节点可挂多个测点（原 linked_field_code 单字段语义不够用）。
    // 只引用 field_code，元数据全查 field_dictionary（JOIN），不冗余存。
    `CREATE TABLE IF NOT EXISTS cp_graph_node_metrics (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id          TEXT NOT NULL,              -- → cp_graph_nodes.node_id
      field_code       TEXT NOT NULL,              -- → field_dictionary.field_code
      sort_order       INTEGER NOT NULL DEFAULT 0,
      is_external_send INTEGER NOT NULL DEFAULT 1, -- 1=允许外发（脱敏后），0=屏蔽
      calibration_date TEXT,                       -- P0-C：上次标定/校验日期（ISO，可空）
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id),
      UNIQUE(node_id, field_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_node_metrics_node  ON cp_graph_node_metrics(node_id)`,
    `CREATE INDEX IF NOT EXISTS idx_node_metrics_field ON cp_graph_node_metrics(field_code)`,

    // ── P0-3：cp_graph_nodes 补列（工段软属性 + 新节点类型支持）────────────
    // parent_stage_code：工段归属（与 parent_area_code 并列），保留工艺相态层级，
    //   Phase 3 构建器按 parent_stage_code 分组渲染 layer3 拓扑，LLM 感知工艺相态。
    `ALTER TABLE cp_graph_nodes ADD COLUMN parent_stage_code TEXT`,

    // ── Phase 5 clean-cut：DROP 四层模板表 ─────────────────────────────────
    // 前置条件（全部在 Phase 3 完成）：
    //   - field_dictionary 已由迁移脚本从四层表灌入字段元数据
    //   - rule-engine / 脱敏管道 / layer6 的查询已全部换源到 field_dictionary
    //   - 任务实例表（task_device_areas / task_process_* / task_raw_materials 等）永久保留
    // DROP 顺序：先删有外键依赖的子表，再删父表。
    `DROP TABLE IF EXISTS process_metric_definitions`,
    `DROP TABLE IF EXISTS stage_result_definitions`,
    `DROP TABLE IF EXISTS process_unit_templates`,
    `DROP TABLE IF EXISTS process_stage_templates`,
    `DROP TABLE IF EXISTS device_area_templates`,
    `DROP TABLE IF EXISTS product_quality_metric_definitions`,

    // audit_logs 新增 action_target_uuid 列（存量数据库迁移）
    `ALTER TABLE audit_logs ADD COLUMN action_target_uuid TEXT`,

    // W-33 多用户体系：users 表
    `CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL UNIQUE,
      display_name  TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'operator',
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`,
    `CREATE INDEX IF NOT EXISTS idx_users_role     ON users(role)`,

    // Q1b：区域/工段结构化管理表
    `CREATE TABLE IF NOT EXISTS cp_graph_area_defs (
      area_code    TEXT PRIMARY KEY,
      area_name    TEXT NOT NULL,
      area_segment INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id      TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS cp_graph_stage_defs (
      stage_code TEXT PRIMARY KEY,
      stage_name TEXT NOT NULL,
      area_code  TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id    TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_stage_defs_area ON cp_graph_stage_defs(area_code)`,

    // 字典管理：产品/中间产物定义表
    `CREATE TABLE IF NOT EXISTS cp_graph_product_defs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      product_code TEXT NOT NULL UNIQUE,
      product_name TEXT NOT NULL,
      product_type TEXT NOT NULL DEFAULT 'product',
      default_unit TEXT,
      description  TEXT,
      is_active    INTEGER NOT NULL DEFAULT 1,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      pack_id      TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS cp_graph_product_metrics (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      field_name TEXT NOT NULL,
      unit       TEXT,
      data_type  TEXT NOT NULL DEFAULT 'number',
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (product_id) REFERENCES cp_graph_product_defs(id),
      UNIQUE(product_id, field_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_product_metrics_pid ON cp_graph_product_metrics(product_id)`,

    // 三种运行模式追踪：为 analysis_tasks 添加 routing_mode 列记录任务使用的模式
    `ALTER TABLE analysis_tasks ADD COLUMN routing_mode TEXT DEFAULT 'cloud_only'`,

    // 2026-06-09：运行模式收紧到任务级——创建任务时可"锁定"专属路由策略
    // （cloud_only/local_only/hybrid），锁定后编排器优先采用本字段而非全局
    // ai_routing_config.policy，杜绝他人事后切换全局开关而意外改变敏感任务的
    // 数据外发路径；NULL = 不锁定，沿用全局策略（向下兼容现状默认行为）。
    `ALTER TABLE analysis_tasks ADD COLUMN forced_routing_policy TEXT DEFAULT NULL`,

    // 2026-06-09 问题#9：物理极值启用/禁用列（存量库迁移；新库由 CREATE TABLE 定义）。
    // 禁用 = 对脱敏网关（getLimit）视同未配置，自动回退历史统计模式，等价于软删除。
    `ALTER TABLE industrial_limits ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,

    // ══════════════════════════════════════════════════════════════════════
    // P0-B1：历史数据离线文件导入网关（核心能力提升总体开发方案）
    // DCS 历史站人工导出 CSV/Excel → 位号映射 → 批量入库 → 稳态窗识别 → 候选样本
    // ══════════════════════════════════════════════════════════════════════

    // 位号映射表：DCS 位号（TIC-1101.PV）→ field_dictionary.field_code，
    // 含线性单位换算 y = x*scale + offset。
    `CREATE TABLE IF NOT EXISTS historian_tag_mappings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      tag_name     TEXT NOT NULL UNIQUE,
      field_code   TEXT NOT NULL,
      scale_factor REAL NOT NULL DEFAULT 1,
      offset_value REAL NOT NULL DEFAULT 0,
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // 导入批次表：file_sha256 UNIQUE 防同文件重复导入（冲突→阻断报错并提示已导入时间）
    `CREATE TABLE IF NOT EXISTS historian_import_batches (
      batch_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name   TEXT NOT NULL,
      file_sha256 TEXT NOT NULL UNIQUE,
      row_count   INTEGER NOT NULL DEFAULT 0,
      time_from   TEXT,
      time_to     TEXT,
      status      TEXT NOT NULL DEFAULT 'imported',
      imported_by TEXT,
      imported_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // 时序样本表：UNIQUE(field_code, sampled_at) 使重叠时间段导入自动幂等去重
    `CREATE TABLE IF NOT EXISTS historian_samples (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id   INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      sampled_at TEXT NOT NULL,
      value      REAL NOT NULL,
      UNIQUE(field_code, sampled_at),
      FOREIGN KEY (batch_id) REFERENCES historian_import_batches(batch_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hist_field_time ON historian_samples(field_code, sampled_at)`,
    // V6.1 B5：不带字段 JOIN 的纯时间窗探测与全部按回执的查询在此前没有任何可用索引，
    // 百万测点下实测为全表扫描。存量库由 v65 补，新库/夹具由本基线直接带上。
    `CREATE INDEX IF NOT EXISTS idx_hist_time ON historian_samples(sampled_at)`,
    `CREATE INDEX IF NOT EXISTS idx_hist_batch_time ON historian_samples(batch_id, sampled_at)`,

    // 未映射行暂存表：位号无映射的行先存这里（不静默丢弃），
    // 补录映射后可"仅重跑映射"二次入库（同文件 SHA 重导被阻断的替代通道）。
    `CREATE TABLE IF NOT EXISTS historian_unmapped_rows (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id   INTEGER NOT NULL,
      tag_name   TEXT NOT NULL,
      sampled_at TEXT NOT NULL,
      value      REAL NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES historian_import_batches(batch_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hist_unmapped_batch ON historian_unmapped_rows(batch_id)`,

    // 稳态窗候选表：detectSteadyWindows 输出，candidate → confirmed/rejected；
    // 确认后回链生成的任务（task_id）或 ML 样本批次。
    `CREATE TABLE IF NOT EXISTS steady_state_windows (
      window_id  INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id   INTEGER,
      win_start  TEXT NOT NULL,
      win_end    TEXT NOT NULL,
      stats_json TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'candidate',
      task_id    INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_steady_batch ON steady_state_windows(batch_id)`,

    // 存量库迁移：field_dictionary 增加稳态判据参与标记（新库由上方 CREATE TABLE 定义）
    `ALTER TABLE field_dictionary ADD COLUMN is_steady_key INTEGER NOT NULL DEFAULT 0`,

    // ── P0-A3：操作周期维度（半连续过程时间维）──────────────────────────────
    // operation_cycles：周期实体（生焦/烧焦/检修…），关联周期设备节点。
    // 新表用 CREATE TABLE IF NOT EXISTS（cp_graph 先例，新库/存量库均经此建表）。
    `CREATE TABLE IF NOT EXISTS operation_cycles (
      cycle_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id     TEXT NOT NULL,                 -- → cp_graph_nodes（焦炭塔/加热炉等周期设备）
      cycle_type  TEXT NOT NULL,                 -- coking|decoking|steam_strip|cooldown|maintenance|campaign
      cycle_no    INTEGER,                       -- 周期序号（同节点内递增，Repository 取 MAX+1）
      started_at  TEXT NOT NULL,                 -- ISO 时间
      ended_at    TEXT,                          -- NULL=进行中
      notes       TEXT,
      created_by  TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_op_cycles_node ON operation_cycles(node_id, started_at)`,
    // 设备健康慢变量锚点（cp_graph_nodes）+ 任务关联周期（analysis_tasks）。
    // 两表的新库定义已分别写入各自 CREATE TABLE（cp_graph_nodes 在迁移数组建表 / analysis_tasks 在 createAllTables）；
    // 此处 ALTER 为存量库迁移，新库上幂等静默跳过（duplicate column）。
    `ALTER TABLE cp_graph_nodes ADD COLUMN health_baseline_at TEXT`,
    `ALTER TABLE cp_graph_nodes ADD COLUMN cumulative_throughput REAL`,
    `ALTER TABLE analysis_tasks ADD COLUMN cycle_id INTEGER`,
    `ALTER TABLE analysis_tasks ADD COLUMN cycle_phase_hours REAL`,

    // ── H2 审计哈希链（存量库迁移；新库由 CREATE TABLE 定义含这两列）──────────
    `ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT`,
    `ALTER TABLE audit_logs ADD COLUMN entry_hash TEXT`,

    // ── P0-C 计量元数据层（存量库迁移；新库由 CREATE TABLE 定义含这些列）───────
    `ALTER TABLE field_dictionary ADD COLUMN precision_abs REAL`,
    `ALTER TABLE field_dictionary ADD COLUMN test_method TEXT`,
    `ALTER TABLE field_dictionary ADD COLUMN aliases_json TEXT`,
    `ALTER TABLE cp_graph_node_metrics ADD COLUMN calibration_date TEXT`,
    `ALTER TABLE task_process_metric_values ADD COLUMN sampled_at TEXT`,
    `ALTER TABLE task_process_metric_values ADD COLUMN data_source TEXT DEFAULT 'manual'`,
    `ALTER TABLE task_raw_material_metric_values ADD COLUMN sampled_at TEXT`,
    `ALTER TABLE task_raw_material_metric_values ADD COLUMN data_source TEXT DEFAULT 'manual'`,
    `ALTER TABLE task_product_result_values ADD COLUMN sampled_at TEXT`,
    `ALTER TABLE task_product_result_values ADD COLUMN data_source TEXT DEFAULT 'manual'`,
    // ── P6-2 单调性约束（存量库迁移；新库由 CREATE TABLE 定义含此列）─────────────
    `ALTER TABLE field_dictionary ADD COLUMN monotonic_json TEXT`,

    // ── H4 经济性标注：字段级经济系数（C 级商业机密，永不出境，仅本地展示层计算）──
    `CREATE TABLE IF NOT EXISTS field_economics (
      field_code   TEXT PRIMARY KEY,          -- → field_dictionary.field_code
      coeff_type   TEXT NOT NULL DEFAULT 'per_unit_change',
                                              -- per_unit_change: 每单位变化量对应的经济收益/成本
      value        REAL NOT NULL,             -- 系数值（正=收益，负=成本，CNY/unit）
      currency     TEXT NOT NULL DEFAULT 'CNY',
      note         TEXT,                      -- 备注（仅内部可见）
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── P1-3 黄金批次对照：人工钦定的最优历史任务，用于当前任务的参照对比 ─────
    // task_id 唯一（一个任务只能作一次黄金批次），is_active=0 表示停用（保留记录）
    `CREATE TABLE IF NOT EXISTS golden_batches (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id    INTEGER NOT NULL UNIQUE,   -- → analysis_tasks.id
      label      TEXT,                      -- 批次自定义标注，如"2026Q2最优"
      pinned_at  TEXT NOT NULL DEFAULT (datetime('now')),
      is_active  INTEGER NOT NULL DEFAULT 1 -- 1=启用，0=停用
    )`,
    `CREATE INDEX IF NOT EXISTS idx_golden_batches_active ON golden_batches(is_active, pinned_at)`,

    // ── P2-3/P2-4：可信度增强列（recommendations 表）──────────────────────────
    // evidence_fields_json：AI 实际引用字段编码集合，P2-1 实现后由 parseRecommendations() 填充
    `ALTER TABLE recommendations ADD COLUMN evidence_fields_json TEXT`,
    // local_verification_json：SHAP 一致性 + P2-2 本地裁判明细（JSON 对象，per-task 级）
    `ALTER TABLE recommendations ADD COLUMN local_verification_json TEXT`,
    // P2-2：ML 交叉验证裁判结论
    `ALTER TABLE recommendations ADD COLUMN verification_verdict TEXT`,
    // shap_consistency：SHAP 归因一致性得分 0-1（E 集合为空时 NULL）
    `ALTER TABLE recommendations ADD COLUMN shap_consistency REAL`,
    // aggregated_confidence：四分量加权聚合最终置信度 0-1
    `ALTER TABLE recommendations ADD COLUMN aggregated_confidence REAL`,
    // P3-2：模型自检标记 + 违规描述
    `ALTER TABLE recommendations ADD COLUMN self_check_flag INTEGER DEFAULT 0`,
    `ALTER TABLE recommendations ADD COLUMN self_check_violation TEXT`,

    // ── P0-D2 周期轨迹特征：缓存每个(周期,字段)的 max/min/mean/rise_rate/integral ──
    `CREATE TABLE IF NOT EXISTS cycle_features (
      cycle_id     INTEGER NOT NULL,
      field_code   TEXT NOT NULL,
      features_json TEXT NOT NULL,
      computed_at  TEXT NOT NULL,
      PRIMARY KEY (cycle_id, field_code)
    )`,

    // ── P0-A1 设备类目体系：定义表 + cp_graph_nodes 新列 ────────────────────────
    // class_code 全小写下划线；attr_template_json 为属性模板 JSON 数组，每项含
    // {key, label, unit?, type:'number'|'text'|'enum', options?:[string], required:bool}
    // is_builtin=1 的内置种子禁止删除，仅允许停用（通过 upsert 修改 icon/sort_order 等）
    `CREATE TABLE IF NOT EXISTS equipment_class_defs (
      class_code          TEXT PRIMARY KEY,
      class_name          TEXT NOT NULL,
      icon                TEXT,
      attr_template_json  TEXT NOT NULL DEFAULT '[]',
      ports_json          TEXT,
      sort_order          INTEGER NOT NULL DEFAULT 0,
      is_builtin          INTEGER NOT NULL DEFAULT 0,
      is_active           INTEGER NOT NULL DEFAULT 1,
      pack_id             TEXT
    )`,
    `ALTER TABLE cp_graph_nodes ADD COLUMN equipment_class TEXT`,
    `ALTER TABLE cp_graph_nodes ADD COLUMN class_attrs_json TEXT`,

    // ── P0-A2 端口语义：cp_graph_edges 追加端口列 ───────────────────────────────
    `ALTER TABLE cp_graph_edges ADD COLUMN from_port TEXT`,   // 源端口，枚举来自源节点类目 ports_json
    `ALTER TABLE cp_graph_edges ADD COLUMN to_port   TEXT`,   // 目标端口

    // ── P0-D4 DVR 衡算校正：cp_graph_edges 追加流量字段绑定列（存量库迁移）──────────
    `ALTER TABLE cp_graph_edges ADD COLUMN linked_flow_field_code TEXT`,  // 边绑定的流量字段（任务实际值=本边实际流量）

    // ── P0-D3 多速率时滞对齐：field_dictionary 追加时滞列（存量库迁移）+ 配对去重表 ──────
    `ALTER TABLE field_dictionary ADD COLUMN lag_minutes INTEGER NOT NULL DEFAULT 0`,  // 标签字段相对工艺数据的时滞（分钟）
    // label_pairings：记录已配对的化验值（防重复入池）。UNIQUE(label_field_code, label_sampled_at)
    `CREATE TABLE IF NOT EXISTS label_pairings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label_field_code  TEXT NOT NULL,
      label_sampled_at  TEXT NOT NULL,
      window_id         INTEGER NOT NULL,
      paired_at         TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(label_field_code, label_sampled_at)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_label_pairings_field ON label_pairings(label_field_code)`,

    // ── G0 行业包机制：周期类型枚举表（cycle_type 通用化，由行业包提供）────────────
    // 审计点③：P0-A3 的 cycle_type 原写死焦化专属（coking/decoking…）→ 改为枚举表，
    // 连续装置=campaign 运行周期；间歇装置=ISA-88 batch；焦化=coking/decoking。
    // applies_to_class：可空，限定该周期类型适用的设备类目（equipment_class_defs.class_code）。
    `CREATE TABLE IF NOT EXISTS cycle_type_defs (
      code             TEXT PRIMARY KEY,
      label            TEXT NOT NULL,
      applies_to_class TEXT,                      -- 可空：适用的设备类目（NULL=通用）
      sort_order       INTEGER NOT NULL DEFAULT 0,
      is_builtin       INTEGER NOT NULL DEFAULT 0,
      is_active        INTEGER NOT NULL DEFAULT 1,
      pack_id          TEXT
    )`,

    // ── G0 行业包来源标记：各行业知识表追加 pack_id 溯源列（存量库迁移）───────────
    // 新库由各自 CREATE TABLE 定义含此列（双写）；ALTER 在存量库补列，幂等静默跳过。
    `ALTER TABLE constraint_rules     ADD COLUMN pack_id TEXT`,
    `ALTER TABLE raw_material_catalog ADD COLUMN pack_id TEXT`,
    `ALTER TABLE field_classification ADD COLUMN pack_id TEXT`,
    `ALTER TABLE industrial_limits    ADD COLUMN pack_id TEXT`,
    `ALTER TABLE field_dictionary     ADD COLUMN pack_id TEXT`,
    `ALTER TABLE cp_graph_area_defs   ADD COLUMN pack_id TEXT`,
    `ALTER TABLE cp_graph_stage_defs  ADD COLUMN pack_id TEXT`,
    `ALTER TABLE cp_graph_product_defs ADD COLUMN pack_id TEXT`,
    `ALTER TABLE equipment_class_defs ADD COLUMN pack_id TEXT`,
    // P0-A4 工况事件实体：新表 + 索引 + 旧表数据幂等迁移
    `CREATE TABLE IF NOT EXISTS process_events (
      event_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER,
      event_type  TEXT NOT NULL,
      severity    TEXT NOT NULL DEFAULT 'info',
      started_at  TEXT NOT NULL,
      ended_at    TEXT,
      affected_node_ids_json TEXT,
      description TEXT,
      source      TEXT NOT NULL DEFAULT 'manual',
      created_by  TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      legacy_id   INTEGER UNIQUE
    )`,
    `CREATE INDEX IF NOT EXISTS idx_events_task ON process_events(task_id)`,
    `CREATE INDEX IF NOT EXISTS idx_events_time ON process_events(started_at)`,
    `INSERT OR IGNORE INTO process_events
       (legacy_id, task_id, event_type, severity, started_at, description, source, created_at)
     SELECT
       id,
       task_id,
       'other',
       CASE severity WHEN 'high' THEN 'critical' WHEN 'low' THEN 'info' ELSE 'info' END,
       datetime('now'),
       COALESCE(event_type,'') || CASE WHEN event_description IS NOT NULL AND event_description != '' THEN ': ' || event_description ELSE '' END,
       'import',
       datetime('now')
     FROM task_process_events`,
    // P3-1 两段式调用：路由配置 call_mode + 语料分段标记 + 快照诊断块
    `ALTER TABLE ai_routing_config ADD COLUMN call_mode TEXT NOT NULL DEFAULT 'single'`,
    `ALTER TABLE distillation_corpus ADD COLUMN call_stage TEXT DEFAULT 'single'`,
    `ALTER TABLE decision_snapshots ADD COLUMN diagnosis_json TEXT`,
    // P0-B3 化验报告（LIMS）模板解析：模板定义表
    `CREATE TABLE IF NOT EXISTS lab_report_templates (
      template_id   INTEGER PRIMARY KEY AUTOINCREMENT,
      template_name TEXT NOT NULL,
      file_type     TEXT NOT NULL DEFAULT 'xlsx',
      mapping_json  TEXT NOT NULL DEFAULT '[]',
      anchor_json   TEXT,
      enabled       INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── P5-1 Prompt 模板胜率追踪：recommendations 增 template_version_id ──────
    `ALTER TABLE recommendations ADD COLUMN template_version_id TEXT`,

    // ── P5-3 驳回沉淀：constraint_rules 增 source 列（存量库迁移）──────────────
    `ALTER TABLE constraint_rules ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`,

    // ── P4-1 无量纲化脱敏通道：本次外发使用的基准值（C 级数据，永不外发，
    //    不参与任何外发包；restore 时按 (task_id, field_code) 查回 ref 做 sent×ref 还原）──
    `CREATE TABLE IF NOT EXISTS dimensionless_refs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      ref_value REAL NOT NULL,
      ref_source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_id, field_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_dimensionless_refs_task ON dimensionless_refs(task_id)`,

    // ── P6-11 预测-实绩看板：execution_feedbacks 追加结构化实绩列 ──────────────
    // 存储 {target_field_code: actual_value} 键值对 JSON，供区间覆盖率审计与 MAE 计算
    `ALTER TABLE execution_feedbacks ADD COLUMN actual_values_json TEXT`,

    // ── G6 物性计算库：关联式注册表 + field_dictionary 扩列 ──────────────────
    `CREATE TABLE IF NOT EXISTS property_correlations (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL,
      formula_type   TEXT NOT NULL DEFAULT 'antoine',  -- 'antoine' | 'polynomial'
      params_json    TEXT NOT NULL DEFAULT '{}',        -- Antoine:{A,B,C} / polynomial:{coeffs:[a0,a1,...],x_var:'T_C'|'P_MPa'}
      valid_range_json TEXT,                            -- {T_min_C,T_max_C} 或 {P_min_MPa,P_max_MPa}
      fluid          TEXT NOT NULL,                     -- CoolProp 流体名或通用标识
      output_property TEXT NOT NULL DEFAULT 'psat',     -- 'psat'|'tsat'|'rho'|'mu'|'cp'
      unit           TEXT,                              -- 输出单位说明
      pack_id        TEXT,                              -- G0：行业包来源
      enabled        INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_prop_corr_fluid ON property_correlations(fluid, output_property)`,
    // field_dictionary G6 新列（已在 createAllTables 定义，ALTER 为存量库补列）
    `ALTER TABLE field_dictionary ADD COLUMN fluid TEXT`,
    `ALTER TABLE field_dictionary ADD COLUMN phase_hint TEXT`,
    `ALTER TABLE field_dictionary ADD COLUMN is_computed INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE field_dictionary ADD COLUMN compute_expr TEXT`,

    // ── P5-2 Few-Shot 相似检索升级：distillation_corpus 追加特征向量列 ──────────
    // 入库时计算（来源任务的过程参数归一化余弦向量），检索时与当前任务向量做余弦相似度。
    // NULL = 旧条目（入库前此功能未上线），回退到现有任务类型+时间排序。
    `ALTER TABLE distillation_corpus ADD COLUMN feature_vector_json TEXT`,

    // ── G2 化验偏差滚动校正：EWMA 偏差状态表 ─────────────────────────────────────
    // 每目标字段存储当前 EWMA 偏差值（bias_value）与参与计算的样本数（n_samples）。
    // 重训后由 biasCorrectionService.clearBiasForTargets() 清零重积累。
    `CREATE TABLE IF NOT EXISTS pred_bias_state (
      field_code   TEXT PRIMARY KEY,
      bias_value   REAL NOT NULL DEFAULT 0,
      n_samples    INTEGER NOT NULL DEFAULT 0,
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    // ── G9 知识包 RAG：doc_class 分流 + 引用标注 + 建议卡脚注 ─────────────────
    `ALTER TABLE local_knowledge_docs ADD COLUMN doc_class TEXT NOT NULL DEFAULT 'plant_doc'`,
    `ALTER TABLE local_knowledge_docs ADD COLUMN citation_label TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_localdoc_class ON local_knowledge_docs(doc_class)`,
    `ALTER TABLE recommendations ADD COLUMN citations_json TEXT`,
    // G7 LLM 工具调用回路：路由配置开关 + 快照工具调用轨迹
    `ALTER TABLE ai_routing_config ADD COLUMN tool_loop_enabled INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE decision_snapshots ADD COLUMN tool_trace_json TEXT`,
    // P0-#2 任务归属键迁移：creator_name(display_name) → creator_user_id(users.id 稳定主键)
    // 列在存量库由此 ALTER 补充；全新库由 CREATE TABLE 直接含。回填见 backfillTaskCreatorUserId。
    `ALTER TABLE analysis_tasks ADD COLUMN creator_user_id INTEGER`,
    `ALTER TABLE analysis_tasks_archive ADD COLUMN creator_user_id INTEGER`,
    // 4.2 案例复盘启用/停用：默认启用，停用后从复盘语料/黄金引用中排除（仍可查看/重新启用）
    `ALTER TABLE case_reviews ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,

    // ── 阶段 A：多工艺维度地基（process_defs + process_code 列）──────────────
    `CREATE TABLE IF NOT EXISTS process_defs (
      process_code        TEXT PRIMARY KEY,
      process_name        TEXT NOT NULL,
      industry            TEXT,
      prompt_domain_block TEXT,
      sort_order          INTEGER DEFAULT 0,
      is_builtin          INTEGER DEFAULT 0,
      pack_id             TEXT,
      created_at          TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `ALTER TABLE cp_graph_nodes    ADD COLUMN process_code TEXT`,
    `ALTER TABLE cp_graph_area_defs  ADD COLUMN process_code TEXT`,
    `ALTER TABLE cp_graph_stage_defs ADD COLUMN process_code TEXT`,
    `ALTER TABLE field_dictionary   ADD COLUMN process_code TEXT`,
    `ALTER TABLE analysis_tasks     ADD COLUMN process_code TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_nodes_process ON cp_graph_nodes(process_code)`,
    `CREATE INDEX IF NOT EXISTS idx_area_process  ON cp_graph_area_defs(process_code)`,
    `CREATE INDEX IF NOT EXISTS idx_field_process ON field_dictionary(process_code)`,

    // ── #18/#25 P4b：归档任务按工艺隔离训练（存量库升级路径）──────────────
    // 全新库由上方 CREATE TABLE 直接含 process_code 列 + idx_archive_process；
    // 存量库（表已存在、无此列）由以下 ALTER 补列。注意：SQL_MIGRATIONS 在主 schema
    // CREATE 之前执行，故全新库这条 ALTER 会"no such table"静默跳过（与 creator_user_id 同模式）。
    // 归档后 getTaskById 仍能取到主表行，故存量归档行从主表 original_task_id 回填 process_code，
    // 推不出的留 NULL，由 trainFromArchived 分组时归 needle_coke。
    `ALTER TABLE analysis_tasks_archive ADD COLUMN process_code TEXT`,
    `UPDATE analysis_tasks_archive
        SET process_code = (SELECT t.process_code FROM analysis_tasks t WHERE t.id = analysis_tasks_archive.original_task_id)
      WHERE process_code IS NULL`,

    // ── 平台级安全网 · 阶段一：物质燃爆/毒性安全属性库（装置无关，恒真物性）──────
    // 与 property_correlations.fluid 对齐，aliases_json 用于 cp_graph_edges.medium free-text 匹配。
    // 纯平台级数据，pack_id='builtin'，种子见 seedSubstanceSafetyProps（按 lower(fluid) 幂等）。
    `CREATE TABLE IF NOT EXISTS substance_safety_props (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fluid TEXT NOT NULL,
      aliases_json TEXT,
      lel_vol_pct REAL,
      uel_vol_pct REAL,
      flash_point_c REAL,
      autoignition_c REAL,
      tlv_ppm REAL,
      idlh_ppm REAL,
      hazard_class TEXT,
      pack_id TEXT DEFAULT 'builtin',
      enabled INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE INDEX IF NOT EXISTS idx_substance_safety_fluid ON substance_safety_props(fluid)`,

    // ── 平台级安全网 · 阶段三：单位换算因子表（同族线性，base 单位归一）──────────
    // 语义：base_value = from_unit_value * factor + offset（to_unit 恒为该 dimension 的 base 单位）。
    // 跨 dimension 不可换算（unit_convert 报错）。温度族用 offset（℃/K/°F），其余族 offset=0。
    `CREATE TABLE IF NOT EXISTS unit_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_unit TEXT NOT NULL,
      to_unit TEXT NOT NULL,
      factor REAL NOT NULL,
      offset REAL NOT NULL DEFAULT 0,
      dimension TEXT NOT NULL,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(from_unit, dimension, pack_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_unit_conv_from ON unit_conversions(from_unit, dimension)`,

    // ── 平台级安全网 · 阶段三：物质分子量基础表（与 substance_safety_props.fluid 对齐）──
    `CREATE TABLE IF NOT EXISTS substance_molar_mass (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fluid TEXT NOT NULL,
      molar_mass_g_mol REAL NOT NULL,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(fluid, pack_id)
    )`,

    // ── 平台级安全网 · 量纲注册表：standard_field_type → M/L/T/Θ 维度指数 ───────────
    // 定义性数据（非经验常数）：支撑 Buckingham π 无量纲化的量纲齐性判断 / 字段分组。
    // dimensionless=1 表示纯无量纲量（百分比/比率/收率等），各指数均 0。
    `CREATE TABLE IF NOT EXISTS field_type_dimensions (
      standard_field_type TEXT NOT NULL,
      m_exp REAL NOT NULL DEFAULT 0,
      l_exp REAL NOT NULL DEFAULT 0,
      t_exp REAL NOT NULL DEFAULT 0,
      theta_exp REAL NOT NULL DEFAULT 0,
      dimensionless INTEGER NOT NULL DEFAULT 0,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(standard_field_type, pack_id)
    )`,

    // ── 方案B：单位录入主表 units（录入下拉单一事实源）─────────────────────────────
    // 与 unit_conversions（换算因子表，仅可线性换算单位）分工：units 装全部录入单位（含
    // %/ppm/pH 等无换算关系的，convertible=0/dimension=NULL）；可换算单位 convertible=1 且
    // 在 unit_conversions 有匹配行（一致性契约，见 seedUnits）。pack_id 支撑行业包自带单位族。
    `CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_code TEXT NOT NULL,
      display_label TEXT NOT NULL,
      group_label TEXT NOT NULL,
      dimension TEXT,
      convertible INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      pack_id TEXT DEFAULT 'builtin',
      UNIQUE(unit_code, pack_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_units_group ON units(group_label, sort_order)`,

    // ── 字段分级矩阵启用/禁用（与脱敏规则/物理极值/约束规则保持一致的 enabled 语义）──────
    // 默认启用。禁用后该字段分级在脱敏管道中视为"未配置"（getFieldClassification 跳过禁用行），
    // 回退到全局/类目默认脱敏策略。禁用 C 类（external_send_allowed=0）字段会放开其外发，
    // 故前端 toggle 对 C 类强制安全二次确认。
    `ALTER TABLE field_classification ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`,

    // ── 结案/回收站解耦（2026-06-22）：历史上「状态归档(结案)」会顺带软归档(is_archived=1)，
    // 使结案任务落入「任务回收站」。拆分后结案任务留在反馈中心「已归档」筛选项、不再软归档。
    // 此一次性回填把【既是结案又被软归档】的存量任务清出回收站（仅命中 double-write 产物，
    // 手动「移入回收站」的非 archived 任务不受影响）。幂等：跑过后无行匹配。
    `UPDATE analysis_tasks SET is_archived = 0, archived_at = NULL, pre_archive_status = NULL
        WHERE is_archived = 1 AND task_status = 'archived'`,

    // ── #1：补内置针状焦包两个产品质量出参的安全区间初始种子（存量库回填）──────────
    // 全新库由 BUILTIN 包种子直接含值；存量库（onlyIfEmpty 跳过重导）此前 safe_range 为 NULL，
    // 由以下幂等 UPDATE 补上。**仅当当前仍为 NULL 时回填**，绝不覆盖专家后续审核修改的值；
    // 跑过后无行匹配（幂等）。值为初始种子（Lc∈[25,50]nm、CTE∈[0,2.5]×10⁻⁶/℃），待专家校准。
    `UPDATE field_dictionary SET safe_range_min = 25, safe_range_max = 50
        WHERE field_code = 'prod_needle_coke_crystallite_size'
          AND safe_range_min IS NULL AND safe_range_max IS NULL`,
    `UPDATE field_dictionary SET safe_range_min = 0, safe_range_max = 2.5
        WHERE field_code = 'prod_needle_coke_cte'
          AND safe_range_min IS NULL AND safe_range_max IS NULL`,

    // ── S-12c：专家经验中心「日期」列——expert_experiences 原无时间戳列，补 created_at。──────
    // SQLite ADD COLUMN 不支持非常量默认（不能用 datetime('now')），故加普通可空列；
    // 新建经验由 createExpertExperience 写入 now，存量行留 NULL（前端显示「—」）。
    `ALTER TABLE expert_experiences ADD COLUMN created_at TEXT`,

    // ── 策略模板激活：清理历史漂移 task_type 幽灵激活行 ─────────────────────────────
    // 旧版曾把策略模板激活给 abnormal_analysis / optimization_suggestion 等任务中心从未产出的
    // 漂移类型，这些行残留在 strategy_template_activations 里、新激活面板不再渲染其槽位 →
    // 成「幽灵激活」（UI 看不到也删不掉）。此处幂等清理：删除不属于权威类型 ∪ 'global' 的行。
    // 与 audit-repository.VALID_ACTIVATION_TASK_TYPES、app.js taskTypeLabels 同口径；跑过后无行匹配。
    // V4.0 C2：权威类型从 5 类扩为 8 类（新增 profit_max/energy_min/cost_min 价值优化类），
    // 一并列入白名单避免误删（本包为 v0→v1 一次性基线，用户后建的经济类激活不受影响）。
    `DELETE FROM strategy_template_activations
        WHERE task_type NOT IN ('global','target_achievement','current_optimization','raw_material_reverse','process_reverse','review_diagnosis','profit_max','energy_min','cost_min')`,

    // ── B1 分析发现汇聚中心：发现「确认/静默/认领」状态机持久化 ────────────────────
    // 发现本体是任务派生的（recommendations 的待决策/物理拦截/自检/裁判结论），非实时；
    // 本表只存「用户对某条发现的处置态」，按稳定指纹 finding_key（如 'rec:123'）键控。
    // ack_state ∈ acknowledged|muted|claimed；恢复为 open 时直接删行（无行=open 默认态）。
    `CREATE TABLE IF NOT EXISTS attention_acks (
      finding_key   TEXT PRIMARY KEY,
      ack_state     TEXT NOT NULL,
      ack_user_id   INTEGER,
      ack_user_name TEXT,
      note          TEXT,
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── F 真·多模型主流程：建议的模型来源维度 ─────────────────────────────────────
    // 多模型并行分发（callMultiModel）时，N 个 provider 各走完整安全链路、各自落 recommendations，
    // 用以下两列标注来源模型（单发时为 NULL → 决策中心维持单视图，完全向后兼容）。
    `ALTER TABLE recommendations ADD COLUMN source_provider_id TEXT`,
    `ALTER TABLE recommendations ADD COLUMN source_model_name TEXT`,
    // 每模型 meta + 3 维仲裁分（D1 相似度×0.35 + D2 安全×0.40 + D3 可信×0.25）。
    // 独立表、无外键（provider 来自 modelConfigService 的字符串 id，非 model_configs 数字主键）。
    `CREATE TABLE IF NOT EXISTS task_model_arbitration (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id              INTEGER NOT NULL,
      provider_id          TEXT,
      model_name           TEXT NOT NULL,
      status               TEXT NOT NULL DEFAULT 'pending',
      recommendation_count INTEGER DEFAULT 0,
      arbitration_score    REAL,
      arb_breakdown_json   TEXT,
      error_message        TEXT,
      dispatch_round       TEXT,
      created_at           TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_tma_task ON task_model_arbitration(task_id)`,

    // ── 经验沉淀闭环：专家经验回溯来源任务 ─────────────────────────────────────────
    // 反馈完成后「沉淀经验」卡（正/反双向）转出的专家经验，记录其来源任务 id，
    // 使「哪些经验来自任务 X」可程序化查询（旧逻辑仅在 experience_body 文本里留 task_code）。
    // 手工录入（经验中心）/ 存量行留 NULL。
    `ALTER TABLE expert_experiences ADD COLUMN source_task_id INTEGER`,
    `CREATE INDEX IF NOT EXISTS idx_expexp_source_task ON expert_experiences(source_task_id)`,

    // #12/#22（2026-06-29）：任务流转未读提醒。任务分析完成进入决策中心、决策完成进入反馈中心时
    // 置 unread=1，用户点开对应中心的该任务即清零。替代「队列完成强制跳转决策中心」的打扰式交互。
    `ALTER TABLE analysis_tasks ADD COLUMN unread INTEGER NOT NULL DEFAULT 0`,

    // 化验报告导入批次关联模板（存量行留 NULL = 历史批次无模板信息）
    `ALTER TABLE historian_import_batches ADD COLUMN template_id INTEGER`,
    `ALTER TABLE historian_import_batches ADD COLUMN template_name TEXT`,

    // ── 工艺隔离根治（2026-06-30）：把 process_code 提升为贯穿数据导入管道的一等维度。──
    // 此前工艺仅长在 field_dictionary（字段级），稳态窗（唯一聚合多字段的产物）无工艺列 →
    // 跨工艺串味只能在末端 #13 反查重建。现让稳态窗按工艺切分、携带 process_code，从结构上消除串味。
    // 存量窗的 process_code 由 backfillSteadyWindowProcess() 据 stats_json 字段工艺反推回填（启动时）。
    `ALTER TABLE steady_state_windows ADD COLUMN process_code TEXT`,
    `ALTER TABLE historian_import_batches ADD COLUMN process_code TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_steady_process ON steady_state_windows(process_code)`,

    // ── V4.0 A3/A2：经济数据字典与价格账套（绝对经济模型底座）──────────────────
    // 红线：econ_prices.unit_price 及一切派生成本/毛利属 C 级商业机密，永不进 prompt/外发，
    // 仅本地核算与展示（economic-calc-service）。V4.0 迁移纪律：只建新表，零 ALTER 既有表。
    `CREATE TABLE IF NOT EXISTS econ_items (
      item_code    TEXT PRIMARY KEY,
      item_type    TEXT NOT NULL,
      name         TEXT NOT NULL,
      default_unit TEXT,
      note         TEXT,
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS econ_price_books (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL,
      currency       TEXT NOT NULL DEFAULT 'CNY',
      is_active      INTEGER NOT NULL DEFAULT 0,
      effective_from TEXT,
      note           TEXT,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS econ_prices (
      book_id    INTEGER NOT NULL,
      item_code  TEXT NOT NULL,
      unit_price REAL NOT NULL,
      unit       TEXT,
      PRIMARY KEY (book_id, item_code)
    )`,
    `CREATE TABLE IF NOT EXISTS econ_field_links (
      field_code TEXT PRIMARY KEY,
      item_code  TEXT NOT NULL,
      link_role  TEXT NOT NULL DEFAULT 'consume',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,

    // ── V4.0 B1/B2：研发放大推演（三级项目档案 + 推演记录）─────────────────────
    // scaleup_runs.predict_json 强制含 CI（{col:{mean,ci_low,ci_high}}），红线二：
    // 放大预测禁止点估计当真值，OOD/外推警示必须持久化可回看。
    `CREATE TABLE IF NOT EXISTS scaleup_projects (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      description TEXT,
      status      TEXT NOT NULL DEFAULT 'active',
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS scaleup_levels (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id    INTEGER NOT NULL,
      level         TEXT NOT NULL,
      process_code  TEXT,
      scale_basis_json TEXT,
      dataset_note  TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, level)
    )`,
    `CREATE TABLE IF NOT EXISTS scaleup_runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  INTEGER NOT NULL,
      from_level  TEXT NOT NULL,
      to_level    TEXT NOT NULL,
      scale_ratio REAL,
      predict_json TEXT,
      risk_json   TEXT,
      econ_json   TEXT,
      ood         INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_scaleup_runs_project ON scaleup_runs(project_id, created_at)`,
  ];
  for (const sql of migrations) {
    try {
      database.exec(sql);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 「列已存在」或「表/索引已存在」是幂等迁移的正常情况，静默跳过
      if (
        msg.includes('already has column') ||
        msg.includes('already exists') ||
        msg.includes('duplicate column name')
      ) continue;
      if (msg.includes('no such table')) {
        if (isFreshDb) continue;
      }
      throw new MigrationError(
        `[DB Migration legacy] 非幂等错误：${msg.slice(0, 200)}`
        + ` ← ${sql.replace(/\s+/g, ' ').slice(0, 160)}`,
        e
      );
    }
  }
}

/** 模板类种子（标准字段模板 + 预制脱敏策略模板）：每次启动执行，空表才插，与版本 stamp 解耦 */
function seedLegacyTemplateData(database: Database.Database): void {
  // ── 标准字段模板库种子数据（只在表为空时插入） ──────────────────
  const seedCount = (database.prepare('SELECT COUNT(*) AS n FROM standard_field_templates').get() as any).n;
  if (seedCount === 0) {
    const seedInsert = database.prepare(`
      INSERT INTO standard_field_templates (template_name, standard_field_type, sensitivity_level, default_unit, description, typical_range_min, typical_range_max)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const seeds: [string, string, string, string|null, string|null, number|null, number|null][] = [
      ['反应温度',     'temperature',         'high',     '℃',      '反应器内温度',       0,    500],
      ['反应压力',     'pressure',            'high',     'MPa',    '反应器操作压力',      0,    30],
      ['进料流量',     'flow_rate',           'medium',   'L/h',    '原料/产品进出流量',   0,    null],
      ['液位',         'level',               'medium',   '%',      '容器液位高度',        0,    100],
      ['原料浓度',     'concentration',       'high',     '%',      '关键原料的质量分数',  0,    100],
      ['产品纯度',     'purity',              'critical', '%',      '目标产品纯度指标',    0,    100],
      ['反应时间',     'reaction_time',       'medium',   'min',    '批次或停留时间',      0,    null],
      ['催化剂用量',   'catalyst_amount',     'critical', 'kg',     '催化剂投入量',        0,    null],
      ['溶剂用量',     'solvent_volume',      'medium',   'L',      '工艺溶剂使用量',      0,    null],
      ['温差',         'temperature_delta',   'low',      '℃',      '传热温差/进出口温差', null, null],
      ['pH值',         'ph_value',            'medium',   null,     '料液酸碱度',          0,    14],
      ['密度',         'density',             'medium',   'g/cm³',  '物料密度',            null, null],
      ['粘度',         'viscosity',           'low',      'mPa·s',  '物料动力粘度',        null, null],
      ['湿度',         'humidity',            'low',      '%RH',    '环境或物料湿度',      0,    100],
      ['含氧量',       'oxygen_content',      'medium',   '%',      '气相或液相含氧量',    0,    100],
      ['含水量',       'moisture_content',    'medium',   '%',      '物料含水质量分数',    0,    100],
      ['收率',         'yield_rate',          'critical', '%',      '目标产品实际收率',    0,    100],
      ['转化率',       'conversion_rate',     'critical', '%',      '限制反应物转化百分比',0,    100],
      ['选择性',       'selectivity',         'high',     '%',      '目标产物选择性',      0,    100],
      ['能耗',         'energy_consumption',  'medium',   'kWh',    '单批次/单位产品能耗', 0,    null],
    ];
    for (const row of seeds) {
      seedInsert.run(...row);
    }
  }

  // ── 预制脱敏策略模板种子（只在表为空时插入）──────────────────────────────
  // 注意：本 seed 位于 migrateOldTables() 内，该函数在 createAllTables() 的大建表
  // exec（含 desensitization_strategy_templates 的规范 CREATE）之前执行。故必须在此
  // 先幂等建表，否则全新数据库上 SELECT COUNT 会因「no such table」致命中断初始化。
  // 此处 CREATE IF NOT EXISTS 与后续大 exec 中的同名建表等价，幂等无副作用。
  database.exec(`
    CREATE TABLE IF NOT EXISTS desensitization_strategy_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_code TEXT NOT NULL UNIQUE,
      template_name TEXT NOT NULL,
      scenario_type TEXT NOT NULL,
      description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      rule_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const stCount = (database.prepare('SELECT COUNT(*) AS n FROM desensitization_strategy_templates').get() as any).n;
  if (stCount === 0) {
    const stInsert = database.prepare(`
      INSERT OR IGNORE INTO desensitization_strategy_templates
        (template_code, template_name, scenario_type, description, enabled, rule_ids_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, '[]', datetime('now'), datetime('now'))
    `);
    const stSeeds: [string, string, string, string][] = [
      ['tpl_general_desens',    '云端外发通用模板',   'general',              '适用于大多数云端外发场景的通用脱敏配置，按字段敏感度分级处理'],
      ['tpl_quality_pred',      '质量预测外发模板',   'quality_prediction',   '聚焦产品质量指标预测任务，对核心质量数据进行严格脱敏后外发'],
      ['tpl_process_adj',       '工艺调整外发模板',   'process_adjustment',   '工艺参数调整优化任务专用，保留关键控制变量的结构信息'],
      ['tpl_raw_material',      '原料分析外发模板',   'raw_material_analysis','原料质量分析场景，对批次/供应商等商业敏感信息进行全面屏蔽'],
    ];
    for (const row of stSeeds) {
      stInsert.run(...row);
    }
  }
}
