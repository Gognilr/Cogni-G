import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/service');
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import { app, dialog, BrowserWindow } from 'electron';
import { getDatabasePath, getDatabase, closeDatabase, initDatabase, getArchiveDatabasePath, getArchiveDatabase, closeArchiveDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { AuditActionCode } from '../shared/enums';
import { decryptLocalSecret, encryptLocalSecret } from './local-secret-protection';

/** H7：ML models 目录路径（开发模式 dist/services/../../ml/models = ml/models） */
function getMlModelsDirPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'ml', 'models');
  }
  return path.join(__dirname, '..', '..', 'ml', 'models');
}

// 统一备份密码存储键（OS keystore 或本机 AES-GCM envelope 后存入 app_settings）
const BACKUP_PASSWORD_SETTING_KEY = 'backup_password_enc';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;
const SALT_LENGTH = 32;
const PBKDF2_ITERATIONS = 600000;
const PBKDF2_DIGEST = 'sha512';
const BACKUP_FILE_EXTENSION = '.cdbenc';
const BACKUP_MAGIC = Buffer.from('CDBKP01');
const BACKUP_VERSION = 1;
const MAX_HEADER_LENGTH = 8192;          // 备份头部最大 8 KB
const MAX_DB_SIZE = 4 * 1024 * 1024 * 1024; // 原始 DB 最大 4 GB
const MAX_BACKUP_FILE_SIZE = MAX_DB_SIZE + MAX_HEADER_LENGTH + 64; // 备份文件上限

function getAppVersion(): string {
  try { return app.getVersion(); } catch { return '0.0.0'; }
}

interface BackupHeader {
  magic: Buffer;
  version: number;
  salt: Buffer;
  iv: Buffer;
  authTag: Buffer;
  originalFileName: string;
  originalFileSize: number;
  dbChecksum: string;
  createdAt: string;
  appVersion: string;
}

interface BackupVerifyResult {
  valid: boolean;
  header: {
    originalFileName: string;
    originalFileSize: number;
    dbChecksum: string;
    createdAt: string;
    appVersion: string;
  } | null;
  error: string | null;
}

type RestoreAssetKey = 'main' | 'archive' | 'ml_assets';
interface RestoreAssetStatus {
  required: true;
  prepared: boolean;
  swapped: boolean;
  rolledBack: boolean;
  error?: string;
}
type RestoreResult = {
  success: boolean;
  error?: string;
  assets: Record<RestoreAssetKey, RestoreAssetStatus>;
};

export class BackupService {
  private deriveKey(password: string, salt: Buffer): Buffer {
    return crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, KEY_LENGTH, PBKDF2_DIGEST);
  }

  /**
   * W4-2：用 better-sqlite3 在线备份 API（db.backup）取得活库的原子一致快照。
   * WAL 模式下直接 fs 读主库文件会丢失未检查点的 -wal 数据且非原子（撕裂快照）。
   * 快照落临时文件，读入内存后立即删除。
   */
  private async snapshotDatabase(): Promise<{ fileName: string; size: number; checksum: string; buffer: Buffer }> {
    const dbPath = getDatabasePath();
    const fileName = path.basename(dbPath);
    const tmpPath = path.join(
      app.getPath('temp'),
      `cdb-snapshot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`
    );
    try {
      await getDatabase().backup(tmpPath);
      const buffer = fs.readFileSync(tmpPath);
      const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
      return { fileName, size: buffer.length, checksum, buffer };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* 临时快照清理失败不阻断 */ }
    }
  }

  /** 归档库与主库独立连接，需作为同一备份集的配对文件单独快照。 */
  private async snapshotArchiveDatabase(): Promise<{ fileName: string; size: number; checksum: string; buffer: Buffer }> {
    const dbPath = getArchiveDatabasePath();
    const fileName = path.basename(dbPath);
    const tmpPath = path.join(app.getPath('temp'), `cdb-archive-snapshot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
    try {
      await getArchiveDatabase().backup(tmpPath);
      const buffer = fs.readFileSync(tmpPath);
      return { fileName, size: buffer.length, checksum: crypto.createHash('sha256').update(buffer).digest('hex'), buffer };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* 临时快照清理失败不阻断 */ }
    }
  }

  private writeEncryptedDatabaseBuffer(targetFilePath: string, password: string, snapshot: { fileName: string; size: number; checksum: string; buffer: Buffer }): void {
    const salt = crypto.randomBytes(SALT_LENGTH);
    const iv = crypto.randomBytes(IV_LENGTH);
    const key = this.deriveKey(password, salt);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    const encrypted = Buffer.concat([cipher.update(snapshot.buffer), cipher.final()]);
    const header: BackupHeader = {
      magic: BACKUP_MAGIC, version: BACKUP_VERSION, salt, iv, authTag: cipher.getAuthTag(),
      originalFileName: snapshot.fileName, originalFileSize: snapshot.size, dbChecksum: snapshot.checksum,
      createdAt: new Date().toISOString(), appVersion: getAppVersion(),
    };
    const headerBuffer = this.serializeHeader(header);
    const headerLengthBuffer = Buffer.alloc(4);
    headerLengthBuffer.writeUInt32BE(headerBuffer.length, 0);
    fs.writeFileSync(targetFilePath, Buffer.concat([headerLengthBuffer, headerBuffer, encrypted]));
  }

  async createBackup(password: string, operatorName: string): Promise<{ success: boolean; filePath?: string; error?: string }> {
    if (!password || password.length < 8) {
      return { success: false, error: '备份密码长度必须至少8位字符' };
    }

    const hasUpperCase = /[A-Z]/.test(password);
    const hasLowerCase = /[a-z]/.test(password);
    const hasDigit = /\d/.test(password);
    if (!hasUpperCase || !hasLowerCase || !hasDigit) {
      return { success: false, error: '备份密码必须包含大写字母、小写字母和数字' };
    }

    try {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) {
        return { success: false, error: '无法获取活动窗口' };
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const defaultName = `chemical-decision-backup-${timestamp}${BACKUP_FILE_EXTENSION}`;

      const result = await dialog.showSaveDialog(win, {
        title: '创建加密备份',
        defaultPath: defaultName,
        filters: [
          { name: '加密备份文件', extensions: ['cdbenc'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });

      if (result.canceled || !result.filePath) {
        return { success: false, error: '用户取消了备份操作' };
      }

      await this.writeEncryptedBackup(result.filePath, password, operatorName);
      return { success: true, filePath: result.filePath };
    } catch (err) {
      return { success: false, error: `备份失败: ${(err as Error).message}` };
    }
  }

  /**
   * 问题#16：将当前数据库加密写入指定文件（无对话框），供交互式备份与自动备份共用。
   */
  private async writeEncryptedBackup(targetFilePath: string, password: string, operatorName: string): Promise<void> {
    const { fileName, size, checksum, buffer: dbBuffer } = await this.snapshotDatabase();

    this.writeEncryptedDatabaseBuffer(targetFilePath, password, { fileName, size, checksum, buffer: dbBuffer });

    // 归档库同样包含审计与上下文冷数据，不能只备份主库。
    const archiveBackupPath = targetFilePath.replace(/\.cdbenc$/, '.archive.cdbenc');
    this.writeEncryptedDatabaseBuffer(archiveBackupPath, password, await this.snapshotArchiveDatabase());

    // F6：ML 资产也是同一恢复集成员。即使当前为空也写入空 manifest，不能静默缺件。
    this.createMlAssetsBackup(targetFilePath, password);

    auditRepository.writeAuditLog({
      action_code: AuditActionCode.DATABASE_BACKUP_CREATED,
      action_target_type: 'system',
      action_target_id: 0,
      operator_name: operatorName,
      detail_json: JSON.stringify({
        event: 'database_backup_created',
        backup_file: path.basename(targetFilePath),
        original_file: fileName,
        original_size: size,
        checksum: checksum,
        algorithm: ALGORITHM,
        pbkdf2_iterations: PBKDF2_ITERATIONS,
        archive_backup_file: path.basename(archiveBackupPath),
      }),
    });
  }

  // ── 统一备份密码（OS keystore / AES-GCM envelope，创建/恢复/自动备份共用）──────────

  /** 校验备份密码强度（≥8 位 + 大小写 + 数字），返回 null 表示通过，否则返回错误文案 */
  validatePasswordStrength(password: string): string | null {
    if (!password || password.length < 8) return '备份密码长度必须至少8位字符';
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
      return '备份密码必须包含大写字母、小写字母和数字';
    }
    return null;
  }

  /** 设置统一备份密码；绝不将 Base64 或明文当作加密写入 app_settings。 */
  setStoredPassword(password: string): { success: boolean; error?: string } {
    const err = this.validatePasswordStrength(password);
    if (err) return { success: false, error: err };
    try {
      const stored = encryptLocalSecret(password, 'backup-password');
      settingsRepository.set(BACKUP_PASSWORD_SETTING_KEY, stored.value);
      auditRepository.writeAuditLog({
        action_code: 'BACKUP_PASSWORD_SET',
        action_target_type: 'system', action_target_id: 0, operator_name: '操作员',
        detail_json: JSON.stringify({ event: 'backup_password_set', storage_mode: stored.mode }),
      });
      return { success: true };
    } catch (e) {
      return { success: false, error: '保存备份密码失败：' + (e as Error).message };
    }
  }

  /**
   * 读取已存储的统一备份密码。历史 plain: 只在成功迁移为受保护格式后返回，
   * 迁移/审计失败时拒绝继续使用，避免自动备份永久依赖可逆明文记录。
   */
  getStoredPassword(): string | null {
    const stored = settingsRepository.get(BACKUP_PASSWORD_SETTING_KEY);
    if (!stored) return null;
    try {
      if (stored.startsWith('plain:')) {
        const legacy = Buffer.from(stored.slice(6), 'base64').toString('utf8');
        if (this.validatePasswordStrength(legacy)) throw new Error('历史备份密码格式无效');
        const migrated = encryptLocalSecret(legacy, 'backup-password');
        settingsRepository.set(BACKUP_PASSWORD_SETTING_KEY, migrated.value);
        auditRepository.writeAuditLog({
          action_code: 'BACKUP_PASSWORD_LEGACY_MIGRATED',
          action_target_type: 'system', action_target_id: 0, operator_name: '系统',
          detail_json: JSON.stringify({ event: 'backup_password_legacy_migrated', from: 'plain', to: migrated.mode }),
        });
        return legacy;
      }
      return decryptLocalSecret(stored, 'backup-password');
    } catch {
      return null;
    }
  }

  /** 是否已设置统一备份密码 */
  hasStoredPassword(): boolean {
    return !!settingsRepository.get(BACKUP_PASSWORD_SETTING_KEY);
  }

  /**
   * 问题#16：自动备份（无对话框）——读取已存储的统一备份密码，写入配置目录，并按保留数量清理旧快照。
   * 由 bootstrap 定时器调用。无密码 / 未启用时静默跳过。
   */
  async createAutoBackup(operatorName = '系统(自动备份)'): Promise<{ success: boolean; skipped?: boolean; filePath?: string; error?: string }> {
    try {
      const password = this.getStoredPassword();
      if (!password) return { success: false, skipped: true, error: '未设置统一备份密码，自动备份跳过' };

      const cfgDir = (settingsRepository.get('backup_path') || '').trim();
      const dir = cfgDir || path.join(app.getPath('desktop'), 'chemical-decision-backups');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const targetFile = path.join(dir, `auto-backup-${timestamp}${BACKUP_FILE_EXTENSION}`);
      await this.writeEncryptedBackup(targetFile, password, operatorName);

      // 保留数量清理：仅清理本目录下的 auto-backup-*.cdbenc，按修改时间保留最新 N 个
      const retention = Math.max(1, parseInt(settingsRepository.get('backup_retention_count') || '7', 10) || 7);
      try {
        const files = fs.readdirSync(dir)
          .filter((f) => f.startsWith('auto-backup-') && f.endsWith(BACKUP_FILE_EXTENSION))
          .map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
          .sort((a, b) => b.m - a.m);
        for (const old of files.slice(retention)) {
          try { fs.unlinkSync(path.join(dir, old.f)); } catch { /* 忽略单个删除失败 */ }
        }
      } catch { /* 清理失败不影响备份本体 */ }

      return { success: true, filePath: targetFile };
    } catch (err) {
      return { success: false, error: `自动备份失败: ${(err as Error).message}` };
    }
  }

  /** F6：所有资产均为恢复集的必需成员；任一失败均不可报告“部分成功”。 */
  private newRestoreAssets(): Record<RestoreAssetKey, RestoreAssetStatus> {
    return {
      main: { required: true, prepared: false, swapped: false, rolledBack: false },
      archive: { required: true, prepared: false, swapped: false, rolledBack: false },
      ml_assets: { required: true, prepared: false, swapped: false, rolledBack: false },
    };
  }

  private decryptBackupFile(filePath: string, password: string): { buffer: Buffer; header: BackupHeader } {
    const verify = this.verifyBackupIntegrity(filePath);
    if (!verify.valid) throw new Error(`备份文件完整性验证失败: ${verify.error}`);
    const raw = fs.readFileSync(filePath);
    const headerLength = raw.readUInt32BE(0);
    const header = this.deserializeHeader(raw.subarray(4, 4 + headerLength));
    const decipher = crypto.createDecipheriv(ALGORITHM, this.deriveKey(password, header.salt), header.iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(header.authTag);
    let decrypted: Buffer;
    try { decrypted = Buffer.concat([decipher.update(raw.subarray(4 + headerLength)), decipher.final()]); }
    catch { throw new Error('密码错误或备份文件已损坏，解密失败'); }
    if (crypto.createHash('sha256').update(decrypted).digest('hex') !== header.dbChecksum) {
      throw new Error('解密后数据校验失败，备份文件可能已损坏');
    }
    return { buffer: decrypted, header };
  }

  /** staging 期以独立只读连接验证，绝不触碰正在使用的正式库。 */
  private validateStagedSqlite(stagePath: string, label: string): void {
    const probe = new Database(stagePath, { readonly: true, fileMustExist: true });
    try {
      const integrity = probe.pragma('integrity_check', { simple: true }) as string;
      if (integrity !== 'ok') throw new Error(`${label} integrity_check=${integrity}`);
      const version = Number(probe.pragma('user_version', { simple: true }) || 0);
      if (!Number.isInteger(version) || version < 0) throw new Error(`${label} user_version 非法`);
    } finally { probe.close(); }
  }

  private prepareMlAssets(stageDir: string, backupPath: string, password: string): number {
    const mlbakPath = backupPath.replace(/\.cdbenc$/, '') + '.mlbak';
    if (!fs.existsSync(mlbakPath)) throw new Error('未找到对应的 ML 资产备份文件（.mlbak）；为避免部分恢复已拒绝执行');
    const { buffer: payload } = this.decryptBackupFile(mlbakPath, password);
    if (payload.length < 4) throw new Error('ML 资产备份内容不完整');
    const manifestLength = payload.readUInt32BE(0);
    if (manifestLength <= 0 || 4 + manifestLength > payload.length) throw new Error('ML 资产 manifest 长度非法');
    let manifest: { files: { relPath: string; size: number }[] };
    try { manifest = JSON.parse(payload.subarray(4, 4 + manifestLength).toString('utf8')); }
    catch { throw new Error('ML 资产 manifest 无法解析'); }
    if (!Array.isArray(manifest.files)) throw new Error('ML 资产 manifest 缺少 files');
    fs.mkdirSync(stageDir, { recursive: true });
    let offset = 4 + manifestLength;
    for (const f of manifest.files) {
      if (!f || typeof f.relPath !== 'string' || !Number.isSafeInteger(f.size) || f.size < 0) throw new Error('ML 资产 manifest 条目非法');
      const normalized = path.posix.normalize(f.relPath.replace(/\\/g, '/'));
      if (!normalized || normalized === '.' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) throw new Error(`ML 资产路径非法: ${f.relPath}`);
      if (offset + f.size > payload.length) throw new Error(`ML 资产内容截断: ${f.relPath}`);
      const target = path.join(stageDir, ...normalized.split('/'));
      if (!target.startsWith(stageDir + path.sep)) throw new Error(`ML 资产路径越界: ${f.relPath}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, payload.subarray(offset, offset + f.size));
      offset += f.size;
    }
    if (offset !== payload.length) throw new Error('ML 资产内容长度与 manifest 不一致');
    return manifest.files.length;
  }

  async restoreBackup(password: string, operatorName: string): Promise<RestoreResult> {
    const assets = this.newRestoreAssets();
    if (!password) {
      return { success: false, error: '请输入备份密码', assets };
    }

    try {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) {
        return { success: false, error: '无法获取活动窗口', assets };
      }

      const result = await dialog.showOpenDialog(win, {
        title: '选择加密备份文件',
        filters: [
          { name: '加密备份文件', extensions: ['cdbenc'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, error: '用户取消了恢复操作', assets };
      }

      const backupPath = result.filePaths[0];
      const dbPath = getDatabasePath();
      const archivePath = getArchiveDatabasePath();
      const token = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const mainStage = `${dbPath}.restore-stage-${token}`;
      const archiveStage = `${archivePath}.restore-stage-${token}`;
      const mlDir = getMlModelsDirPath();
      const mlStage = `${mlDir}.restore-stage-${token}`;
      const rollback: Record<RestoreAssetKey, string> = {
        main: `${dbPath}.restore-rollback-${token}`,
        archive: `${archivePath}.restore-rollback-${token}`,
        ml_assets: `${mlDir}.restore-rollback-${token}`,
      };
      const destinations: Record<RestoreAssetKey, string> = { main: dbPath, archive: archivePath, ml_assets: mlDir };
      const stages: Record<RestoreAssetKey, string> = { main: mainStage, archive: archiveStage, ml_assets: mlStage };
      const cleanupStage = () => { for (const p of Object.values(stages)) try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ } };
      const rollbackAll = () => {
        closeDatabase(); closeArchiveDatabase();
        for (const key of Object.keys(destinations) as RestoreAssetKey[]) {
          try {
            if (assets[key].swapped && fs.existsSync(destinations[key])) fs.rmSync(destinations[key], { recursive: key === 'ml_assets', force: true });
            if (fs.existsSync(rollback[key])) fs.renameSync(rollback[key], destinations[key]);
            assets[key].rolledBack = true;
          } catch (e) { assets[key].error = `回滚失败: ${(e as Error).message}`; }
        }
        try { initDatabase(dbPath); getArchiveDatabase(); } catch (e) { log.error(`[backup] F6 回滚后重连失败: ${e}`); }
      };

      try {
        const main = this.decryptBackupFile(backupPath, password);
        fs.writeFileSync(mainStage, main.buffer); this.validateStagedSqlite(mainStage, '主库 staging'); assets.main.prepared = true;
        const archiveBackupPath = backupPath.replace(/\.cdbenc$/, '.archive.cdbenc');
        if (!fs.existsSync(archiveBackupPath)) throw new Error('未找到对应的归档库备份文件；为避免部分恢复已拒绝执行');
        const archive = this.decryptBackupFile(archiveBackupPath, password);
        fs.writeFileSync(archiveStage, archive.buffer); this.validateStagedSqlite(archiveStage, '归档库 staging'); assets.archive.prepared = true;
        this.prepareMlAssets(mlStage, backupPath, password); assets.ml_assets.prepared = true;

        closeDatabase(); closeArchiveDatabase();
        for (const key of Object.keys(destinations) as RestoreAssetKey[]) {
          if (fs.existsSync(destinations[key])) fs.renameSync(destinations[key], rollback[key]);
          fs.renameSync(stages[key], destinations[key]);
          assets[key].swapped = true;
        }

        initDatabase(dbPath);
        const restoredIntegrity = getDatabase().pragma('integrity_check', { simple: true }) as string;
        const archiveIntegrity = getArchiveDatabase().pragma('integrity_check', { simple: true }) as string;
        if (restoredIntegrity !== 'ok' || archiveIntegrity !== 'ok') throw new Error(`恢复后完整性检查失败（主库=${restoredIntegrity}，归档库=${archiveIntegrity}）`);

        auditRepository.writeAuditLog({
        action_code: AuditActionCode.DATABASE_BACKUP_RESTORED,
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: operatorName,
        detail_json: JSON.stringify({
          event: 'database_backup_restored',
          backup_file: path.basename(backupPath),
          original_file: main.header.originalFileName,
          original_size: main.header.originalFileSize,
          checksum: main.header.dbChecksum,
          backup_created_at: main.header.createdAt,
        }),
        });
        for (const key of Object.keys(rollback) as RestoreAssetKey[]) try { fs.rmSync(rollback[key], { recursive: key === 'ml_assets', force: true }); } catch { /* 保留不影响已恢复资产 */ }
        return { success: true, assets };
      } catch (error) {
        const message = (error as Error).message;
        for (const key of Object.keys(assets) as RestoreAssetKey[]) if (!assets[key].prepared && !assets[key].error) assets[key].error = message;
        if ((Object.keys(assets) as RestoreAssetKey[]).some((key) => assets[key].swapped)) rollbackAll();
        cleanupStage();
        return { success: false, error: `恢复失败，已回滚整套资产: ${message}`, assets };
      }
    } catch (err) {
      return { success: false, error: `恢复失败: ${(err as Error).message}`, assets };
    }
  }

  // ── H7：ML 资产备份（与主 .cdbenc 同目录创建 .mlbak 文件）────────────────────

  private listMlModelFiles(modelsDir: string): { relPath: string; absPath: string }[] {
    const results: { relPath: string; absPath: string }[] = [];
    if (!fs.existsSync(modelsDir)) return results;
    const walk = (dir: string, rel: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        const rel2 = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(abs, rel2);
        else if (entry.isFile()) results.push({ relPath: rel2, absPath: abs });
      }
    };
    walk(modelsDir, '');
    return results;
  }

  /** 在 sibling（.cdbenc 路径）旁边创建 .mlbak ML 资产加密备份 */
  createMlAssetsBackup(siblingCdbenc: string, password: string): void {
    const modelsDir = getMlModelsDirPath();
    const files = this.listMlModelFiles(modelsDir);
    const fileMetaList: { relPath: string; size: number }[] = [];
    const chunks: Buffer[] = [];
    for (const f of files) {
      const buf = fs.readFileSync(f.absPath);
      fileMetaList.push({ relPath: f.relPath, size: buf.length });
      chunks.push(buf);
    }
    const manifestBuf = Buffer.from(JSON.stringify({ v: 1, created_at: new Date().toISOString(), db_backup: path.basename(siblingCdbenc), files: fileMetaList }), 'utf8');
    const manifestLenBuf = Buffer.alloc(4);
    manifestLenBuf.writeUInt32BE(manifestBuf.length, 0);
    const payload = Buffer.concat([manifestLenBuf, manifestBuf, ...chunks]);

    const salt = crypto.randomBytes(SALT_LENGTH);
    const iv   = crypto.randomBytes(IV_LENGTH);
    const key  = this.deriveKey(password, salt);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
    const authTag   = cipher.getAuthTag();
    const checksum  = crypto.createHash('sha256').update(payload).digest('hex');

    const header: BackupHeader = {
      magic: BACKUP_MAGIC, version: BACKUP_VERSION,
      salt, iv, authTag,
      originalFileName: 'ml-assets-bundle',
      originalFileSize: payload.length,
      dbChecksum: checksum,
      createdAt: new Date().toISOString(),
      appVersion: getAppVersion(),
    };
    const headerBuf = this.serializeHeader(header);
    const headerLenBuf = Buffer.alloc(4);
    headerLenBuf.writeUInt32BE(headerBuf.length, 0);

    const mlbakPath = siblingCdbenc.replace(/\.cdbenc$/, '') + '.mlbak';
    fs.writeFileSync(mlbakPath, Buffer.concat([headerLenBuf, headerBuf, encrypted]));
  }

  verifyBackupIntegrity(filePath: string): BackupVerifyResult {
    try {
      if (!fs.existsSync(filePath)) {
        return { valid: false, header: null, error: '备份文件不存在' };
      }

      const buffer = fs.readFileSync(filePath);

      if (buffer.length < 8) {
        return { valid: false, header: null, error: '备份文件格式无效（文件过小）' };
      }

      const headerLength = buffer.readUInt32BE(0);

      if (headerLength === 0 || headerLength > MAX_HEADER_LENGTH) {
        return { valid: false, header: null, error: '备份文件格式无效（头部长度异常）' };
      }

      if (buffer.length < 4 + headerLength + 1) {
        return { valid: false, header: null, error: '备份文件格式无效（头部不完整）' };
      }

      const headerBuffer = buffer.subarray(4, 4 + headerLength);
      const header = this.deserializeHeader(headerBuffer);

      if (!header.magic.equals(BACKUP_MAGIC)) {
        return { valid: false, header: null, error: '备份文件格式无效（魔术字节不匹配）' };
      }

      if (header.version !== BACKUP_VERSION) {
        return { valid: false, header: null, error: `不支持的备份版本: ${header.version}` };
      }

      if (!Number.isInteger(header.originalFileSize) || header.originalFileSize <= 0 || header.originalFileSize > MAX_DB_SIZE) {
        return { valid: false, header: null, error: '备份文件格式无效（原始文件大小超出合理范围）' };
      }

      // 安全修复：authTag 已包含在 headerBuffer 内部，加密体仅是 originalFileSize 字节的密文
      // 错误公式（旧）：4 + headerLength + originalFileSize + AUTH_TAG_LENGTH（重复计入 authTag）
      // 正确公式（新）：4 + headerLength + originalFileSize
      const expectedSize = 4 + headerLength + header.originalFileSize;
      if (buffer.length !== expectedSize) {
        return {
          valid: false,
          header: null,
          error: `文件大小不匹配: 预期${expectedSize}字节, 实际${buffer.length}字节`,
        };
      }

      return {
        valid: true,
        header: {
          originalFileName: header.originalFileName,
          originalFileSize: header.originalFileSize,
          dbChecksum: header.dbChecksum,
          createdAt: header.createdAt,
          appVersion: header.appVersion,
        },
        error: null,
      };
    } catch (err) {
      return { valid: false, header: null, error: `验证失败: ${(err as Error).message}` };
    }
  }

  private serializeHeader(header: BackupHeader): Buffer {
    const parts: Buffer[] = [];

    parts.push(header.magic);

    const versionBuf = Buffer.alloc(2);
    versionBuf.writeUInt16BE(header.version, 0);
    parts.push(versionBuf);

    parts.push(this.serializeLengthPrefixed(header.salt));
    parts.push(this.serializeLengthPrefixed(header.iv));
    parts.push(this.serializeLengthPrefixed(header.authTag));
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.originalFileName, 'utf-8')));

    const sizeBuf = Buffer.alloc(8);
    sizeBuf.writeBigUInt64BE(BigInt(header.originalFileSize), 0);
    parts.push(sizeBuf);

    parts.push(this.serializeLengthPrefixed(Buffer.from(header.dbChecksum, 'utf-8')));
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.createdAt, 'utf-8')));
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.appVersion, 'utf-8')));

    return Buffer.concat(parts);
  }

  private deserializeHeader(buffer: Buffer): BackupHeader {
    let offset = 0;

    const magic = buffer.subarray(offset, offset + BACKUP_MAGIC.length);
    offset += BACKUP_MAGIC.length;

    const version = buffer.readUInt16BE(offset);
    offset += 2;

    const salt = this.deserializeLengthPrefixed(buffer, offset);
    offset += 4 + salt.length;

    const iv = this.deserializeLengthPrefixed(buffer, offset);
    offset += 4 + iv.length;

    const authTag = this.deserializeLengthPrefixed(buffer, offset);
    offset += 4 + authTag.length;

    const originalFileName = this.deserializeLengthPrefixed(buffer, offset).toString('utf-8');
    offset += 4 + Buffer.byteLength(originalFileName, 'utf-8');

    const originalFileSize = Number(buffer.readBigUInt64BE(offset));
    offset += 8;

    const dbChecksum = this.deserializeLengthPrefixed(buffer, offset).toString('utf-8');
    offset += 4 + Buffer.byteLength(dbChecksum, 'utf-8');

    const createdAt = this.deserializeLengthPrefixed(buffer, offset).toString('utf-8');
    offset += 4 + Buffer.byteLength(createdAt, 'utf-8');

    const appVersion = this.deserializeLengthPrefixed(buffer, offset).toString('utf-8');

    return {
      magic,
      version,
      salt,
      iv,
      authTag,
      originalFileName,
      originalFileSize,
      dbChecksum,
      createdAt,
      appVersion,
    };
  }

  private serializeLengthPrefixed(data: Buffer): Buffer {
    const lengthBuf = Buffer.alloc(4);
    lengthBuf.writeUInt32BE(data.length, 0);
    return Buffer.concat([lengthBuf, data]);
  }

  private deserializeLengthPrefixed(buffer: Buffer, offset: number): Buffer {
    const length = buffer.readUInt32BE(offset);
    return buffer.subarray(offset + 4, offset + 4 + length);
  }
}

export const backupService = new BackupService();
