import type Database from 'better-sqlite3';
import { AutomaticMappingDecisionService } from './automatic-mapping-decision-service';
import { readRawColumnPreview } from './historian-raw-layer';
import { getRebindJob, receiptBindingNow } from './historian-rebind-service';
import { taskImportHandoffService } from './task-import-handoff-service';
import { readLabRawColumns } from './lims-raw-layer';

export function receiptMappingScope(db: Database.Database, batchId: number): { process_code: string; profile_id: string; profile_version: number; current_mapping_revision: number } {
  const scope = db.prepare(`SELECT p.process_code,p.profile_id,p.version AS profile_version,p.current_mapping_revision
    FROM historian_import_mapping_receipts r JOIN source_profiles p ON p.profile_id=r.profile_id AND p.version=r.profile_version
    WHERE r.batch_id=?`).get(batchId) as { process_code: string; profile_id: string; profile_version: number; current_mapping_revision: number } | undefined;
  if (!scope) throw new Error('这份回执没有可修改的来源对应');
  return scope;
}

export function receiptColumnMappings(db: Database.Database, batchId: number) {
  const scope = receiptMappingScope(db, batchId);
  const current = receiptBindingNow(db, batchId);
  let tags = db.prepare(`SELECT raw_tag,raw_tag_normalized,MIN(column_index) AS column_index FROM historian_raw_blocks
    WHERE batch_id=? GROUP BY raw_tag,raw_tag_normalized ORDER BY column_index`).all(batchId) as Array<{ raw_tag: string; raw_tag_normalized: string; column_index: number }>;
  if (!tags.length) tags = readLabRawColumns(db, batchId);
  const columns = tags.map(tag => {
    const entry = current?.binding.byTag.get(tag.raw_tag_normalized);
    const field = entry ? db.prepare('SELECT field_name,unit FROM field_dictionary WHERE field_code=?').get(entry.field_code) as { field_name: string; unit: string | null } | undefined : null;
    return { raw_tag: tag.raw_tag, field_name: field?.field_name ?? null, field_unit: field?.unit ?? null,
      disposition: entry ? 'MAPPED' : current?.binding.ignored.has(tag.raw_tag_normalized) ? 'IGNORED' : 'DEFERRED' };
  });
  const jobs = db.prepare(`SELECT job_id FROM historian_rebind_jobs WHERE profile_id=? AND profile_version=? ORDER BY created_at DESC,rowid DESC LIMIT 5`)
    .all(scope.profile_id, scope.profile_version) as Array<{ job_id: string }>;
  return { ...scope, applied_mapping_revision: current?.mappingRevision ?? null, columns, jobs: jobs.map(row => getRebindJob(db, row.job_id)) };
}

/** 只解码该列首块的候选样例；候选内容与排序仍由更正服务在提交时重新计算。 */
export function receiptColumnCandidates(db: Database.Database, batchId: number, rawTag: string) {
  const scope = receiptMappingScope(db, batchId);
  const { mixed_units, ...column } = readRawColumnPreview(db, batchId, rawTag, { allowMixedUnits: true });
  if (mixed_units) return { ...scope, decision: { raw_tag: column.raw_tag, candidates: [], allow_skip_only: true } };
  return { ...scope, decision: new AutomaticMappingDecisionService(db).changeCandidates(column, scope.process_code) };
}

export function taskBindingCorrections(db: Database.Database, taskId: number) {
  const rows = db.prepare(`SELECT c.*,j.profile_id,j.profile_version,j.status AS job_status,j.error AS job_error FROM task_binding_corrections c
    JOIN historian_rebind_jobs j ON j.job_id=c.job_id WHERE c.task_id=? ORDER BY c.id DESC`).all(taskId) as Array<{
      id: number; task_id: number; batch_id: number; job_id: string; profile_id: string; profile_version: number; field_codes_json: string; job_status: string; job_error: string | null; reanalysis_task_id: number | null;
    }>;
  return rows.map(row => {
    const latest = db.prepare(`SELECT status,error FROM historian_rebind_jobs j WHERE profile_id=? AND profile_version=?
      AND EXISTS(SELECT 1 FROM json_each(j.receipts_json) WHERE value=?) ORDER BY created_at DESC,rowid DESC LIMIT 1`)
      .get(row.profile_id, row.profile_version, row.batch_id) as { status: string; error: string | null } | undefined;
    return { ...row, job_status: latest?.status ?? row.job_status, job_error: latest?.error ?? row.job_error };
  });
}

export function rebindJobDetails(db: Database.Database, jobId: string) {
  const job = getRebindJob(db, jobId);
  if (!job) throw new Error('数据更新作业不存在');
  const tasks = db.prepare(`SELECT DISTINCT t.id,t.task_name FROM task_binding_corrections c JOIN analysis_tasks t ON t.id=c.task_id WHERE c.job_id=? ORDER BY t.id`)
    .all(jobId) as Array<{ id: number; task_name: string }>;
  const models = (db.prepare(`SELECT r.id,r.status,run.dataset_snapshot_json FROM ml_model_registry r
    JOIN model_training_runs run ON run.training_run_id=r.training_run_id
    JOIN source_profiles p ON p.process_code=run.process_code WHERE p.profile_id=? AND p.version=?`).all(job.profile_id, job.profile_version) as Array<{ id: number; status: string; dataset_snapshot_json: string }>)
    .filter(row => {
      const data = JSON.parse(row.dataset_snapshot_json) as { facts?: { import_receipt_ids?: number[] } };
      return data.facts?.import_receipt_ids?.some(id => job.receipts.includes(id));
    }).map(({ id, status }) => ({ id, status }));
  return { ...job, affected_tasks: tasks, affected_models: models };
}

export function reanalyseBindingCorrection(db: Database.Database, correctionId: number, actor: { user_id: number; name: string }) {
  const correction = db.prepare(`SELECT c.*,j.status,p.process_code FROM task_binding_corrections c JOIN historian_rebind_jobs j ON j.job_id=c.job_id
    JOIN source_profiles p ON p.profile_id=j.profile_id AND p.version=j.profile_version WHERE c.id=?`).get(correctionId) as {
      task_id: number; batch_id: number; job_id: string; status: string; process_code: string;
    } | undefined;
  if (!correction || correction.status !== 'DONE') throw new Error('对应数据尚未更新完成，请稍后再重新分析');
  const latest = taskBindingCorrections(db, correction.task_id).find(row => row.batch_id === correction.batch_id);
  if (latest?.id !== correctionId) throw new Error('对应关系又有更正，请刷新任务后使用最新数据');
  if (latest.job_status !== 'DONE') throw new Error('对应数据尚未更新完成，请稍后再重新分析');
  return db.transaction(() => {
    const result = taskImportHandoffService.handoff({ batch_id: correction.batch_id, process_code: correction.process_code,
      mode: 'create', analysis_purpose: '用更正后的数据重新分析', actor, correction_id: correctionId });
    db.prepare(`UPDATE task_binding_corrections SET reanalysis_task_id=?,acknowledged_at=?,acknowledged_by=? WHERE id=?`)
      .run(result.task_id, new Date().toISOString(), actor.name, correctionId);
    return result;
  })();
}
