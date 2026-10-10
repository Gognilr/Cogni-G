// 出包前净化（仅作用于 seed-db 副本，负责人 2026-10-10 授权）：
// 去掉生成时写入的运行模式档案与初始化审计，并按产品同一哈希函数重封其后的审计链，复验链完整。
const crypto = require('crypto');
const D = require('E:/GitHub/Cogni-G/node_modules/better-sqlite3');
const p = process.argv[2];
const db = new D(p);
const GEN = crypto.createHash('sha256').update('GENESIS_COGNI_G_AUDIT_CHAIN_V1').digest('hex');
const hash = (prev, r) => crypto.createHash('sha256').update([
  prev, String(r.id), r.action_code, r.action_target_type, String(r.action_target_id),
  r.action_target_uuid ?? '', r.operator_name, r.detail_json ?? '', r.created_at].join('|')).digest('hex');
const trg = db.prepare("select name,sql from sqlite_master where type='trigger' and tbl_name='audit_logs'").all();
const out = { triggers_found: trg.map(t => t.name) };
db.exec('BEGIN');
for (const t of trg) db.exec('DROP TRIGGER ' + t.name);
out.profile_rows_deleted = db.prepare('delete from system_runtime_profiles').run().changes;
out.stale_audit_ids = db.prepare("select id from audit_logs where action_code in ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') order by id").all().map(r => r.id);
db.prepare("delete from audit_logs where action_code in ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED')").run();
let prev = GEN; let rechained = 0; let first = null;
const upd = db.prepare('update audit_logs set prev_hash=?,entry_hash=? where id=?');
for (const r of db.prepare('select * from audit_logs order by id').all()) {
  const eh = hash(prev, r);
  if (r.prev_hash !== prev || r.entry_hash !== eh) { if (first === null) first = r.id; rechained++; upd.run(prev, eh, r.id); }
  prev = eh;
}
out.first_rechained_id = first; out.rechained_rows = rechained;
for (const t of trg) db.exec(t.sql);
db.exec('COMMIT');
prev = GEN; let ok = true; let n = 0;
for (const r of db.prepare('select * from audit_logs order by id').iterate()) {
  if (r.prev_hash !== prev || r.entry_hash !== hash(prev, r)) { ok = false; out.broken_at = r.id; break; }
  prev = r.entry_hash; n++;
}
out.chain_ok = ok; out.chain_rows = n;
out.triggers_restored = db.prepare("select count(*) n from sqlite_master where type='trigger' and tbl_name='audit_logs'").get().n;
db.pragma('wal_checkpoint(TRUNCATE)');
out.quick_check = db.pragma('quick_check', { simple: true });
out.user_version = db.pragma('user_version', { simple: true });
db.close();
console.log(JSON.stringify(out, null, 1));
