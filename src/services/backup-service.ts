import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/service');
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import { app, dialog, BrowserWindow } from 'electron';
import {
  getDatabasePath,
  getDatabase,
  closeDatabase,
  initDatabase,
  getArchiveDatabasePath,
  getArchiveDatabase,
  closeArchiveDatabase,
} from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { AuditActionCode } from '../shared/enums';
import { canonicalJson } from '../shared/contracts/canonical-hash';
import { decryptLocalSecret, encryptLocalSecret } from './local-secret-protection';
import {
  backupTrustService,
  BackupPublisherIdentity,
  SignedBackupManifest,
} from './backup-trust-service';
import { getMlModelsDir as getMlModelsDirPath } from '../main/ml-paths';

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
const BACKUP_VERSION = 2;
const MAX_HEADER_LENGTH = 1024 * 1024;
const MAX_DB_SIZE = 4 * 1024 * 1024 * 1024;
const MAX_ML_FILES = 5000;
const ML_TRUST_MANIFEST_NAME = 'cognig-ml-trust-manifest.v1.json';
const ML_TRUST_MANIFEST_SCHEMA = 'cognig.ml.artifact-trust.v1';

type BackupAssetRole = 'main' | 'archive' | 'ml_assets';
type RestoreAssetKey = BackupAssetRole;
type RestorePhase = 'INIT' | 'QUARANTINED' | 'VALIDATED' | 'SWAPPING' | 'COMMITTED' | 'ROLLED_BACK' | 'FAILED';

function getAppVersion(): string {
  try { return app.getVersion(); } catch { return '0.0.0'; }
}

function sha256(value: Buffer | string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function appMajor(version: string): number {
  const n = Number(String(version || '').split('.')[0]);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

function normalizeRelativePath(value: string): string {
  const normalized = path.posix.normalize(String(value || '').replace(/\\/g, '/'));
  if (!normalized || normalized === '.' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error(`ML 资产路径非法: ${value}`);
  }
  return normalized;
}

function isInside(root: string, target: string): boolean {
  const rootResolved = path.resolve(root);
  const targetResolved = path.resolve(target);
  return targetResolved === rootResolved || targetResolved.startsWith(rootResolved + path.sep);
}

function removePathAndSidecars(target: string, recursive: boolean): void {
  try { fs.rmSync(target, { recursive, force: true }); } catch { /* no-op */ }
  if (recursive) return;
  removeSidecars(target);
}

function removeSidecars(target: string): void {
  for (const suffix of ['-wal', '-shm']) {
    try { fs.rmSync(`${target}${suffix}`, { force: true }); } catch { /* no-op */ }
  }
}

function movePathAndSidecars(source: string, target: string, recursive: boolean): void {
  fs.renameSync(source, target);
  if (recursive) return;
  for (const suffix of ['-wal', '-shm']) {
    const sourceSidecar = `${source}${suffix}`;
    if (fs.existsSync(sourceSidecar)) fs.renameSync(sourceSidecar, `${target}${suffix}`);
  }
}

function isAllowedMlArtifact(relPath: string): boolean {
  const normalized = normalizeRelativePath(relPath);
  if (normalized === ML_TRUST_MANIFEST_NAME) return false;
  const ext = path.posix.extname(normalized).toLowerCase();
  if (ext === '.json') return true;
  if (ext !== '.pkl' && ext !== '.joblib') return false;
  const name = path.posix.basename(normalized);
  if (name === 'feature_scaler.pkl' || name === 'ood_detector.pkl') return true;
  if (/^xgb_model_.+\.(pkl|joblib)$/i.test(name)) return true;
  return /(^|\/)clusters\//i.test(normalized) && /^c\d+_.+\.(pkl|joblib)$/i.test(name);
}

interface DatabaseSnapshot {
  fileName: string;
  size: number;
  checksum: string;
  buffer: Buffer;
  migrationVersion: number;
}

interface MlFileMeta {
  relPath: string;
  size: number;
  sha256: string;
  artifactType: 'json' | 'joblib';
}

interface MlFileSnapshot extends MlFileMeta {
  absPath: string;
  buffer: Buffer;
}

interface BackupManifest {
  schema: 'cognig.backup.manifest.v2';
  manifestVersion: 2;
  backupId: string;
  formatVersion: 2;
  publisher: BackupPublisherIdentity;
  createdAt: string;
  appVersion: string;
  product: { id: 'cognig'; major: number; version: string };
  migration: {
    mainVersion: number;
    archiveVersion: number;
    minSupported: number;
    maxSupported: number;
  };
  assets: {
    main: { fileName: string; size: number; sha256: string };
    archive: { fileName: string; size: number; sha256: string };
    ml_assets: { fileName: string; size: number; sha256: string };
  };
  mlFiles: MlFileMeta[];
}

interface BackupTrustMetadata {
  schema: 'cognig.backup.header-trust.v2';
  assetRole: BackupAssetRole;
  backupId: string;
  manifestHash: string;
  publisherId: string;
  publisherKeyId: string;
  publisherFingerprint: string;
  manifestSignature: string;
  manifestJson: string;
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
  trust: BackupTrustMetadata;
}

interface BackupVerifyResult {
  valid: boolean;
  header: {
    originalFileName: string;
    originalFileSize: number;
    dbChecksum: string;
    createdAt: string;
    appVersion: string;
    assetRole: BackupAssetRole;
    backupId: string;
    manifestHash: string;
    publisherId: string;
    publisherKeyId: string;
    publisherFingerprint: string;
  } | null;
  error: string | null;
}

interface RestoreAssetStatus {
  required: true;
  prepared: boolean;
  swapped: boolean;
  rolledBack: boolean;
  phase: RestorePhase;
  error?: string;
}

type RestoreResult = {
  success: boolean;
  error?: string;
  state: RestorePhase;
  assets: Record<RestoreAssetKey, RestoreAssetStatus>;
};

interface SignedManifestContext {
  manifest: BackupManifest;
  manifestJson: string;
  signed: SignedBackupManifest;
}

interface MlBackupContext {
  trust: BackupTrustMetadata;
  payload: Buffer;
  checksum: string;
}

export class BackupService {
  private deriveKey(password: string, salt: Buffer): Buffer {
    return crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, KEY_LENGTH, PBKDF2_DIGEST);
  }

  private migrationVersion(db: Database.Database): number {
    const version = Number(db.pragma('user_version', { simple: true }) || 0);
    if (!Number.isInteger(version) || version < 0) throw new Error('数据库 migration version 非法');
    return version;
  }

  private async snapshotDatabase(): Promise<DatabaseSnapshot> {
    const dbPath = getDatabasePath();
    const fileName = path.basename(dbPath);
    const migrationVersion = this.migrationVersion(getDatabase());
    const tmpPath = path.join(app.getPath('temp'), `cdb-snapshot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
    try {
      await getDatabase().backup(tmpPath);
      const buffer = fs.readFileSync(tmpPath);
      return { fileName, size: buffer.length, checksum: sha256(buffer), buffer, migrationVersion };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* 临时快照清理失败不阻断 */ }
    }
  }

  private async snapshotArchiveDatabase(): Promise<DatabaseSnapshot> {
    const dbPath = getArchiveDatabasePath();
    const fileName = path.basename(dbPath);
    const migrationVersion = this.migrationVersion(getArchiveDatabase());
    const tmpPath = path.join(app.getPath('temp'), `cdb-archive-snapshot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
    try {
      await getArchiveDatabase().backup(tmpPath);
      const buffer = fs.readFileSync(tmpPath);
      return { fileName, size: buffer.length, checksum: sha256(buffer), buffer, migrationVersion };
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* 临时快照清理失败不阻断 */ }
    }
  }

  private listMlModelFiles(modelsDir: string): { relPath: string; absPath: string }[] {
    const results: { relPath: string; absPath: string }[] = [];
    if (!fs.existsSync(modelsDir)) return results;
    const walk = (dir: string, rel: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        const rel2 = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) throw new Error(`ML 资产目录包含符号链接，已拒绝: ${rel2}`);
        if (entry.isDirectory()) walk(abs, rel2);
        else if (entry.isFile()) {
          if (entry.name === ML_TRUST_MANIFEST_NAME) continue;
          if (!isAllowedMlArtifact(rel2)) throw new Error(`ML 资产扩展名/路径不在白名单内: ${rel2}`);
          results.push({ relPath: rel2, absPath: abs });
        }
      }
    };
    walk(modelsDir, '');
    if (results.length > MAX_ML_FILES) throw new Error(`ML 资产文件数量超过上限 ${MAX_ML_FILES}`);
    return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  private readMlSnapshot(): MlFileSnapshot[] {
    return this.listMlModelFiles(getMlModelsDirPath()).map((file) => {
      const buffer = fs.readFileSync(file.absPath);
      return {
        ...file,
        buffer,
        size: buffer.length,
        sha256: sha256(buffer),
        artifactType: path.posix.extname(file.relPath).toLowerCase() === '.json' ? 'json' : 'joblib',
      };
    });
  }

  private buildMlPayload(backupId: string, files: MlFileSnapshot[]): Buffer {
    const payloadManifest = {
      schema: 'cognig.ml.payload.v2',
      version: 2,
      backup_id: backupId,
      files: files.map(({ relPath, size, sha256: digest, artifactType }) => ({
        rel_path: relPath,
        size,
        sha256: digest,
        artifact_type: artifactType,
      })),
    };
    const manifestBuffer = Buffer.from(canonicalJson(payloadManifest), 'utf8');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(manifestBuffer.length, 0);
    return Buffer.concat([length, manifestBuffer, ...files.map((file) => file.buffer)]);
  }

  private createSignedManifest(
    backupId: string,
    createdAt: string,
    main: DatabaseSnapshot,
    archive: DatabaseSnapshot,
    mlPayload: Buffer,
    mlFiles: MlFileSnapshot[],
    mlFileName: string,
  ): SignedManifestContext {
    const publisher = backupTrustService.getPublisherIdentity();
    const appVersion = getAppVersion();
    const maxSupported = Math.max(main.migrationVersion, archive.migrationVersion, 0);
    const manifest: BackupManifest = {
      schema: 'cognig.backup.manifest.v2',
      manifestVersion: 2,
      backupId,
      formatVersion: 2,
      publisher,
      createdAt,
      appVersion,
      product: { id: 'cognig', major: appMajor(appVersion), version: appVersion },
      migration: {
        mainVersion: main.migrationVersion,
        archiveVersion: archive.migrationVersion,
        minSupported: 0,
        maxSupported,
      },
      assets: {
        main: { fileName: main.fileName, size: main.size, sha256: main.checksum },
        archive: { fileName: archive.fileName, size: archive.size, sha256: archive.checksum },
        ml_assets: { fileName: mlFileName, size: mlPayload.length, sha256: sha256(mlPayload) },
      },
      mlFiles: mlFiles.map(({ relPath, size, sha256: digest, artifactType }) => ({ relPath, size, sha256: digest, artifactType })),
    };
    const manifestJson = canonicalJson(manifest);
    const signed = backupTrustService.signManifest(sha256(manifestJson));
    return { manifest, manifestJson, signed };
  }

  private trustMetadata(role: BackupAssetRole, context: SignedManifestContext): BackupTrustMetadata {
    return {
      schema: 'cognig.backup.header-trust.v2',
      assetRole: role,
      backupId: context.manifest.backupId,
      manifestHash: context.signed.manifestHash,
      publisherId: context.signed.publisherId,
      publisherKeyId: context.signed.keyId,
      publisherFingerprint: context.signed.fingerprint,
      manifestSignature: context.signed.signature,
      manifestJson: context.manifestJson,
    };
  }

  private writeEncryptedPayload(
    targetFilePath: string,
    password: string,
    payload: { fileName: string; size: number; checksum: string; buffer: Buffer },
    role: BackupAssetRole,
    trust: BackupTrustMetadata,
  ): void {
    if (!Number.isSafeInteger(payload.size) || payload.size <= 0 || payload.size > MAX_DB_SIZE) {
      throw new Error(`${role} 原始内容大小超出合理范围`);
    }
    if (payload.buffer.length !== payload.size || sha256(payload.buffer) !== payload.checksum) {
      throw new Error(`${role} 原始内容与资产摘要不一致；拒绝写入`);
    }
    const salt = crypto.randomBytes(SALT_LENGTH);
    const iv = crypto.randomBytes(IV_LENGTH);
    const key = this.deriveKey(password, salt);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    const encrypted = Buffer.concat([cipher.update(payload.buffer), cipher.final()]);
    const header: BackupHeader = {
      magic: BACKUP_MAGIC,
      version: BACKUP_VERSION,
      salt,
      iv,
      authTag: cipher.getAuthTag(),
      originalFileName: payload.fileName,
      originalFileSize: payload.size,
      dbChecksum: payload.checksum,
      createdAt: new Date().toISOString(),
      appVersion: getAppVersion(),
      trust,
    };
    const headerBuffer = this.serializeHeader(header);
    if (headerBuffer.length > MAX_HEADER_LENGTH) throw new Error('备份信任头部超过大小上限');
    const headerLengthBuffer = Buffer.alloc(4);
    headerLengthBuffer.writeUInt32BE(headerBuffer.length, 0);
    const encoded = Buffer.concat([headerLengthBuffer, headerBuffer, encrypted]);
    const temporary = `${targetFilePath}.partial-${crypto.randomBytes(6).toString('hex')}`;
    fs.mkdirSync(path.dirname(targetFilePath), { recursive: true });
    try {
      fs.writeFileSync(temporary, encoded, { flag: 'wx' });
      fs.renameSync(temporary, targetFilePath);
    } finally {
      try { fs.unlinkSync(temporary); } catch { /* no-op */ }
    }
  }

  async createBackup(password: string, actorName: string): Promise<{ success: boolean; filePath?: string; error?: string }> {
    const passwordError = this.validatePasswordStrength(password);
    if (passwordError) return { success: false, error: passwordError };
    try {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) return { success: false, error: '无法获取活动窗口' };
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
      if (result.canceled || !result.filePath) return { success: false, error: '用户取消了备份操作' };
      await this.writeEncryptedBackup(result.filePath, password, actorName);
      return { success: true, filePath: result.filePath };
    } catch (err) {
      return { success: false, error: `备份失败: ${(err as Error).message}` };
    }
  }

  private async writeEncryptedBackup(targetFilePath: string, password: string, actorName: string): Promise<void> {
    const main = await this.snapshotDatabase();
    const archive = await this.snapshotArchiveDatabase();
    const mlFiles = this.readMlSnapshot();
    const backupId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const mlBackupPath = targetFilePath.replace(/\.cdbenc$/, '') + '.mlbak';
    const mlPayload = this.buildMlPayload(backupId, mlFiles);
    const manifestContext = this.createSignedManifest(
      backupId,
      createdAt,
      main,
      archive,
      mlPayload,
      mlFiles,
      path.basename(mlBackupPath),
    );

    this.writeEncryptedPayload(targetFilePath, password, main, 'main', this.trustMetadata('main', manifestContext));
    const archiveBackupPath = targetFilePath.replace(/\.cdbenc$/, '.archive.cdbenc');
    this.writeEncryptedPayload(archiveBackupPath, password, archive, 'archive', this.trustMetadata('archive', manifestContext));
    this.createMlAssetsBackup(targetFilePath, password, {
      trust: this.trustMetadata('ml_assets', manifestContext),
      payload: mlPayload,
      checksum: sha256(mlPayload),
    });

    auditRepository.writeAuditLog({
      action_code: AuditActionCode.DATABASE_BACKUP_CREATED,
      action_target_type: 'system',
      action_target_id: 0,
      operator_name: actorName,
      detail_json: JSON.stringify({
        event: 'database_backup_created',
        backup_file: path.basename(targetFilePath),
        backup_id: backupId,
        original_file: main.fileName,
        original_size: main.size,
        checksum: main.checksum,
        algorithm: ALGORITHM,
        pbkdf2_iterations: PBKDF2_ITERATIONS,
        archive_backup_file: path.basename(archiveBackupPath),
        manifest_hash: manifestContext.signed.manifestHash,
        publisher_id: manifestContext.signed.publisherId,
      }),
    });
  }

  validatePasswordStrength(password: string): string | null {
    if (!password || password.length < 8) return '备份密码长度必须至少8位字符';
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password)) {
      return '备份密码必须包含大写字母、小写字母和数字';
    }
    return null;
  }

  setStoredPassword(password: string, actorName = '系统'): { success: boolean; error?: string } {
    const err = this.validatePasswordStrength(password);
    if (err) return { success: false, error: err };
    try {
      const stored = encryptLocalSecret(password, 'backup-password');
      settingsRepository.set(BACKUP_PASSWORD_SETTING_KEY, stored.value);
      auditRepository.writeAuditLog({
        action_code: 'BACKUP_PASSWORD_SET',
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: actorName,
        detail_json: JSON.stringify({ event: 'backup_password_set', storage_mode: stored.mode }),
      });
      return { success: true };
    } catch (e) {
      return { success: false, error: '保存备份密码失败：' + (e as Error).message };
    }
  }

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
          action_target_type: 'system',
          action_target_id: 0,
          operator_name: '系统',
          detail_json: JSON.stringify({ event: 'backup_password_legacy_migrated', from: 'plain', to: migrated.mode }),
        });
        return legacy;
      }
      return decryptLocalSecret(stored, 'backup-password');
    } catch {
      return null;
    }
  }

  hasStoredPassword(): boolean {
    return !!settingsRepository.get(BACKUP_PASSWORD_SETTING_KEY);
  }

  async createAutoBackup(actorName = '系统(自动备份)'): Promise<{ success: boolean; skipped?: boolean; filePath?: string; error?: string }> {
    try {
      const password = this.getStoredPassword();
      if (!password) return { success: false, skipped: true, error: '未设置统一备份密码，自动备份跳过' };
      const cfgDir = (settingsRepository.get('backup_path') || '').trim();
      const dir = cfgDir || path.join(app.getPath('desktop'), 'chemical-decision-backups');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const targetFile = path.join(dir, `auto-backup-${timestamp}${BACKUP_FILE_EXTENSION}`);
      await this.writeEncryptedBackup(targetFile, password, actorName);
      const retention = Math.max(1, parseInt(settingsRepository.get('backup_retention_count') || '7', 10) || 7);
      try {
        const files = fs.readdirSync(dir)
          .filter((file) => file.startsWith('auto-backup-') && file.endsWith(BACKUP_FILE_EXTENSION))
          .map((file) => ({ file, mtime: fs.statSync(path.join(dir, file)).mtimeMs }))
          .sort((a, b) => b.mtime - a.mtime);
        for (const old of files.slice(retention)) {
          try {
            fs.unlinkSync(path.join(dir, old.file));
            const archive = path.join(dir, old.file.replace(/\.cdbenc$/, '.archive.cdbenc'));
            const ml = path.join(dir, old.file.replace(/\.cdbenc$/, '.mlbak'));
            try { fs.unlinkSync(archive); } catch { /* no-op */ }
            try { fs.unlinkSync(ml); } catch { /* no-op */ }
          } catch { /* 单个旧快照清理失败不影响备份本体 */ }
        }
      } catch { /* 清理失败不影响备份本体 */ }
      return { success: true, filePath: targetFile };
    } catch (err) {
      return { success: false, error: `自动备份失败: ${(err as Error).message}` };
    }
  }

  private newRestoreAssets(): Record<RestoreAssetKey, RestoreAssetStatus> {
    return {
      main: { required: true, prepared: false, swapped: false, rolledBack: false, phase: 'INIT' },
      archive: { required: true, prepared: false, swapped: false, rolledBack: false, phase: 'INIT' },
      ml_assets: { required: true, prepared: false, swapped: false, rolledBack: false, phase: 'INIT' },
    };
  }

  private manifestFromHeader(header: BackupHeader, expectedRole?: BackupAssetRole): BackupManifest {
    const trust = header.trust;
    if (!trust || trust.schema !== 'cognig.backup.header-trust.v2') throw new Error('备份缺少受支持的签名信任头');
    if (expectedRole && trust.assetRole !== expectedRole) throw new Error(`备份资产角色不匹配: 预期 ${expectedRole}，实际 ${trust.assetRole}`);
    if (!/^[0-9a-f]{64}$/.test(trust.manifestHash)) throw new Error('备份 manifest hash 非法');
    if (sha256(trust.manifestJson) !== trust.manifestHash) throw new Error('备份 manifest hash 校验失败');
    let parsed: unknown;
    try { parsed = JSON.parse(trust.manifestJson); } catch { throw new Error('备份 manifest 无法解析'); }
    if (canonicalJson(parsed) !== trust.manifestJson) throw new Error('备份 manifest 不是规范化 JSON');
    const manifest = parsed as BackupManifest;
    if (manifest.schema !== 'cognig.backup.manifest.v2' || manifest.manifestVersion !== 2 || manifest.formatVersion !== 2) {
      throw new Error('备份 manifest 版本不受支持');
    }
    if (manifest.backupId !== trust.backupId || manifest.publisher?.publisherId !== trust.publisherId
      || manifest.publisher?.keyId !== trust.publisherKeyId || manifest.publisher?.fingerprint !== trust.publisherFingerprint) {
      throw new Error('备份 manifest 与信任头绑定不一致');
    }
    if (!backupTrustService.verifyManifest({
      publisherId: trust.publisherId,
      keyId: trust.publisherKeyId,
      fingerprint: trust.publisherFingerprint,
      manifestHash: trust.manifestHash,
      signature: trust.manifestSignature,
    })) throw new Error('备份 manifest 签名验证失败');
    if (!manifest.assets?.main || !manifest.assets.archive || !manifest.assets.ml_assets || !Array.isArray(manifest.mlFiles)) {
      throw new Error('备份 manifest 资产清单不完整');
    }
    if (manifest.mlFiles.length > MAX_ML_FILES) throw new Error('备份 ML 资产清单超过上限');
    return manifest;
  }

  private assetDescriptor(manifest: BackupManifest, role: BackupAssetRole) {
    return manifest.assets[role];
  }

  private verifyHeaderAsset(header: BackupHeader, manifest: BackupManifest): void {
    const descriptor = this.assetDescriptor(manifest, header.trust.assetRole);
    if (!descriptor || header.dbChecksum !== descriptor.sha256 || header.originalFileSize !== descriptor.size) {
      throw new Error(`备份 ${header.trust.assetRole} 头部与 manifest 资产摘要不一致`);
    }
    if (header.trust.assetRole !== 'ml_assets' && header.originalFileName !== descriptor.fileName) {
      throw new Error(`备份 ${header.trust.assetRole} 文件名与 manifest 不一致`);
    }
  }

  private decryptBackupFile(filePath: string, password: string): { buffer: Buffer; header: BackupHeader; manifest: BackupManifest } {
    const verify = this.verifyBackupIntegrity(filePath);
    if (!verify.valid) throw new Error(`备份文件完整性验证失败: ${verify.error}`);
    const raw = fs.readFileSync(filePath);
    const headerLength = raw.readUInt32BE(0);
    const header = this.deserializeHeader(raw.subarray(4, 4 + headerLength));
    const manifest = this.manifestFromHeader(header);
    const decipher = crypto.createDecipheriv(ALGORITHM, this.deriveKey(password, header.salt), header.iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(header.authTag);
    let decrypted: Buffer;
    try { decrypted = Buffer.concat([decipher.update(raw.subarray(4 + headerLength)), decipher.final()]); }
    catch { throw new Error('密码错误或备份文件已损坏，解密失败'); }
    if (decrypted.length !== header.originalFileSize || sha256(decrypted) !== header.dbChecksum) {
      throw new Error('解密后数据校验失败，备份文件可能已损坏');
    }
    this.verifyHeaderAsset(header, manifest);
    return { buffer: decrypted, header, manifest };
  }

  private validateStagedSqlite(stagePath: string, label: string, expectedVersion: number, requiredTables: string[]): number {
    if (!fs.existsSync(stagePath) || fs.statSync(stagePath).size <= 0) throw new Error(`${label} 文件不存在或为空`);
    const probe = new Database(stagePath, { readonly: true, fileMustExist: true });
    try {
      const integrity = probe.pragma('integrity_check', { simple: true }) as string;
      if (integrity !== 'ok') throw new Error(`${label} integrity_check=${integrity}`);
      const version = Number(probe.pragma('user_version', { simple: true }) || 0);
      if (!Number.isInteger(version) || version < 0 || version !== expectedVersion) throw new Error(`${label} user_version 与 manifest 不一致`);
      const tables = new Set((probe.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((row) => row.name));
      for (const table of requiredTables) if (!tables.has(table)) throw new Error(`${label} 缺少必需表: ${table}`);
      return version;
    } finally {
      probe.close();
      removeSidecars(stagePath);
    }
  }

  private writeMlTrustManifests(stageDir: string, files: MlFileMeta[], backupId: string, manifestHash: string): void {
    const groups = new Map<string, Array<{ rel_path: string; size: number; sha256: string }>>();
    for (const file of files) {
      const normalized = normalizeRelativePath(file.relPath);
      const parts = normalized.split('/');
      const group = parts.length > 1 ? parts[0] : '';
      const relative = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
      const list = groups.get(group) || [];
      list.push({ rel_path: relative, size: file.size, sha256: file.sha256 });
      groups.set(group, list);
    }
    for (const [group, entries] of groups) {
      const dir = group ? path.join(stageDir, group) : stageDir;
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, ML_TRUST_MANIFEST_NAME);
      const payload = canonicalJson({
        schema: ML_TRUST_MANIFEST_SCHEMA,
        version: 1,
        generated_at: new Date().toISOString(),
        backup_id: backupId,
        manifest_hash: manifestHash,
        files: entries.sort((a, b) => a.rel_path.localeCompare(b.rel_path)),
      });
      const temporary = `${target}.partial-${crypto.randomBytes(5).toString('hex')}`;
      fs.writeFileSync(temporary, payload, { flag: 'wx' });
      fs.renameSync(temporary, target);
    }
  }

  private parseMlPayload(payload: Buffer): { backupId: string; files: MlFileMeta[]; dataOffset: number } {
    if (payload.length < 4) throw new Error('ML 资产备份内容不完整');
    const manifestLength = payload.readUInt32BE(0);
    if (manifestLength <= 0 || 4 + manifestLength > payload.length) throw new Error('ML 资产 manifest 长度非法');
    let parsed: any;
    try { parsed = JSON.parse(payload.subarray(4, 4 + manifestLength).toString('utf8')); }
    catch { throw new Error('ML 资产 manifest 无法解析'); }
    if (parsed?.schema !== 'cognig.ml.payload.v2' || parsed.version !== 2 || typeof parsed.backup_id !== 'string' || !Array.isArray(parsed.files)) {
      throw new Error('ML 资产 manifest schema 不受支持');
    }
    if (parsed.files.length > MAX_ML_FILES) throw new Error('ML 资产 manifest 文件数量超过上限');
    const files: MlFileMeta[] = [];
    const seen = new Set<string>();
    for (const item of parsed.files) {
      const relPath = normalizeRelativePath(item?.rel_path);
      if (seen.has(relPath) || !isAllowedMlArtifact(relPath)) throw new Error(`ML 资产条目路径/类型非法: ${relPath}`);
      if (!Number.isSafeInteger(item.size) || item.size < 0 || !/^[0-9a-f]{64}$/.test(item.sha256)) throw new Error(`ML 资产条目字段非法: ${relPath}`);
      if (item.artifact_type !== 'json' && item.artifact_type !== 'joblib') throw new Error(`ML 资产类型非法: ${relPath}`);
      seen.add(relPath);
      files.push({ relPath, size: item.size, sha256: item.sha256, artifactType: item.artifact_type });
    }
    return { backupId: parsed.backup_id, files, dataOffset: 4 + manifestLength };
  }

  private prepareMlAssets(stageDir: string, backupPath: string, password: string, expected: BackupManifest, mainHeader: BackupHeader): number {
    const mlbakPath = backupPath.replace(/\.cdbenc$/, '') + '.mlbak';
    if (!fs.existsSync(mlbakPath)) throw new Error('未找到对应的 ML 资产备份文件（.mlbak）；为避免部分恢复已拒绝执行');
    const ml = this.decryptBackupFile(mlbakPath, password);
    const mlManifest = this.manifestFromHeader(ml.header, 'ml_assets');
    if (mlManifest.backupId !== expected.backupId || mlManifestHash(ml.header) !== mlManifestHash(mainHeader)) {
      throw new Error('ML 资产与主库不属于同一签名备份集');
    }
    if (canonicalJson(mlManifest) !== canonicalJson(expected)) throw new Error('ML 资产 manifest 与主库 manifest 不一致');
    const payloadManifest = this.parseMlPayload(ml.buffer);
    if (payloadManifest.backupId !== expected.backupId || canonicalJson(payloadManifest.files) !== canonicalJson(expected.mlFiles)) {
      throw new Error('ML 资产 payload 清单与签名 manifest 不一致');
    }
    fs.mkdirSync(stageDir, { recursive: true });
    let offset = payloadManifest.dataOffset;
    const seen = new Set<string>();
    for (const file of payloadManifest.files) {
      if (seen.has(file.relPath)) throw new Error(`ML 资产路径重复: ${file.relPath}`);
      seen.add(file.relPath);
      if (offset + file.size > ml.buffer.length) throw new Error(`ML 资产内容截断: ${file.relPath}`);
      const normalized = normalizeRelativePath(file.relPath);
      const target = path.join(stageDir, ...normalized.split('/'));
      if (!isInside(stageDir, target)) throw new Error(`ML 资产路径越界: ${file.relPath}`);
      const content = ml.buffer.subarray(offset, offset + file.size);
      if (sha256(content) !== file.sha256) throw new Error(`ML 资产文件哈希不匹配: ${file.relPath}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { flag: 'wx' });
      offset += file.size;
    }
    if (offset !== ml.buffer.length) throw new Error('ML 资产内容长度与 manifest 不一致');
    this.writeMlTrustManifests(stageDir, expected.mlFiles, expected.backupId, mainHeader.trust.manifestHash);
    return payloadManifest.files.length;
  }

  private validateMlDryRun(stageDir: string, files: MlFileMeta[]): void {
    // dry-run 只做清单、路径、文件类型和哈希检查；绝不在恢复前执行 pickle。
    for (const file of files) {
      const normalized = normalizeRelativePath(file.relPath);
      const target = path.join(stageDir, ...normalized.split('/'));
      if (!isInside(stageDir, target) || !fs.existsSync(target) || !fs.statSync(target).isFile()) throw new Error(`ML dry-run 文件缺失: ${file.relPath}`);
      if (!isAllowedMlArtifact(normalized) || fs.statSync(target).size !== file.size || sha256(fs.readFileSync(target)) !== file.sha256) {
        throw new Error(`ML dry-run 文件校验失败: ${file.relPath}`);
      }
    }
  }

  private manifestCompatible(manifest: BackupManifest): void {
    const currentVersion = this.migrationVersion(getDatabase());
    const currentMajor = appMajor(getAppVersion());
    if (manifest.product?.id !== 'cognig' || manifest.product.major !== currentMajor) throw new Error('备份产品主版本不兼容');
    if (!Number.isInteger(manifest.migration.mainVersion) || !Number.isInteger(manifest.migration.archiveVersion)
      || manifest.migration.mainVersion < 0 || manifest.migration.archiveVersion < 0
      || manifest.migration.mainVersion > currentVersion || manifest.migration.archiveVersion > currentVersion
      || currentVersion < manifest.migration.minSupported
      || manifest.migration.maxSupported < manifest.migration.mainVersion
      || manifest.migration.maxSupported < manifest.migration.archiveVersion) {
      throw new Error(`备份 migration 版本不兼容（当前=${currentVersion}，备份主库=${manifest.migration.mainVersion}，归档=${manifest.migration.archiveVersion}）`);
    }
  }

  async restoreBackup(password: string, actorName: string): Promise<RestoreResult> {
    const assets = this.newRestoreAssets();
    let state: RestorePhase = 'INIT';
    if (!password) return { success: false, error: '请输入备份密码', state, assets };
    try {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) return { success: false, error: '无法获取活动窗口', state, assets };
      const result = await dialog.showOpenDialog(win, {
        title: '选择加密备份文件',
        filters: [
          { name: '加密备份文件', extensions: ['cdbenc'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) return { success: false, error: '用户取消了恢复操作', state, assets };

      const backupPath = result.filePaths[0];
      const dbPath = getDatabasePath();
      const archivePath = getArchiveDatabasePath();
      const token = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const mainStage = `${dbPath}.restore-stage-quarantine-${token}`;
      const archiveStage = `${archivePath}.restore-stage-quarantine-${token}`;
      const mlDir = getMlModelsDirPath();
      const mlStage = `${mlDir}.restore-stage-quarantine-${token}`;
      const rollback: Record<RestoreAssetKey, string> = {
        main: `${dbPath}.restore-rollback-${token}`,
        archive: `${archivePath}.restore-rollback-${token}`,
        ml_assets: `${mlDir}.restore-rollback-${token}`,
      };
      const destinations: Record<RestoreAssetKey, string> = { main: dbPath, archive: archivePath, ml_assets: mlDir };
      const stages: Record<RestoreAssetKey, string> = { main: mainStage, archive: archiveStage, ml_assets: mlStage };
      const cleanupStage = () => {
        for (const [key, staged] of Object.entries(stages)) removePathAndSidecars(staged, key === 'ml_assets');
      };
      const rollbackAll = () => {
        closeDatabase();
        closeArchiveDatabase();
        for (const key of Object.keys(destinations) as RestoreAssetKey[]) {
          try {
            if (assets[key].swapped && fs.existsSync(destinations[key])) removePathAndSidecars(destinations[key], key === 'ml_assets');
            if (fs.existsSync(rollback[key])) movePathAndSidecars(rollback[key], destinations[key], key === 'ml_assets');
            assets[key].rolledBack = true;
            assets[key].phase = 'ROLLED_BACK';
          } catch (e) {
            assets[key].error = `回滚失败: ${(e as Error).message}`;
          }
        }
        try { initDatabase(dbPath); getArchiveDatabase(); } catch (e) { log.error(`[backup] 回滚后重连失败: ${e}`); }
      };

      try {
        const main = this.decryptBackupFile(backupPath, password);
        const manifest = main.manifest;
        if (main.header.trust.assetRole !== 'main') throw new Error('选择的备份文件不是主库资产');
        this.manifestCompatible(manifest);
        fs.writeFileSync(mainStage, main.buffer, { flag: 'wx' });
        this.validateStagedSqlite(mainStage, '主库 quarantine', manifest.migration.mainVersion, ['app_settings', 'users']);
        assets.main.prepared = true; assets.main.phase = 'QUARANTINED';

        const archiveBackupPath = backupPath.replace(/\.cdbenc$/, '.archive.cdbenc');
        if (!fs.existsSync(archiveBackupPath)) throw new Error('未找到对应的归档库备份文件；为避免部分恢复已拒绝执行');
        const archive = this.decryptBackupFile(archiveBackupPath, password);
        if (archive.header.trust.assetRole !== 'archive' || archive.manifest.backupId !== manifest.backupId || canonicalJson(archive.manifest) !== canonicalJson(manifest)) {
          throw new Error('归档库与主库不属于同一签名备份集');
        }
        fs.writeFileSync(archiveStage, archive.buffer, { flag: 'wx' });
        this.validateStagedSqlite(archiveStage, '归档库 quarantine', manifest.migration.archiveVersion, ['archived_audit_logs']);
        assets.archive.prepared = true; assets.archive.phase = 'QUARANTINED';

        this.prepareMlAssets(mlStage, backupPath, password, manifest, main.header);
        this.validateMlDryRun(mlStage, manifest.mlFiles);
        assets.ml_assets.prepared = true; assets.ml_assets.phase = 'QUARANTINED';
        state = 'VALIDATED';
        for (const key of Object.keys(assets) as RestoreAssetKey[]) assets[key].phase = 'VALIDATED';

        // 预审计在关闭正式库前完成；审计失败时没有任何资产已切换。
        auditRepository.writeAuditLog({
          action_code: 'BACKUP_RESTORE_PREFLIGHT',
          action_target_type: 'system',
          action_target_id: 0,
          operator_name: actorName,
          detail_json: JSON.stringify({ event: 'database_backup_restore_preflight', backup_file: path.basename(backupPath), backup_id: manifest.backupId, manifest_hash: main.header.trust.manifestHash }),
        });

        state = 'SWAPPING';
        for (const key of Object.keys(destinations) as RestoreAssetKey[]) {
          assets[key].phase = 'SWAPPING';
          closeDatabase();
          closeArchiveDatabase();
          if (fs.existsSync(destinations[key])) movePathAndSidecars(destinations[key], rollback[key], key === 'ml_assets');
          movePathAndSidecars(stages[key], destinations[key], key === 'ml_assets');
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
          operator_name: actorName,
          detail_json: JSON.stringify({ event: 'database_backup_restored', backup_file: path.basename(backupPath), backup_id: manifest.backupId, original_file: main.header.originalFileName, original_size: main.header.originalFileSize, checksum: main.header.dbChecksum, backup_created_at: main.header.createdAt, manifest_hash: main.header.trust.manifestHash }),
        });
        for (const key of Object.keys(rollback) as RestoreAssetKey[]) removePathAndSidecars(rollback[key], key === 'ml_assets');
        state = 'COMMITTED';
        for (const key of Object.keys(assets) as RestoreAssetKey[]) assets[key].phase = 'COMMITTED';
        return { success: true, state, assets };
      } catch (error) {
        const message = (error as Error).message;
        state = (Object.keys(assets) as RestoreAssetKey[]).some((key) => assets[key].swapped) ? 'ROLLED_BACK' : 'FAILED';
        for (const key of Object.keys(assets) as RestoreAssetKey[]) {
          if (!assets[key].error) assets[key].error = message;
          if (assets[key].swapped) assets[key].phase = 'ROLLED_BACK';
        }
        if ((Object.keys(assets) as RestoreAssetKey[]).some((key) => assets[key].swapped)) rollbackAll();
        cleanupStage();
        return { success: false, error: `恢复失败，已回滚整套资产: ${message}`, state, assets };
      }
    } catch (err) {
      return { success: false, error: `恢复失败: ${(err as Error).message}`, state, assets };
    }
  }

  /** 在启动前清理/恢复上一次崩溃留下的精确命名 quarantine/rollback。 */
  recoverInterruptedRestores(): void {
    const recover = (destination: string, recursive: boolean) => {
      const parent = path.dirname(destination);
      const base = path.basename(destination);
      if (!fs.existsSync(parent)) return;
      for (const entry of fs.readdirSync(parent)) {
        if (entry.startsWith(`${base}.restore-rollback-`)) {
          const rollback = path.join(parent, entry);
          if (!fs.existsSync(destination)) {
            try { movePathAndSidecars(rollback, destination, recursive); } catch (e) { log.warn(`[backup] 无法恢复 rollback ${rollback}: ${(e as Error).message}`); }
          } else {
            removePathAndSidecars(rollback, recursive);
          }
        }
        if (entry.startsWith(`${base}.restore-stage-quarantine-`)) {
          removePathAndSidecars(path.join(parent, entry), recursive);
        }
      }
    };
    try {
      recover(getDatabasePath(), false);
      recover(getArchiveDatabasePath(), false);
      recover(getMlModelsDirPath(), true);
    } catch (e) {
      log.warn(`[backup] 恢复遗留 quarantine 处理失败: ${(e as Error).message}`);
    }
  }

  /** 在 sibling（.cdbenc 路径）旁边创建 .mlbak ML 资产加密备份。 */
  createMlAssetsBackup(siblingCdbenc: string, password: string, context?: MlBackupContext): void {
    const mlbakPath = siblingCdbenc.replace(/\.cdbenc$/, '') + '.mlbak';
    if (context) {
      this.writeEncryptedPayload(mlbakPath, password, { fileName: 'ml-assets-bundle', size: context.payload.length, checksum: context.checksum, buffer: context.payload }, 'ml_assets', context.trust);
      return;
    }
    // 保留旧的公开方法兼容性：独立调用也必须生成签名清单，不再写无签名 v1 .mlbak。
    const files = this.readMlSnapshot();
    const backupId = crypto.randomUUID();
    const payload = this.buildMlPayload(backupId, files);
    const emptyDb: DatabaseSnapshot = { fileName: 'detached', size: 1, checksum: sha256(Buffer.from('d')), buffer: Buffer.from('d'), migrationVersion: 0 };
    const contextManifest = this.createSignedManifest(backupId, new Date().toISOString(), emptyDb, emptyDb, payload, files, path.basename(mlbakPath));
    this.writeEncryptedPayload(mlbakPath, password, { fileName: 'ml-assets-bundle', size: payload.length, checksum: sha256(payload), buffer: payload }, 'ml_assets', this.trustMetadata('ml_assets', contextManifest));
  }

  verifyBackupIntegrity(filePath: string): BackupVerifyResult {
    try {
      if (!fs.existsSync(filePath)) return { valid: false, header: null, error: '备份文件不存在' };
      const buffer = fs.readFileSync(filePath);
      if (buffer.length < 8) return { valid: false, header: null, error: '备份文件格式无效（文件过小）' };
      const headerLength = buffer.readUInt32BE(0);
      if (headerLength === 0 || headerLength > MAX_HEADER_LENGTH) return { valid: false, header: null, error: '备份文件格式无效（头部长度异常）' };
      if (buffer.length < 4 + headerLength + 1) return { valid: false, header: null, error: '备份文件格式无效（头部不完整）' };
      const header = this.deserializeHeader(buffer.subarray(4, 4 + headerLength));
      if (!header.magic.equals(BACKUP_MAGIC)) return { valid: false, header: null, error: '备份文件格式无效（魔术字节不匹配）' };
      if (header.version !== BACKUP_VERSION) return { valid: false, header: null, error: `不支持的备份版本: ${header.version}` };
      if (!Number.isInteger(header.originalFileSize) || header.originalFileSize <= 0 || header.originalFileSize > MAX_DB_SIZE) return { valid: false, header: null, error: '备份文件格式无效（原始文件大小超出合理范围）' };
      const expectedSize = 4 + headerLength + header.originalFileSize;
      if (buffer.length !== expectedSize) return { valid: false, header: null, error: `文件大小不匹配: 预期${expectedSize}字节, 实际${buffer.length}字节` };
      const manifest = this.manifestFromHeader(header);
      this.verifyHeaderAsset(header, manifest);
      return {
        valid: true,
        header: {
          originalFileName: header.originalFileName,
          originalFileSize: header.originalFileSize,
          dbChecksum: header.dbChecksum,
          createdAt: header.createdAt,
          appVersion: header.appVersion,
          assetRole: header.trust.assetRole,
          backupId: header.trust.backupId,
          manifestHash: header.trust.manifestHash,
          publisherId: header.trust.publisherId,
          publisherKeyId: header.trust.publisherKeyId,
          publisherFingerprint: header.trust.publisherFingerprint,
        },
        error: null,
      };
    } catch (err) {
      return { valid: false, header: null, error: `验证失败: ${(err as Error).message}` };
    }
  }

  private serializeHeader(header: BackupHeader): Buffer {
    const parts: Buffer[] = [header.magic];
    const versionBuf = Buffer.alloc(2); versionBuf.writeUInt16BE(header.version, 0); parts.push(versionBuf);
    parts.push(this.serializeLengthPrefixed(header.salt));
    parts.push(this.serializeLengthPrefixed(header.iv));
    parts.push(this.serializeLengthPrefixed(header.authTag));
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.originalFileName, 'utf8')));
    const sizeBuf = Buffer.alloc(8); sizeBuf.writeBigUInt64BE(BigInt(header.originalFileSize), 0); parts.push(sizeBuf);
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.dbChecksum, 'utf8')));
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.createdAt, 'utf8')));
    parts.push(this.serializeLengthPrefixed(Buffer.from(header.appVersion, 'utf8')));
    parts.push(this.serializeLengthPrefixed(Buffer.from(canonicalJson(header.trust), 'utf8')));
    return Buffer.concat(parts);
  }

  private deserializeHeader(buffer: Buffer): BackupHeader {
    let offset = 0;
    const read = (label: string): Buffer => {
      if (offset + 4 > buffer.length) throw new Error(`头部缺少 ${label} 长度`);
      const length = buffer.readUInt32BE(offset); offset += 4;
      if (length > buffer.length - offset) throw new Error(`头部 ${label} 长度越界`);
      const value = buffer.subarray(offset, offset + length); offset += length; return value;
    };
    if (buffer.length < BACKUP_MAGIC.length + 2) throw new Error('头部过短');
    const magic = buffer.subarray(offset, offset + BACKUP_MAGIC.length); offset += BACKUP_MAGIC.length;
    const version = buffer.readUInt16BE(offset); offset += 2;
    const salt = read('salt'); const iv = read('iv'); const authTag = read('authTag');
    const originalFileName = read('fileName').toString('utf8');
    if (offset + 8 > buffer.length) throw new Error('头部缺少原始文件大小');
    const originalFileSize = Number(buffer.readBigUInt64BE(offset)); offset += 8;
    const dbChecksum = read('checksum').toString('utf8');
    const createdAt = read('createdAt').toString('utf8');
    const appVersion = read('appVersion').toString('utf8');
    const trustRaw = read('trust');
    let trust: BackupTrustMetadata;
    try { trust = JSON.parse(trustRaw.toString('utf8')) as BackupTrustMetadata; } catch { throw new Error('头部 trust 无法解析'); }
    return { magic, version, salt, iv, authTag, originalFileName, originalFileSize, dbChecksum, createdAt, appVersion, trust };
  }

  private serializeLengthPrefixed(data: Buffer): Buffer {
    const lengthBuf = Buffer.alloc(4); lengthBuf.writeUInt32BE(data.length, 0); return Buffer.concat([lengthBuf, data]);
  }
}

function mlManifestHash(header: BackupHeader): string {
  return header.trust?.manifestHash || '';
}

export const backupService = new BackupService();
