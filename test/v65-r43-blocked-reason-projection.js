'use strict';

// TC65-R43-BLOCKED-CAUSE：迁移回填必须同时覆盖 v1 顶层 reasons[] 与 v2
// consumer_refs.evidence_gate.reasons[]，并保持发布 INSERT 的两列同步写入。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const BetterSqlite = require('better-sqlite3');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const tempPath = path.join(require('os').tmpdir(), `cognig-v65-r43-${process.pid}.db`);
try { fs.unlinkSync(tempPath); } catch (_) { /* fresh fixture */ }
async function main() {
await app.whenReady();
const db = new BetterSqlite(tempPath);

db.exec(`CREATE TABLE production_evidence_snapshots (
  id TEXT PRIMARY KEY,
  snapshot_contract_version INTEGER NOT NULL DEFAULT 1,
  evidence_json TEXT NOT NULL
)`);
db.prepare('INSERT INTO production_evidence_snapshots (id,snapshot_contract_version,evidence_json) VALUES (?,?,?)').run(
  'v1-blocked', 1,
  JSON.stringify({ reasons: [
    { dim: 'MODEL', code: 'MODEL_NOT_VALIDATED' },
    { dim: 'MV', code: 'TARGET_NOT_MV' },
  ] }),
);
db.prepare('INSERT INTO production_evidence_snapshots (id,snapshot_contract_version,evidence_json) VALUES (?,?,?)').run(
  'v2-blocked', 2,
  JSON.stringify({ consumer_refs: { evidence_gate: { reasons: [
    { dim: 'DATA', code: 'DATA_GRADE_D' },
    { dim: 'SAFETY', code: 'NO_LIMIT_DEFINED' },
  ] } } }),
);
db.prepare('INSERT INTO production_evidence_snapshots (id,snapshot_contract_version,evidence_json) VALUES (?,?,?)').run(
  'qualified', 2, JSON.stringify({ consumer_refs: { evidence_gate: { reasons: [] } } }),
);

const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
assert.strictEqual(typeof migrations.migrateV94ForTest, 'function', 'v94 专项入口未导出');
migrations.migrateV94ForTest(db);

const columns = db.prepare("SELECT name FROM pragma_table_info('production_evidence_snapshots') WHERE name IN ('blocked_reason_code','blocked_dims') ORDER BY name").all();
assert.deepStrictEqual(columns.map(row => row.name), ['blocked_dims', 'blocked_reason_code'], 'R43 两个投影列未完整建立');
const v1 = db.prepare('SELECT blocked_reason_code, blocked_dims FROM production_evidence_snapshots WHERE id=?').get('v1-blocked');
const v2 = db.prepare('SELECT blocked_reason_code, blocked_dims FROM production_evidence_snapshots WHERE id=?').get('v2-blocked');
const qualified = db.prepare('SELECT blocked_reason_code, blocked_dims FROM production_evidence_snapshots WHERE id=?').get('qualified');
assert.strictEqual(v1.blocked_reason_code, 'MODEL_NOT_VALIDATED', `v1 首因回填错误：${JSON.stringify(v1)}`);
assert.deepStrictEqual(JSON.parse(v1.blocked_dims), ['MODEL', 'MV']);
assert.strictEqual(v2.blocked_reason_code, 'DATA_GRADE_D', `v2 首因回填错误：${JSON.stringify(v2)}`);
assert.deepStrictEqual(JSON.parse(v2.blocked_dims), ['DATA', 'SAFETY']);
assert.strictEqual(qualified.blocked_reason_code, null, `非阻断快照不应制造首因：${JSON.stringify(qualified)}`);
assert.strictEqual(qualified.blocked_dims, null, `非阻断快照不应制造维度投影：${JSON.stringify(qualified)}`);

const service = fs.readFileSync(path.join(root, 'src', 'services', 'production-evidence-gate-service.ts'), 'utf8');
assert.match(service, /blocked_reason_code/,
  '发布 INSERT 未声明 blocked_reason_code');
assert.match(service, /blocked_dims/,
  '发布 INSERT 未声明 blocked_dims');
assert.match(service, /projectBlockedReasonsV2\(derivation\.verdict\.reasons\)/,
  '发布路径没有从真实七维首因同步投影');

db.close();
try { fs.unlinkSync(tempPath); } catch (_) { /* best effort */ }
app.quit();
console.log('TC65-R43-BLOCKED-CAUSE GREEN');
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
