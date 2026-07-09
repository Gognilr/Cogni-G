import { getDatabase } from '../main/database';
import { seedNeedleCokeEconomicDemo, seedNeedleCokeOperationalDemo } from '../main/db-seeds-demo';

const DEMO_PACK_ID = 'builtin-needle-coke-demo';
const DEMO_BOOK_NAME = '针状焦演示账套（虚构）';
const DEMO_GOLDEN_TASK_CODE = 'DEMO-NC-GOLDEN-001';

export interface DemoDataInstallResult {
  pack_id: string;
  installed_at: string;
  summary: Record<string, number>;
}

export interface DemoDataClearResult {
  pack_id: string;
  cleared_at: string;
  removed: Record<string, number>;
  /** 清除后复核统计：全 0 表示演示数据已彻底移除 */
  summary: Record<string, number>;
}

export interface DemoDataStatus {
  installed: boolean;
  book_id: number | null;
  book_active: boolean;
  summary: Record<string, number>;
  installed_detail_count: number;
}

export class DemoDataService {
  installNeedleCokeDemoData(): DemoDataInstallResult {
    const db = getDatabase();
    seedNeedleCokeEconomicDemo(db);
    seedNeedleCokeOperationalDemo(db);
    return {
      pack_id: DEMO_PACK_ID,
      installed_at: new Date().toISOString(),
      summary: this.needleCokeSummary(),
    };
  }

  /** 演示数据是否已安装（任一演示标记命中即视为已装）——供 UI 决定「载入 / 清除」按钮态。 */
  isInstalled(): boolean {
    return Object.values(this.needleCokeSummary()).some(n => n > 0);
  }

  /** 首启向导所需的只读安装态：演示账套主键、激活态及全部明细行计数。 */
  getStatus(): DemoDataStatus {
    const db = getDatabase();
    const summary = this.needleCokeSummary();
    const book = db.prepare(
      'SELECT id, is_active FROM econ_price_books WHERE name = ? ORDER BY id LIMIT 1'
    ).get(DEMO_BOOK_NAME) as { id: number; is_active: number } | undefined;
    return {
      installed: Object.values(summary).some(n => n > 0),
      book_id: book ? book.id : null,
      book_active: !!book && book.is_active === 1,
      summary,
      installed_detail_count: Object.values(summary).reduce((sum, n) => sum + n, 0),
    };
  }

  /**
   * O2：一键清除针状焦演示数据（高危、破坏性，走 admin + demo.manage token）。
   * 严格按 db-seeds-demo 的写入标记逆向删除，单事务、幂等（重复清除 = 0 变更）。
   * 仅删演示种子标记行，绝不触碰用户自建的账套/价格/字段系数（价格账套按演示名、
   * 字段经济系数按演示 note 前缀、条目/绑定按 pack_id 精确匹配）。
   */
  clearNeedleCokeDemoData(): DemoDataClearResult {
    const db = getDatabase();
    const removed: Record<string, number> = {};
    const del = (key: string, sql: string, ...params: unknown[]): void => {
      try { removed[key] = (removed[key] || 0) + Number(db.prepare(sql).run(...params).changes || 0); }
      catch { removed[key] = removed[key] || 0; /* 表缺失（老库）→ 记 0 不阻断 */ }
    };
    const hasCol = (table: string, col: string): boolean => {
      try { return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(c => c.name === col); }
      catch { return false; }
    };

    const tx = db.transaction(() => {
      // 反哺语料 / 本地知识库演示文档
      del('corpus_entries', "DELETE FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'");
      del('knowledge_docs', "DELETE FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'");

      // MOC 演示单 + 其改前/改后快照（按演示 reason 精确删，不误伤真实快照）
      del('moc_requests', "DELETE FROM moc_requests WHERE title = '针状焦加热炉燃料气控制演示 MOC'");
      del('moc_snapshots', "DELETE FROM graph_snapshots WHERE reason IN ('demo_moc_before','demo_moc_after')");

      // HAZOP 演示底稿（先删行表再删主表）
      del('hazop_rows', "DELETE FROM hazop_rows WHERE study_id IN (SELECT id FROM hazop_studies WHERE title = '针状焦加热炉演示 HAZOP 底稿')");
      del('hazop_studies', "DELETE FROM hazop_studies WHERE title = '针状焦加热炉演示 HAZOP 底稿'");

      // DOE 演示战役（先删轮次）
      del('doe_runs', "DELETE FROM doe_runs WHERE campaign_id IN (SELECT id FROM doe_campaigns WHERE name = '针状焦 CTE 降低演示 DOE')");
      del('doe_campaigns', "DELETE FROM doe_campaigns WHERE name = '针状焦 CTE 降低演示 DOE'");

      // 放大演示项目（先删运行点/档案）
      del('scaleup_runs', "DELETE FROM scaleup_runs WHERE project_id IN (SELECT id FROM scaleup_projects WHERE name = '针状焦三级放大演示项目')");
      del('scaleup_levels', "DELETE FROM scaleup_levels WHERE project_id IN (SELECT id FROM scaleup_projects WHERE name = '针状焦三级放大演示项目')");
      del('scaleup_projects', "DELETE FROM scaleup_projects WHERE name = '针状焦三级放大演示项目'");

      // SOP / 谱系 / 黄金批次演示行
      del('sop_documents', "DELETE FROM sop_documents WHERE title = '针状焦黄金批次演示 SOP'");
      del('batch_genealogy', "DELETE FROM batch_genealogy WHERE source = 'demo_seed'");

      // 演示黄金批次任务 + 其全部子表（按 task_code 锚定 taskId）
      const demoTask = db.prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(DEMO_GOLDEN_TASK_CODE) as { id: number } | undefined;
      if (demoTask) {
        const tid = demoTask.id;
        del('golden_batches', 'DELETE FROM golden_batches WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_product_result_values WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_raw_material_metric_values WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_raw_materials WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_process_metric_values WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_process_units WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_process_stages WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_device_areas WHERE task_id = ?', tid);
        del('demo_tasks', 'DELETE FROM analysis_tasks WHERE id = ?', tid);
      }

      // 经济演示地基：字段系数（按演示 note 前缀）、绑定/条目（按 pack_id）、价格账套（按演示名）
      del('field_economics', "DELETE FROM field_economics WHERE note LIKE '演示边际系数%'");
      if (hasCol('econ_field_links', 'pack_id')) {
        del('field_links', 'DELETE FROM econ_field_links WHERE pack_id = ?', DEMO_PACK_ID);
      } else {
        del('field_links', "DELETE FROM econ_field_links WHERE item_code LIKE 'demo_%'");
      }
      const demoBook = db.prepare('SELECT id FROM econ_price_books WHERE name = ? ORDER BY id').all(DEMO_BOOK_NAME) as Array<{ id: number }>;
      for (const b of demoBook) del('prices', 'DELETE FROM econ_prices WHERE book_id = ?', b.id);
      del('price_books', 'DELETE FROM econ_price_books WHERE name = ?', DEMO_BOOK_NAME);
      if (hasCol('econ_items', 'pack_id')) {
        del('econ_items', 'DELETE FROM econ_items WHERE pack_id = ?', DEMO_PACK_ID);
      } else {
        del('econ_items', "DELETE FROM econ_items WHERE item_code LIKE 'demo_%'");
      }
    });
    tx();

    return {
      pack_id: DEMO_PACK_ID,
      cleared_at: new Date().toISOString(),
      removed,
      summary: this.needleCokeSummary(),
    };
  }

  needleCokeSummary(): Record<string, number> {
    const db = getDatabase();
    const count = (sql: string): number => {
      try { return Number((db.prepare(sql).get() as { n: number }).n || 0); }
      catch { return 0; }
    };
    return {
      econ_items: count("SELECT COUNT(*) AS n FROM econ_items WHERE pack_id='builtin-needle-coke-demo'"),
      field_links: count("SELECT COUNT(*) AS n FROM econ_field_links WHERE pack_id='builtin-needle-coke-demo'"),
      price_books: count("SELECT COUNT(*) AS n FROM econ_price_books WHERE name='针状焦演示账套（虚构）'"),
      demo_tasks: count("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_source='system_demo_seed'"),
      scaleup_projects: count("SELECT COUNT(*) AS n FROM scaleup_projects WHERE name='针状焦三级放大演示项目'"),
      doe_campaigns: count("SELECT COUNT(*) AS n FROM doe_campaigns WHERE name='针状焦 CTE 降低演示 DOE'"),
      hazop_studies: count("SELECT COUNT(*) AS n FROM hazop_studies WHERE title='针状焦加热炉演示 HAZOP 底稿'"),
      moc_requests: count("SELECT COUNT(*) AS n FROM moc_requests WHERE title='针状焦加热炉燃料气控制演示 MOC'"),
      sop_documents: count("SELECT COUNT(*) AS n FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'"),
      knowledge_docs: count("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'"),
      corpus_entries: count("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'"),
    };
  }
}

export const demoDataService = new DemoDataService();
