/**
 * 阶段 8 · 库计数快照（Z1/Z2/B1/B2/B3 共用同一份口径）
 *
 * 用法：node 阶段8-库计数快照.js <标签> [--live]
 *   默认从活动 userData 拷 WAL 三件套到临时目录再只读，绝不在活动库上开连接；
 *   产物写 docs/V6.7/取证/运行产物/阶段8-计数-<标签>.json
 *
 * ⚠ 坑 ⑥：WAL 三件套必须整组拷，且目标端旧三件套先删。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LABEL = process.argv[2];
if (!LABEL) { console.error('缺少标签'); process.exit(2); }

const DATA_DIR = fs.readFileSync(
  path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt'), 'utf8').trim();
const TRIPLE = ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm'];
const TMP = path.join(process.env.TEMP, 'cognig-stage8-snap-' + LABEL);

fs.mkdirSync(TMP, { recursive: true });
for (const f of TRIPLE) { const t = path.join(TMP, f); if (fs.existsSync(t)) fs.unlinkSync(t); }
const copied = [];
for (const f of TRIPLE) {
  const s = path.join(DATA_DIR, f);
  if (fs.existsSync(s)) { fs.copyFileSync(s, path.join(TMP, f)); copied.push(f); }
}

const Database = require('better-sqlite3');
const db = new Database(path.join(TMP, 'chemical-decision.db'));
const one = (sql) => { try { return db.prepare(sql).get(); } catch (e) { return { 错: String(e.message) }; } };
const all = (sql) => { try { return db.prepare(sql).all(); } catch (e) { return [{ 错: String(e.message) }]; } };
const cnt = (t) => { const r = one(`SELECT COUNT(*) AS v FROM ${t}`); return r && r.v !== undefined ? r.v : r; };

const TABLES = [
  'production_batches', 'analysis_tasks', 'recommendations', 'data_lineage_records',
  'ml_prediction_results', 'prediction_observations', 'ml_model_registry', 'audit_logs',
  'users', 'app_settings', 'ml_readiness_configuration', 'model_qualifications',
  'historian_samples', 'historian_import_batches', 'steady_state_windows',
  'execution_feedbacks', 'restore_audit_logs', 'external_call_audits', 'outbound_security_audits',
  'model_training_runs', 'ml_training_snapshots', 'batch_process_windows', 'material_lots',
];

const counts = {};
for (const t of TABLES) counts[t] = cnt(t);

const lic = one("SELECT setting_value AS value FROM app_settings WHERE setting_key='license_file'");
let licSummary = null;
if (lic && typeof lic.value === 'string') {
  licSummary = { 长度: lic.value.length, sha256: crypto.createHash('sha256').update(lic.value).digest('hex') };
}

const out = {
  标签: LABEL,
  时刻: new Date().toISOString(),
  数据目录: DATA_DIR,
  拷到的文件: copied,
  user_version: one('PRAGMA user_version').user_version,
  表总数: one("SELECT COUNT(*) AS v FROM sqlite_master WHERE type='table'").v,
  计数: counts,
  审计: {
    最大id: one('SELECT MAX(id) AS v FROM audit_logs').v,
    最后5条: all('SELECT id, action_code, created_at FROM audit_logs ORDER BY id DESC LIMIT 5'),
    动作码直方图前12: all('SELECT action_code, COUNT(*) AS n FROM audit_logs GROUP BY action_code ORDER BY n DESC LIMIT 12'),
  },
  模型注册: all('SELECT id, model_version, process_code, status, activated_at FROM ml_model_registry ORDER BY id'),
  冻结配置: all('SELECT id, capability, config_version, active, created_by_name FROM ml_readiness_configuration ORDER BY id'),
  备份密码已设: one("SELECT COUNT(*) AS v FROM app_settings WHERE setting_key='backup_password_enc'").v,
  信任锚在设置表里: one("SELECT COUNT(*) AS v FROM app_settings WHERE setting_key='backup_trust_anchor_v1'").v,
  许可证: licSummary,
};
db.close();

const dstDir = path.join(__dirname, '..', '运行产物');
fs.mkdirSync(dstDir, { recursive: true });
const dst = path.join(dstDir, `阶段8-计数-${LABEL}.json`);
fs.writeFileSync(dst, JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));
console.log('\n写入 ' + dst);
