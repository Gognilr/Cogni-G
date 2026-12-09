/** R59: durable proposals are not mapping revisions. Operational writes happen only after approval. */
import type Database from 'better-sqlite3';
import { MigrationError, type VersionedMigration } from './types';

export function installMappingChangeProposals(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS mapping_change_proposals (
    proposal_id TEXT PRIMARY KEY NOT NULL,
    request_id TEXT NOT NULL,
    entry TEXT NOT NULL CHECK(entry IN ('STUDIO','EXCEPTION','RECEIPT')),
    profile_id TEXT NOT NULL, profile_version INTEGER NOT NULL CHECK(profile_version>0),
    process_code TEXT NOT NULL, base_revision INTEGER NOT NULL CHECK(base_revision>=0),
    proposer_id INTEGER NOT NULL, proposer_name TEXT NOT NULL,
    draft_json TEXT NOT NULL CHECK(json_valid(draft_json)),
    fields_json TEXT NOT NULL CHECK(json_valid(fields_json)),
    preview_hash TEXT NOT NULL CHECK(length(preview_hash)=64),
    reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING'
      CHECK(status IN ('PENDING','APPROVED','REJECTED','WITHDRAWN')),
    created_at TEXT NOT NULL, decided_at TEXT, decider_id INTEGER, decider_name TEXT,
    decision_reason TEXT, authority_json TEXT CHECK(authority_json IS NULL OR json_valid(authority_json)),
    mapping_revision INTEGER, rebind_job_id TEXT,
    UNIQUE(proposer_id,request_id),
    CHECK((status='PENDING' AND decided_at IS NULL AND decider_id IS NULL) OR
          (status<>'PENDING' AND decided_at IS NOT NULL AND decider_id IS NOT NULL)),
    CHECK((status='APPROVED' AND mapping_revision IS NOT NULL) OR
          (status<>'APPROVED' AND mapping_revision IS NULL AND rebind_job_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_mapping_change_worklist ON mapping_change_proposals(status,created_at);
  CREATE INDEX IF NOT EXISTS idx_mapping_change_profile ON mapping_change_proposals(profile_id,profile_version);
  CREATE TRIGGER IF NOT EXISTS mapping_change_proposal_terminal BEFORE UPDATE ON mapping_change_proposals
    WHEN OLD.status<>'PENDING' BEGIN SELECT RAISE(ABORT,'R59_TERMINAL'); END;
  CREATE TRIGGER IF NOT EXISTS mapping_change_proposal_content BEFORE UPDATE OF
    proposal_id,request_id,entry,profile_id,profile_version,process_code,base_revision,
    proposer_id,proposer_name,draft_json,fields_json,preview_hash,reason,created_at ON mapping_change_proposals
    BEGIN SELECT RAISE(ABORT,'R59_IMMUTABLE_PROPOSAL'); END;`);
  verifyV123MappingChange(db);
}
export function verifyV123MappingChange(db:Database.Database):void {
  for(const [type,name] of [['index','idx_mapping_change_profile'],['index','idx_mapping_change_worklist'],['trigger','mapping_change_proposal_terminal'],['trigger','mapping_change_proposal_content']]){
    if(!db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=? AND tbl_name=?').get(type,name,'mapping_change_proposals'))throw new MigrationError('v123: missing '+name);
  }
  const cols=db.prepare('PRAGMA table_info(mapping_change_proposals)').all() as Array<{name:string}>;
  if (!['preview_hash','draft_json','fields_json','authority_json','rebind_job_id','decider_id'].every(k=>cols.some(c=>c.name===k))) {
    throw new MigrationError('v123: incomplete mapping change proposal schema');
  }
}
export const migration: VersionedMigration={version:123,label:'R59 统一映射变更提议、授权与作业追溯',statements:[],run:installMappingChangeProposals};
// Explicit offline downgrade only; archive proposal/audit evidence before dropping this table.
export const V123_REVERSE_SQL='DROP TABLE IF EXISTS mapping_change_proposals;';
