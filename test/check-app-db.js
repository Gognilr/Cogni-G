'use strict';
// 检查 App 真实 DB 的现状（model_configs、任务数、规则等）
const { app } = require('electron');
// 关键：在 ready 之前重定向 userData 到真实 App 路径
app.setPath('userData', require('path').join(
  require('os').homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'
));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  try {
    const path = require('path');
    const R = path.join(__dirname, '..');
    const dbMod = require(path.join(R, 'dist/main/database'));
    dbMod.initDatabase();
    const db = dbMod.getDatabase();
    const info = m => process.stdout.write('  ' + m + '\n');

    // 模型配置（真实）
    const models = db.prepare('SELECT id,model_name,model_code,provider,endpoint_url,is_enabled FROM model_configs').all();
    info('model_configs: ' + JSON.stringify(models));

    // 任务统计
    const tasks = db.prepare('SELECT task_status, COUNT(*) c FROM analysis_tasks GROUP BY task_status').all();
    info('tasks: ' + JSON.stringify(tasks));

    // 各类规则
    const cr = db.prepare("SELECT COUNT(*) c FROM constraint_rules WHERE rule_code LIKE 'NK_%'").get().c;
    const dr = db.prepare("SELECT COUNT(*) c FROM desensitization_rules WHERE rule_code LIKE 'NK_%'").get().c;
    const il = db.prepare('SELECT COUNT(*) c FROM industrial_limits').get().c;
    const pv = db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE data_prompt LIKE '%physical_constraints%'").get().c;
    info('NK_constraint_rules: ' + cr + ', NK_desens_rules: ' + dr + ', industrial_limits: ' + il + ', prompt_versions_updated: ' + pv);

    // 图谱节点
    const gn = db.prepare('SELECT COUNT(*) c FROM cp_graph_nodes WHERE is_active=1').get().c;
    const ge = db.prepare('SELECT COUNT(*) c FROM cp_graph_edges WHERE is_active=1').get().c;
    info('graph: ' + gn + ' nodes, ' + ge + ' edges');

    // DAG 驳回
    const dag = db.prepare("SELECT COUNT(*) c FROM recommendations WHERE rejection_tags_json IS NOT NULL AND rejection_tags_json!='' AND rejection_tags_json!='[]'").get().c;
    info('structured rejections: ' + dag);

    db.close();
  } catch(e) { process.stdout.write('ERROR: ' + e.message + '\n'); }
  process.exit(0);
});
