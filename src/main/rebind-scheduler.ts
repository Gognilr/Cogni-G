/**
 * V6.9 I3b：改对应 / 撤销 / 补确认后排出的重算作业在主进程里异步跑完；应用启动时续跑上次没跑完的。
 * 作业本身的失败落在 historian_rebind_jobs（status=FAILED + error），这里只记调度层的异常。
 */
import { getDatabase } from './database';
import { historianImportService } from '../services/historian-import-service';
import { mlEngineOrchestrator } from '../services/ml-engine-orchestrator';
import { makeLogger } from './logger';
import { scheduleRebindJobs } from '../services/historian-rebind-service';

const log = makeLogger('Rebind');

export function kickRebindJobs(): void {
  scheduleRebindJobs(getDatabase, error => log.error(`重算作业调度失败：${error.message}`), job => {
    const db = getDatabase();
    for (const batchId of job.progress.done) {
      try { historianImportService.runImportQualityAssessment(batchId, '对应更正重算'); }
      catch (error) { log.error(`回执 #${batchId} 更正后的质量评估失败：${(error as Error).message}`); }
    }
    const profile = db.prepare('SELECT process_code FROM source_profiles WHERE profile_id=? AND version=?').get(job.profile_id, job.profile_version) as { process_code: string } | undefined;
    if (profile) mlEngineOrchestrator.nudge(profile.process_code, 'historian_import');
  });
}
