'use strict';
/**
 * 剩余测试项：
 *   ① 案例复盘（case_reviews）流程验证
 *   ② 决策快照（decision_snapshots）内容验证
 *   ③ 多模型调度（model:enqueue）可达性
 */
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const ko   = (m,e) => process.stdout.write('  \x1b[31m✗\x1b[0m ' + m + (e?'\n     \x1b[33m↳ '+String(e).slice(0,180)+'\x1b[0m':'')+'\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const head = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
  initializeSeedData();
  const db = dbMod.getDatabase();

  // ══════════════════════════════════════════════════════════════
  // ① 案例复盘（case_reviews）流程验证
  // ══════════════════════════════════════════════════════════════
  head('① 案例复盘（case_reviews）');

  // 查看现有记录结构
  const crCols = db.prepare("PRAGMA table_info(case_reviews)").all().map(c=>c.name);
  info('case_reviews 列: ' + crCols.join(', '));
  const crCount = db.prepare("SELECT COUNT(*) c FROM case_reviews").get().c;
  info('现有记录数: ' + crCount);
  const crSample = db.prepare("SELECT * FROM case_reviews LIMIT 2").all();
  crSample.forEach((r,i) => info(`[${i+1}] ` + JSON.stringify(r).slice(0,200)));

  // 验证 ruleRepository.listCaseReviews 可调用
  try {
    const { ruleRepository } = require(path.join(R,'dist/repositories/rule-repository'));
    const reviews = typeof ruleRepository.listCaseReviews === 'function'
      ? ruleRepository.listCaseReviews({})
      : db.prepare("SELECT * FROM case_reviews ORDER BY created_at DESC LIMIT 5").all();
    ok('案例复盘数据可读：' + reviews.length + ' 条');

    // 尝试创建一条复盘记录（模拟从决策分析中心提交）
    const archivedTask = db.prepare(
      "SELECT id,task_code,task_name FROM analysis_tasks WHERE task_status='archived' ORDER BY id DESC LIMIT 1"
    ).get();
    if (archivedTask) {
      info('用归档任务 ID=' + archivedTask.id + ' 创建复盘记录');
      // 检查 saveCaseReview / createCaseReview 是否存在
      const saveMethod = typeof ruleRepository.saveCaseReview === 'function' ? 'saveCaseReview'
        : typeof ruleRepository.createCaseReview === 'function' ? 'createCaseReview' : null;
      if (saveMethod) {
        const cr = ruleRepository[saveMethod]({
          task_id: archivedTask.id,
          task_code: archivedTask.task_code,
          review_title: '针状焦A批次原料分析复盘',
          review_type: 'post_analysis',
          deviation_summary: 'CTE偏高（3.82），主因原料硫含量1.1%，建议切换低硫批次',
          root_cause: '原料硫含量超标（1.1% vs 目标0.5%），导致石墨化受阻，CTE偏高',
          lessons_learned: '应在原料采购阶段严控硫含量；高硫批次需相应提高煅烧温度至1330℃以上',
          improvement_actions: '1.制定原料硫含量 ≤0.6% 的采购红线；2.高硫原料操作规程补充',
          reviewer_name: '测试专家',
          reviewed_at: new Date().toISOString(),
        });
        ok('案例复盘记录创建成功：ID=' + (cr?.id || '?'));
      } else {
        // 直接 INSERT
        const cols = crCols.filter(c => !['id','created_at','updated_at'].includes(c));
        info('用直接 INSERT 创建复盘（未找到 save 方法）');
        const stmt = db.prepare(`INSERT INTO case_reviews (task_id,task_code,review_title,review_type,deviation_summary,root_cause,lessons_learned,improvement_actions,reviewer_name,reviewed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
        const res = stmt.run(archivedTask.id, archivedTask.task_code,
          '针状焦B批次复盘', 'post_analysis',
          'CTE=1.98达标，真密度2.128达标，B批次低硫原料方案验证成功',
          '低硫原料（0.28%）+高煅烧温度（1335℃）是优质针状焦的关键',
          '低硫原料对CTE改善效果显著，建议作为标准配方','持续采购低硫批次',
          '测试专家', new Date().toISOString());
        ok('复盘记录 INSERT 成功，rowid=' + res.lastInsertRowid);
      }
      const finalCount = db.prepare("SELECT COUNT(*) c FROM case_reviews").get().c;
      ok('案例复盘总数: ' + finalCount + ' 条');
    }
  } catch(e) { ko('案例复盘操作失败', e.message); }

  // ══════════════════════════════════════════════════════════════
  // ② 决策快照（decision_snapshots）内容验证
  // ══════════════════════════════════════════════════════════════
  head('② 决策快照（decision_snapshots）内容验证');
  const dsCols = db.prepare("PRAGMA table_info(decision_snapshots)").all().map(c=>c.name);
  info('decision_snapshots 列: ' + dsCols.join(', '));
  const snapshots = db.prepare("SELECT * FROM decision_snapshots ORDER BY id DESC LIMIT 3").all();
  info('快照总数: ' + db.prepare("SELECT COUNT(*) c FROM decision_snapshots").get().c);
  if (snapshots.length > 0) {
    ok('快照有记录');
    snapshots.forEach((s,i) => {
      const keys = Object.keys(s);
      info(`[${i+1}] ` + keys.map(k => k+'='+(s[k]!==null?String(s[k]).slice(0,30):'null')).join(' | '));
    });
    // 验证关键字段是否有值
    const s = snapshots[0];
    const checkFields = ['snapshot_id','task_id','desens_version','prompt_template_code','prompt_version_no','rule_version','ml_model_version'];
    checkFields.forEach(f => {
      s[f] != null
        ? ok(f + ' = ' + String(s[f]).slice(0,40))
        : info(f + ' = null（未填充）');
    });
    // 检查 ood_status/confidence_score（V2.0 P2-T5 新增字段）
    ['ood_status','confidence_score','raw_input_hash'].forEach(f => {
      dsCols.includes(f)
        ? (s[f] != null ? ok(f + ' = ' + String(s[f])) : info(f + ' 列存在但值为 null'))
        : info(f + ' 列不存在（可能迁移未跑）');
    });
  } else {
    info('暂无快照记录（需先运行 LLM 分析）');
  }

  // ══════════════════════════════════════════════════════════════
  // ③ 多模型调度（model:enqueue）可达性
  // ══════════════════════════════════════════════════════════════
  head('③ 多模型调度（model:enqueue）');
  try {
    const { multiModelDispatchService } = require(path.join(R,'dist/services/multi-model-dispatch-service'));
    ok('multiModelDispatchService 加载成功');
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(multiModelDispatchService))
      .filter(m => m !== 'constructor');
    info('可用方法: ' + methods.join(', '));
    // 查 task_model_results 表
    const tmrCols = db.prepare("PRAGMA table_info(task_model_results)").all().map(c=>c.name);
    info('task_model_results 列: ' + tmrCols.join(', '));
    const tmrCount = db.prepare("SELECT COUNT(*) c FROM task_model_results").get().c;
    info('task_model_results 记录数: ' + tmrCount);
    // 查已配置的模型数量（来自 app_settings.model_providers_config）
    const mcSetting = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key='model_providers_config'").get();
    if (mcSetting) {
      const providers = JSON.parse(mcSetting.setting_value);
      const enabled = providers.filter(p=>p.enabled);
      ok('已配置模型：' + providers.length + ' 个，启用：' + enabled.length + ' 个（' + enabled.map(p=>p.name).join('、') + '）');
      info('多模型调度需先在 App 的「模型结果」页触发，或通过 model:enqueue IPC 调用（需企业许可证）');
    }
  } catch(e) { ko('多模型调度服务加载失败', e.message); }

  // ══════════════════════════════════════════════════════════════
  // 汇总
  // ══════════════════════════════════════════════════════════════
  head('汇总');
  const finalStats = {
    case_reviews: db.prepare("SELECT COUNT(*) c FROM case_reviews").get().c,
    decision_snapshots: db.prepare("SELECT COUNT(*) c FROM decision_snapshots").get().c,
    task_model_results: db.prepare("SELECT COUNT(*) c FROM task_model_results").get().c,
    restore_audit_logs: db.prepare("SELECT COUNT(*) c FROM restore_audit_logs").get().c,
  };
  Object.entries(finalStats).forEach(([k,v]) => info(k + ': ' + v));

  db.close();
  process.exit(0);
});
