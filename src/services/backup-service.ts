import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/service');
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { app, dialog, BrowserWindow, safeStorage } from 'electron';
import { getDatabasePath, getDatabase, closeDatabase, initDatabase, getArchiveDatabasePath, getArchiveDatabase, closeArchiveDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { AuditActionCode } from '../shared/enums';

/** H7：ML models 目录路径（开发模式 dist/services/../../ml/models = ml/models） */
function getMlModelsDirPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'ml', 'models');
  }
  return path.join(__dirname, '..', '..', 'ml', 'models');
}

// 问题#16：统一备份密码存储键（safeStorage 加密后存入 app_settings）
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

    // H7：同步创建 ML 资产备份（.mlbak），失败静默不阻断主备份
    try { this.createMlAssetsBackup(targetFilePath, password); } catch { /* silent */ }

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

  // ── 问题#16：统一备份密码（safeStorage 加密存储，创建/恢复/自动备份共用）──────────

  /** 校验备份密码强度（≥8 位 + 大小写 + 数字），返回 null 表示通过，否则返回错误文案 */
  validatePasswordStrength(password: string): string | null {
    if (!password || password.length < 8) return '备份密码长度必须至少8位字符';
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
      return '备份密码必须包含大写字母、小写字母和数字';
    }
    return null;
  }

  /** 设置统一备份密码（safeStorage 加密后存入 app_settings） */
  setStoredPassword(password: string): { success: boolean; error?: string } {
    const err = this.validatePasswordStrength(password);
    if (err) return { success: false, error: err };
    try {
      let stored: string;
      if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
        stored = 'enc:' + safeStorage.encryptString(password).toString('base64');
      } else {
        // safeStorage 不可用时退化为明文（与项目既有 API Key 存储策略一致）
        stored = 'plain:' + Buffer.from(password, 'utf8').toString('base64');
      }
      settingsRepository.set(BACKUP_PASSWORD_SETTING_KEY, stored);
      auditRepository.writeAuditLog({
        action_code: 'BACKUP_PASSWORD_SET',
        action_target_type: 'system', action_target_id: 0, operator_name: '操作员',
        detail_json: JSON.stringify({ event: 'backup_password_set' }),
      });
      return { success: true };
    } catch (e) {
      return { success: false, error: '保存备份密码失败：' + (e as Error).message };
    }
  }

  /** 读取已存储的统一备份密码（解密），未设置返回 null */
  getStoredPassword(): string | null {
    const stored = settingsRepository.get(BACKUP_PASSWORD_SETTING_KEY);
    if (!stored) return null;
    try {
      if (stored.startsWith('enc:')) {
        return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
      }
      if (stored.startsWith('plain:')) {
        return Buffer.from(stored.slice(6), 'base64').toString('utf8');
      }
      return null;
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

  async restoreBackup(password: string, operatorName: string): Promise<{ success: boolean; error?: string }> {
    if (!password) {
      return { success: false, error: '请输入备份密码' };
    }

    try {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) {
        return { success: false, error: '无法获取活动窗口' };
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
        return { success: false, error: '用户取消了恢复操作' };
      }

      const backupPath = result.filePaths[0];
      const backupStat = fs.statSync(backupPath);
      if (backupStat.size > MAX_BACKUP_FILE_SIZE) {
        return { success: false, error: '备份文件过大，拒绝处理' };
      }
      const backupBuffer = fs.readFileSync(backupPath);

      const verifyResult = this.verifyBackupIntegrity(backupPath);
      if (!verifyResult.valid) {
        return { success: false, error: `备份文件完整性验证失败: ${verifyResult.error}` };
      }

      const headerLength = backupBuffer.readUInt32BE(0);
      const header = this.deserializeHeader(backupBuffer.subarray(4, 4 + headerLength));
      const encryptedData = backupBuffer.subarray(4 + headerLength);

      const key = this.deriveKey(password, header.salt);

      const decipher = crypto.createDecipheriv(ALGORITHM, key, header.iv, { authTagLength: AUTH_TAG_LENGTH });
      decipher.setAuthTag(header.authTag);

      let decrypted: Buffer;
      try {
        decrypted = Buffer.concat([decipher.update(encryptedData), decipher.final()]);
      } catch {
        return { success: false, error: '密码错误或备份文件已损坏，解密失败' };
      }

      const decryptedChecksum = crypto.createHash('sha256').update(decrypted).digest('hex');
      if (decryptedChecksum !== header.dbChecksum) {
        return { success: false, error: '解密后数据校验失败，备份文件可能已损坏' };
      }

      const dbPath = getDatabasePath();
      const dbDir = path.dirname(dbPath);

      const preRestorePath = dbPath + '.pre_restore_' + Date.now() + '.bak';
      if (fs.existsSync(dbPath)) {
        fs.copyFileSync(dbPath, preRestorePath);
      }

      try {
        closeDatabase();
        fs.writeFileSync(dbPath, decrypted);
        initDatabase(dbPath);
      } catch (writeErr) {
        if (fs.existsSync(preRestorePath)) {
          fs.copyFileSync(preRestorePath, dbPath);
          initDatabase(dbPath);
        }
        try { fs.unlinkSync(preRestorePath); } catch {}
        return { success: false, error: `写入数据库文件失败: ${(writeErr as Error).message}` };
      }

      // 安全加固：恢复后执行 SQLite 完整性自检，损坏 DB 不被静默接受
      try {
        const restoredDb = getDatabase();
        const integrityResult = restoredDb.pragma('integrity_check', { simple: true }) as string;
        if (integrityResult !== 'ok') {
          // 回滚到备份前状态
          closeDatabase();
          if (fs.existsSync(preRestorePath)) {
            fs.copyFileSync(preRestorePath, dbPath);
            initDatabase(dbPath);
          }
          try { fs.unlinkSync(preRestorePath); } catch {}
          return { success: false, error: `恢复后完整性检查失败（${integrityResult}），已回滚至恢复前状态` };
        }
      } catch (intErr) {
        // 完整性检查本身失败：不阻断流程，记录警告日志
        log.warn(`[backup] post-restore integrity_check failed: ${intErr}`);
      }

      try { fs.unlinkSync(preRestorePath); } catch {}

      // 归档库是主备份集的一部分；旧版备份缺少配对文件时仅告警，不影响主库兼容恢复。
      const archiveRestore = this.restoreArchiveBackup(backupPath, password);
      if (!archiveRestore.success && archiveRestore.error !== '未找到对应的归档库备份文件') {
        log.warn(`[backup] archive restore skipped: ${archiveRestore.error}`);
      }

      // H7：同步恢复 ML 资产（静默失败，不阻断主库恢复）
      try { this.restoreMlAssetsBackup(backupPath, password); } catch { /* silent */ }

      auditRepository.writeAuditLog({
        action_code: AuditActionCode.DATABASE_BACKUP_RESTORED,
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: operatorName,
        detail_json: JSON.stringify({
          event: 'database_backup_restored',
          backup_file: path.basename(backupPath),
          original_file: header.originalFileName,
          original_size: header.originalFileSize,
          checksum: header.dbChecksum,
          backup_created_at: header.createdAt,
        }),
      });

      return { success: true };
    } catch (err) {
      return { success: false, error: `恢复失败: ${(err as Error).message}` };
    }
  }

  /** 恢复与主 .cdbenc 同名的归档库备份；兼容旧备份不存在配对文件的情况。 */
  private restoreArchiveBackup(siblingCdbenc: string, password: string): { success: boolean; error?: string } {
    const archiveBackupPath = siblingCdbenc.replace(/\.cdbenc$/, '.archive.cdbenc');
    if (!fs.existsSync(archiveBackupPath)) return { success: false, error: '未找到对应的归档库备份文件' };
    const archivePath = getArchiveDatabasePath();
    const preRestorePath = archivePath + '.pre_restore_' + Date.now() + '.bak';
    try {
      const verify = this.verifyBackupIntegrity(archiveBackupPath);
      if (!verify.valid) return { success: false, error: `归档库备份校验失败: ${verify.error}` };
      const raw = fs.readFileSync(archiveBackupPath);
      const headerLength = raw.readUInt32BE(0);
      const header = this.deserializeHeader(raw.subarray(4, 4 + headerLength));
      const decipher = crypto.createDecipheriv(ALGORITHM, this.deriveKey(password, header.salt), header.iv, { authTagLength: AUTH_TAG_LENGTH });
      decipher.setAuthTag(header.authTag);
      const decrypted = Buffer.concat([decipher.update(raw.subarray(4 + headerLength)), decipher.final()]);
      if (crypto.createHash('sha256').update(decrypted).digest('hex') !== header.dbChecksum) {
        return { success: false, error: '归档库解密后校验失败' };
      }
      if (fs.existsSync(archivePath)) fs.copyFileSync(archivePath, preRestorePath);
      closeArchiveDatabase();
      fs.writeFileSync(archivePath, decrypted);
      const check = getArchiveDatabase().pragma('integrity_check', { simple: true }) as string;
      if (check !== 'ok') throw new Error(`归档库 integrity_check=${check}`);
      try { fs.unlinkSync(preRestorePath); } catch { /* ignore */ }
      return { success: true };
    } catch (error) {
      try {
        closeArchiveDatabase();
        if (fs.existsSync(preRestorePath)) fs.copyFileSync(preRestorePath, archivePath);
        getArchiveDatabase();
        fs.unlinkSync(preRestorePath);
      } catch { /* 回滚失败保留原始异常 */ }
      return { success: false, error: (error as Error).message };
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
    if (files.length === 0) return;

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

  /** 还原 .mlbak ML 资产备份（选取 .cdbenc 文件后自动查找同目录同名 .mlbak） */
  restoreMlAssetsBackup(siblingCdbenc: string, password: string): { success: boolean; fileCount?: number; error?: string } {
    const mlbakPath = siblingCdbenc.replace(/\.cdbenc$/, '') + '.mlbak';
    if (!fs.existsSync(mlbakPath)) return { success: false, error: '未找到对应的 ML 资产备份文件（.mlbak）' };

    try {
      const buf = fs.readFileSync(mlbakPath);
      const headerLen = buf.readUInt32BE(0);
      const header    = this.deserializeHeader(buf.subarray(4, 4 + headerLen));
      if (!header.magic.equals(BACKUP_MAGIC)) return { success: false, error: 'ML 备份文件格式无效' };

      const key = this.deriveKey(password, header.salt);
      const decipher = crypto.createDecipheriv(ALGORITHM, key, header.iv, { authTagLength: AUTH_TAG_LENGTH });
      decipher.setAuthTag(header.authTag);
      let payload: Buffer;
      try {
        payload = Buffer.concat([decipher.update(buf.subarray(4 + headerLen)), decipher.final()]);
      } catch {
        return { success: false, error: 'ML 备份解密失败，密码错误或文件已损坏' };
      }

      const manifestLen = payload.readUInt32BE(0);
      const manifest    = JSON.parse(payload.subarray(4, 4 + manifestLen).toString('utf8')) as { files: { relPath: string; size: number }[] };
      const modelsDir   = getMlModelsDirPath();
      let offset = 4 + manifestLen;
      let restored = 0;
      for (const f of manifest.files) {
        const targetPath = path.join(modelsDir, ...f.relPath.split('/'));
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, payload.subarray(offset, offset + f.size));
        offset += f.size;
        restored++;
      }
      return { success: true, fileCount: restored };
    } catch (e) {
      return { success: false, error: `ML 资产恢复失败: ${(e as Error).message}` };
    }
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
