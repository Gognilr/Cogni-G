const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = 'E:/GitHub/Cogni-G';
const source = path.join(root, 'docs/V6.8/取证/运行产物/Z1-20261010-二/s19-installed-comparison.json');
const bytes = fs.readFileSync(source);
const comparison = JSON.parse(bytes);
const Database = require(path.join(root, 'node_modules/better-sqlite3'));
const db = new Database('C:/Users/Administrator/AppData/Roaming/工智策/chemical-decision.db', { readonly: true, fileMustExist: true });
const cases = [];
for (const [taskId, recId, sent] of [[2652, 950, [306.235,306.255]], [2653,955,[-37.02,-37.00]]]) {
  const task = comparison.tasks.find(t => t.task_id === taskId);
  const recommendation = task.recommendations.find(r => r.id === recId);
  if (!recommendation) throw new Error('Missing preserved recommendation');
  const rows = db.prepare("SELECT id,strategy_type,strategy_params_json,desensitized_value FROM task_field_mappings WHERE task_id=? AND original_field_code=? AND strategy_type='P2_AFFINE' ORDER BY id DESC").all(taskId, recommendation.action_target_code);
  const row = rows.find(r => {
    const p = JSON.parse(r.strategy_params_json);
    return sent.every((v,i) => Math.abs(Math.round((v-p.epsilon-p.b)/p.a*10000)/10000 - recommendation[i ? 'suggested_range_max' : 'suggested_range_min']) < 0.00011);
  });
  if (!row) throw new Error('No exact affine mapping matches actual local endpoints');
  const p = JSON.parse(row.strategy_params_json);
  cases.push({ task_id: taskId, recommendation_id: recId, mapping_id: row.id, strategy_type: row.strategy_type, params: {a:p.a,b:p.b,epsilon:p.epsilon}, sent, recommendation });
}
db.close();
const fixture = { provenance: 'Preserved installed synthetic-input results plus read-only numeric mapping metadata; protocol wrapper reconstructed, not raw HTTP response', source: 'docs/V6.8/取证/运行产物/Z1-20261010-二/s19-installed-comparison.json', source_sha256: crypto.createHash('sha256').update(bytes).digest('hex'), cases };
const out = path.join(root, 'test/fixtures/v68-def6-narrative-coordinates.json');
fs.mkdirSync(path.dirname(out), {recursive:true});
fs.writeFileSync(out, JSON.stringify(fixture,null,2)+'\n');
console.log(JSON.stringify({read_only:true, cases: cases.map(c=>({task:c.task_id,rec:c.recommendation_id,mapping:c.mapping_id,params:c.params,keys:Object.keys(c.recommendation)})),out},null,2));
