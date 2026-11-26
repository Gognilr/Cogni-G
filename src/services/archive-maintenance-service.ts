import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/Archive');
/**
 * P2-T10 SQLite 冷热分离维护服务
 *
 * 职责（由 app.whenReady 启动后每 4 小时触发一次）：
 *   1. 归档 90 天前的审计日志（audit_logs → archive.db archived_audit_logs）
 *   2. WAL 文件超 100MB 时自动执行 TRUNCATE checkpoint
 *   3. 每周检测主库碎片率，超 20% 时执行 VACUUM
 */

import fs from 'fs';
import { getDatabase, getDatabasePath, getArchiveDatabase, getArchiveDatabasePath, latestAuditArchiveAnchor } from '../main/database';
import { isIdle } from '../main/activity-monitor';

type AuditLogRow = {
  id: number;
  action_code: string;
  action_target_type: string;
  action_target_id: number;
  action_target_uuid: string | null;
  operator_name: string;
  detail_json: string | null;
  created_at: string;
  prev_hash: string | null;
  entry_hash: string | null;
};

export class ArchiveMaintenanceService {
  /** 记录上次 VACUUM 的周数（防止同一周重复执行）*/
  private lastVacuumWeek = -1;

  /**
   * 归档 90 天前的审计日志到 archive.db。
   * 先持久化归档副本与锚点，再从主库删除。中断后只接受逐列一致的已有副本。
   * 每次最多处理 5000 条，避免单次事务过大。
   *
   * ⚠ 归档会把审计行**从主库删除**。任何"业务状态只写审计表、只读主库"的模块都会在
   * 90 天后静默失效——这正是 V6.3 O-4 暴露的缺陷：决策流水线的运行状态与幂等台账曾只
   * 存在于此，归档后 `SUPERSEDE_REQUIRED` 保护连同历史 run 一起消失。修法是把状态迁到
   * 独立的追加式表（`decision_pipeline_run_events`，v83），而不是给归档开豁免口子——
   * 一开豁免，哈希链的连续前缀语义就没了。
   * 新增功能若要把状态写进 `audit_logs`，必须同时在别处保存一份不参与归档的权威状态。
   */
  archiveOldAuditLogs(): { archived: number } {
    const mainDb = getDatabase();
    const archDb = getArchiveDatabase();
    const latest = latestAuditArchiveAnchor(mainDb);
    if (latest) {
      const tail = archDb.prepare('SELECT entry_hash FROM archived_audit_logs WHERE id=?')
        .get(latest.archive_last_id) as { entry_hash: string | null } | undefined;
      if (!tail || tail.entry_hash !== latest.archive_last_hash) {
        throw new Error('归档库与主库归档锚点不一致，已保留主库审计记录');
      }
    }

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 90);
    const cutoffStr = cutoffDate.toISOString();

    // 哈希链按 id 构造，归档只能搬迁连续的历史前缀；不能按 created_at 任意挑行。
    // 首条未到期记录之后的“补写旧时间”行留在主库，等待前缀整体满足条件后再处理。
    const oldLogs = mainDb.prepare(`
      SELECT * FROM audit_logs
       WHERE id < COALESCE((SELECT MIN(id) FROM audit_logs WHERE created_at >= ?), 9223372036854775807)
         AND created_at < ?
       ORDER BY id ASC LIMIT 5000
    `).all(cutoffStr, cutoffStr) as AuditLogRow[];

    if (oldLogs.length === 0) return { archived: 0 };

    const now = new Date().toISOString();

    const first = oldLogs[0];
    const last = oldLogs[oldLogs.length - 1];
    const archivedById = archDb.prepare('SELECT id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash FROM archived_audit_logs WHERE id=?');
    const next = mainDb.prepare('SELECT id, prev_hash FROM audit_logs WHERE id > ? ORDER BY id ASC LIMIT 1')
      .get(last.id) as { id: number; prev_hash: string | null } | undefined;
    if (last.entry_hash && next?.prev_hash && next.prev_hash !== last.entry_hash) {
      throw new Error('待归档审计记录与主库下一条记录的链哈希不一致');
    }
    // ── 写入归档库（事务，逐行判断上次是否已落盘） ──
    const insertStmt = archDb.prepare(`
      INSERT INTO archived_audit_logs
        (id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash, archived_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = archDb.transaction((rows: AuditLogRow[]) => {
      for (const row of rows) {
        const archived = archivedById.get(row.id) as AuditLogRow | undefined;
        if (archived) {
          if ((Object.keys(archived) as Array<keyof AuditLogRow>).some(key => archived[key] !== row[key])) {
            throw new Error('归档重叠记录内容不一致，已保留主库审计记录');
          }
          continue;
        }
        insertStmt.run(
          row.id, row.action_code, row.action_target_type, row.action_target_id, row.action_target_uuid,
          row.operator_name, row.detail_json, row.created_at, row.prev_hash, row.entry_hash, now,
        );
      }
      archDb.prepare('INSERT OR IGNORE INTO audit_archive_anchors (archive_first_id, archive_last_id, archive_last_hash) VALUES (?, ?, ?)')
        .run(first.id, last.id, last.entry_hash);
      const mirror = archDb.prepare('SELECT archive_first_id, archive_last_hash FROM audit_archive_anchors WHERE archive_last_id=?')
        .get(last.id) as { archive_first_id: number; archive_last_hash: string | null };
      if (mirror.archive_first_id !== first.id || mirror.archive_last_hash !== last.entry_hash) {
        throw new Error('两库待交接的审计锚点不一致');
      }
    });
    insertMany(oldLogs);

    // 写入跨库锚点后才删除主库行；锚点写失败时主库保持不动。
    mainDb.transaction(() => {
      mainDb.prepare(`INSERT INTO audit_archive_anchors (archive_first_id, archive_last_id, archive_last_hash, main_first_id, main_first_prev_hash)
        VALUES (?, ?, ?, ?, ?)`).run(first.id, last.id, last.entry_hash, next?.id ?? null, next?.prev_hash ?? null);
      mainDb.prepare('DELETE FROM audit_logs WHERE id <= ?').run(last.id);
    })();

    return { archived: oldLogs.length };
  }

  /**
   * WAL 文件大小检测：超过 100MB 时强制 TRUNCATE checkpoint。
   * TRUNCATE 会将检查点完成后的 WAL 截断为零字节，释放磁盘空间。
   */
  checkWalSize(): void {
    const dbPath = getDatabasePath();
    const walPath = `${dbPath}-wal`;
    if (!fs.existsSync(walPath)) return;

    try {
      const stat = fs.statSync(walPath);
      if (stat.size > 100 * 1024 * 1024) { // 100MB
        // P1：TRUNCATE checkpoint 可能较重（大 WAL），仅在空闲期执行，避免冻结会话
        if (!isIdle()) {
          log.info(`[Archive] WAL ${Math.round(stat.size / 1024 / 1024)} MB 超阈值，但应用活跃中，延后 TRUNCATE 至空闲`);
          return;
        }
        const mainDb = getDatabase();
        mainDb.pragma('wal_checkpoint(TRUNCATE)');
        log.info(`[Archive] WAL checkpoint TRUNCATE 完成（WAL 大小 ${Math.round(stat.size / 1024 / 1024)} MB）`);
      }
    } catch (e) {
      log.warn(`[Archive] WAL 大小检测失败:: ${e}`);
    }
  }

  /**
   * 碎片检测：每周最多执行一次。
   * freelist_count / page_count > 0.20（碎片率 > 20%）时执行 VACUUM。
   * SQLite VACUUM 会重写整个数据库文件以消除碎片，期间会短暂锁表。
   */
  checkAndVacuumIfNeeded(): void {
    // 计算当前周序号（防止同周重复 VACUUM）
    const weekNumber = Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
    if (weekNumber === this.lastVacuumWeek) return;

    // P1：VACUUM 重写整库、阻塞主线程数秒，仅在空闲期执行；活跃中则跳过本次，
    // 留待空闲扫描（lastVacuumWeek 不更新，下次空闲会重试）——避免会话中途冻结 UI。
    if (!isIdle()) return;

    const mainDb = getDatabase();
    try {
      const pageCount = (mainDb.pragma('page_count') as Array<{ page_count: number }>)[0]?.page_count ?? 0;
      const freelistCount = (mainDb.pragma('freelist_count') as Array<{ freelist_count: number }>)[0]?.freelist_count ?? 0;
      if (pageCount > 0) {
        const fragmentationRatio = freelistCount / pageCount;
        if (fragmentationRatio > 0.20) {
          mainDb.exec('VACUUM');
          this.lastVacuumWeek = weekNumber;
          log.info(`[Archive] VACUUM 完成（碎片率 ${Math.round(fragmentationRatio * 100)}%）`);
        }
      }
    } catch (e) {
      log.warn(`[Archive] 碎片检测/VACUUM 失败:: ${e}`);
    }
  }

  /**
   * Phase 5.5：将分析任务的六层 JSON 上下文快照归档到 archive.db。
   *
   * 执行策略：
   * - 遍历主库全部分析任务（含已归档状态）
   * - 使用 processRepository.getTaskDetail() 获取六层完整数据并序列化
   * - 写入 archive.db archived_context_snapshots（INSERT OR IGNORE 防重复）
   * - 返回归档数量
   */
  archiveContextSnapshots(): { archived: number; total: number } {
    const mainDb = getDatabase();
    const archDb = getArchiveDatabase();

    // 获取所有任务（仅取必要字段，以控制内存）
    const tasks = mainDb.prepare(
      `SELECT id, task_code, task_name FROM analysis_tasks ORDER BY id ASC`,
    ).all() as Array<{ id: number; task_code: string; task_name: string }>;

    if (tasks.length === 0) return { archived: 0, total: 0 };

    const now = new Date().toISOString();
    const insertStmt = archDb.prepare(`
      INSERT OR IGNORE INTO archived_context_snapshots (task_id, task_code, task_name, snapshot_json, archived_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    let archived = 0;
    const { processRepository } = require('../repositories/process-repository') as typeof import('../repositories/process-repository');

    const insertMany = archDb.transaction((rows: typeof tasks) => {
      for (const task of rows) {
        try {
          const detail = processRepository.getTaskDetail(task.id);
          if (!detail) continue;
          const snapshotJson = JSON.stringify(detail);
          insertStmt.run(task.id, task.task_code, task.task_name, snapshotJson, now);
          archived++;
        } catch { /* 单个任务序列化失败跳过，不影响其他任务 */ }
      }
    });

    insertMany(tasks);
    return { archived, total: tasks.length };
  }

  /**
   * P2-T10 只读运维状态：供系统设置页展示 SQLite 冷热分离当前状态。
   * 不触发任何写操作，仅采集文件大小、归档计数与碎片率指标。
   */
  getMaintenanceStatus(): {
    mainDbSizeMB: number;
    walSizeMB: number;
    archiveDbSizeMB: number;
    archivedAuditLogs: number;
    archivedContextSnapshots: number;
    fragmentationPercent: number;
    lastVacuumWeek: number;
    archiveCutoffDays: number;
  } {
    const fileSizeMB = (p: string): number => {
      try {
        return fs.existsSync(p) ? Math.round((fs.statSync(p).size / 1024 / 1024) * 100) / 100 : 0;
      } catch {
        return 0;
      }
    };

    const dbPath = getDatabasePath();
    const archPath = getArchiveDatabasePath();

    let archivedAuditLogs = 0;
    let archivedContextSnapshots = 0;
    try {
      const archDb = getArchiveDatabase();
      archivedAuditLogs =
        (archDb.prepare('SELECT COUNT(*) AS c FROM archived_audit_logs').get() as { c: number })?.c ?? 0;
      archivedContextSnapshots =
        (archDb.prepare('SELECT COUNT(*) AS c FROM archived_context_snapshots').get() as { c: number })?.c ?? 0;
    } catch {
      /* 归档库表可能尚未建立，计数保持 0 */
    }

    let fragmentationPercent = 0;
    try {
      const mainDb = getDatabase();
      const pageCount = (mainDb.pragma('page_count') as Array<{ page_count: number }>)[0]?.page_count ?? 0;
      const freelistCount = (mainDb.pragma('freelist_count') as Array<{ freelist_count: number }>)[0]?.freelist_count ?? 0;
      if (pageCount > 0) {
        fragmentationPercent = Math.round((freelistCount / pageCount) * 1000) / 10;
      }
    } catch {
      /* 碎片率采集失败保持 0 */
    }

    return {
      mainDbSizeMB: fileSizeMB(dbPath),
      walSizeMB: fileSizeMB(`${dbPath}-wal`),
      archiveDbSizeMB: fileSizeMB(archPath),
      archivedAuditLogs,
      archivedContextSnapshots,
      fragmentationPercent,
      lastVacuumWeek: this.lastVacuumWeek,
      archiveCutoffDays: 90,
    };
  }

  /**
   * 执行全部维护任务（供 setInterval 调用）。
   * 每个任务均有独立的 try/catch，互不影响。
   */
  runMaintenance(): void {
    // 1. 归档旧日志
    try {
      const result = this.archiveOldAuditLogs();
      if (result.archived > 0) {
        log.info(`[Archive] 已归档 ${result.archived} 条审计日志（>90天）→ archive.db`);
      }
    } catch (e) {
      log.warn(`[Archive] 日志归档失败:: ${e}`);
    }

    // 2. WAL 检测
    try {
      this.checkWalSize();
    } catch (e) {
      log.warn(`[Archive] WAL 检测失败:: ${e}`);
    }

    // 3. 碎片/VACUUM（内部已按空闲门控）
    try {
      this.checkAndVacuumIfNeeded();
    } catch (e) {
      log.warn(`[Archive] 碎片检测失败:: ${e}`);
    }
  }

  /**
   * P1：仅执行"重维护"（WAL TRUNCATE / VACUUM，均内部按空闲门控）。
   * 供 bootstrap 的高频空闲扫描调用——使重维护在用户离开后约一个扫描周期内完成，
   * 而非苦等下一个 4 小时维护节拍。不含审计归档（那是轻量、按 4h 节拍即可）。
   */
  runHeavyMaintenanceIfIdle(): void {
    try { this.checkWalSize(); } catch (e) { log.warn(`[Archive] 空闲 WAL 维护失败:: ${e}`); }
    try { this.checkAndVacuumIfNeeded(); } catch (e) { log.warn(`[Archive] 空闲 VACUUM 失败:: ${e}`); }
  }
}

export const archiveMaintenanceService = new ArchiveMaintenanceService();

/** 维护间隔：每 4 小时执行一次 */
export const MAINTENANCE_INTERVAL_MS = 4 * 60 * 60 * 1000;
