import { getDatabase } from '../main/database';
import { seedNeedleCokeEconomicDemo, seedNeedleCokeOperationalDemo } from '../main/db-seeds-demo';

export interface DemoDataInstallResult {
  pack_id: string;
  installed_at: string;
  summary: Record<string, number>;
}

export class DemoDataService {
  installNeedleCokeDemoData(): DemoDataInstallResult {
    const db = getDatabase();
    seedNeedleCokeEconomicDemo(db);
    seedNeedleCokeOperationalDemo(db);
    return {
      pack_id: 'builtin-needle-coke-demo',
      installed_at: new Date().toISOString(),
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
