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
import { getMlModelsDir as getMlModelsDirPath } from '../main/ml-paths';
import { ReasonedError, classifyFailure } from '../main/ipc-failure-reason';
import { protectedSettingsSecretService, type BackupKeyring } from './protected-settings-secret-service';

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
// Node fs.readFile/Buffer 的单文件可靠上限低于旧的 4 GiB 声明；体积门必须在分配前成立。
const MAX_NODE_READFILE_SIZE = (2 * 1024 * 1024 * 1024) - 1;
const MAX_ASSET_PAYLOAD_SIZE = MAX_NODE_READFILE_SIZE - MAX_HEADER_LENGTH - 4;
const MAX_ML_FILES = 5000;
const MAX_RESTORE_JOURNAL_SIZE = 2 * 1024 * 1024;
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

interface ParsedSemver { major: number; minor: number; patch: number; prerelease: string[] }

function parseSemver(value: string): ParsedSemver | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ? match[4].split('.') : [] };
}

function compareSemver(left: ParsedSemver, right: ParsedSemver): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return left.prerelease.length === right.prerelease.length ? 0 : (left.prerelease.length === 0 ? 1 : -1);
  }
  const count = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < count; i += 1) {
    const a = left.prerelease[i]; const b = right.prerelease[i];
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1;
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a); const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) return Number(a) < Number(b) ? -1 : 1;
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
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

function pathEntryExists(target: string): boolean {
  try { fs.lstatSync(target); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * V6.7 J75：`ml/models` 被别的进程按住时 `renameSync` 抛 `EPERM`，
 * 实测**偶发，复跑即 `COMMITTED`**——也就是说这是一个短暂占用，本来就该自己重试，
 * 而不是把 `EPERM: operation not permitted, rename …` 原样丢给使用者。
 *
 * ⚠ 判定只认 Node 挂在错误对象上的 `err.code`（结构化属性），不按 message 文本猜。
 * ⚠ 重试是**幂等**的：`rename` 要么发生要么没发生，没有"做了一半"的中间态。
 */
const RENAME_RETRY_DELAYS_MS = [150, 300, 600];

function sleepSync(ms: number): void {
  // 主进程此处本来就是同步流程（数据库已关闭、资产正在换位），不能让出事件循环。
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(source: string, target: string): void {
  let attempt = 0;
  for (;;) {
    try {
      fs.renameSync(source, target);
      return;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const locked = typeof code === 'string' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'ENOTEMPTY');
      if (!locked || attempt >= RENAME_RETRY_DELAYS_MS.length) {
        if (!locked) throw error;
        throw new ReasonedError(
          'ASSET_LOCKED',
          `「${path.basename(source)}」正被其他程序占用，重试 ${RENAME_RETRY_DELAYS_MS.length} 次后仍无法替换`,
          { errno: code, source, target, attempts: attempt + 1 },
        );
      }
      sleepSync(RENAME_RETRY_DELAYS_MS[attempt]);
      attempt += 1;
    }
  }
}

function movePathAndSidecars(source: string, target: string, recursive: boolean): void {
  renameWithRetry(source, target);
  if (recursive) return;
  for (const suffix of ['-wal', '-shm']) {
    const sourceSidecar = `${source}${suffix}`;
    if (fs.existsSync(sourceSidecar)) renameWithRetry(sourceSidecar, `${target}${suffix}`);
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
  /** V6.7 J71：已退役字段。旧备份里还有，新备份不再写；读取方一律忽略。 */
  publisher?: unknown;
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

/**
 * 备份头里的**完整性绑定**信息。
 *
 * V6.7 J71（D2 = ④ 去掉签名层）：这里原本还带着发布者身份与 Ed25519 签名
 * （`publisherId` / `publisherKeyId` / `publisherFingerprint` / `manifestSignature`），
 * 验签要用**本机**信任锚——而锚和它的解密主密钥（`Local State`）都在 userData 里、
 * 清数据卸载一起删掉 ⇒ **换机/重装这个唯一有意义的灾备场景下，备份永远恢复不了**。
 *
 * 裁定按产品实际形态做减法：本产品不分发、不外流，拿到备份而没有软件也没有用处，
 * 因此**不需要"谁签发的"这一层**。保留下来的是真正会出事的那一类：
 * 文件截断、拷贝不全、三个文件版本不配套——由 `manifestHash` + manifest 里的
 * 逐文件 sha256 交叉校验拦住；密文被改动则连 GCM 解密都过不去。
 *
 * ⚠ 旧备份（带 publisher/signature 字段）**照常能恢复**：那些字段现在只是被忽略，
 * `manifestJson` 原样保存，hash 与 canonical 校验不受影响。
 */
interface BackupTrustMetadata {
  schema: 'cognig.backup.header-trust.v2';
  assetRole: BackupAssetRole;
  backupId: string;
  manifestHash: string;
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

/**
 * ⚠ V6.7 J74：`error` 里**只放原因，不放措辞前缀**。
 *
 * 原实现返回的是 `恢复失败: ${message}`，而渲染层又拼一次 `t('恢复失败：')`，
 * 于是用户看到「恢复失败：恢复失败: …」。前缀属于展示层——同一句原因在 toast、
 * 在日志、在审计里该配什么措辞是各自的事，服务层不替它们决定。
 * 这样双前缀在结构上就不可能再出现，而不是靠"记得别重复拼"。
 *
 * `reasonCode` 是机器可判定的码，渲染层据它查人话表并给出下一步入口（J72）。
 */
type RestoreResult = {
  success: boolean;
  /** 失败原因**正文**，不含「恢复失败：」这类前缀。 */
  error?: string;
  /** 失败原因码；成功时省略。 */
  reasonCode?: string;
  /** 用户取消文件对话框——不是失败，渲染层应当静默返回。 */
  canceled?: boolean;
  state: RestorePhase;
  assets: Record<RestoreAssetKey, RestoreAssetStatus>;
};

type RestoreJournalPhase = 'VALIDATED' | 'SWAPPING' | 'POST_SWAP_VALIDATED' | 'COMMITTED' | 'ROLLING_BACK' | 'ROLLED_BACK' | 'ROLLBACK_FAILED';
type RestoreJournalAssetState = 'PREPARED' | 'ORIGINAL_MOVE_INTENT' | 'ORIGINAL_MOVED' | 'STAGE_MOVE_INTENT' | 'SWAPPED' | 'ROLLBACK_MOVE_INTENT' | 'ROLLED_BACK';

interface RestoreJournalAsset {
  destination: string;
  stage: string;
  rollback: string;
  recursive: boolean;
  hadOriginal: boolean;
  state: RestoreJournalAssetState;
  error?: string;
}

interface RestoreJournal {
  schema: 'cognig.bundle-restore-journal.v1';
  version: 1;
  restoreId: string;
  backupId: string;
  manifestHash: string;
  phase: RestoreJournalPhase;
  sequence: number;
  createdAt: string;
  updatedAt: string;
  assets: Record<RestoreAssetKey, RestoreJournalAsset>;
  lastError?: string;
}

interface ManifestContext {
  manifest: BackupManifest;
  manifestJson: string;
  /** manifest 自身的 sha256，写进每个资产头做交叉绑定（三个文件必须来自同一次备份）。 */
  manifestHash: string;
}

interface MlBackupContext {
  trust: BackupTrustMetadata;
  payload: Buffer;
  checksum: string;
}

interface BackupLocalSettings {
  version: 1;
  keyrings: BackupKeyring[];
  backupPassword: string | null;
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

  private async snapshotDatabase(): Promise<DatabaseSnapshot & { localSettings: BackupLocalSettings }> {
    const dbPath = getDatabasePath();
    const fileName = path.basename(dbPath);
    const migrationVersion = this.migrationVersion(getDatabase());
    const tmpPath = path.join(app.getPath('temp'), `cdb-snapshot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
    try {
      await getDatabase().backup(tmpPath);
      const snapshot = new Database(tmpPath, { readonly: true, fileMustExist: true });
      let localSettings: BackupLocalSettings;
      try {
        const password = snapshot.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?')
          .get(BACKUP_PASSWORD_SETTING_KEY) as { setting_value: string } | undefined;
        const stored = password?.setting_value;
        localSettings = {
          version: 1,
          keyrings: protectedSettingsSecretService.exportBackupKeyrings(snapshot),
          backupPassword: !stored ? null : stored.startsWith('plain:')
            ? stored.slice('plain:'.length) : decryptLocalSecret(stored, 'backup-password'),
        };
      } finally {
        snapshot.close();
      }
      const buffer = fs.readFileSync(tmpPath);
      return { fileName, size: buffer.length, checksum: sha256(buffer), buffer, migrationVersion, localSettings };
    } finally {
      removePathAndSidecars(tmpPath, false);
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

  private listMlModelFiles(modelsDir: string): Array<{ relPath: string; absPath: string; size: number; artifactType: 'json' | 'joblib' }> {
    const results: Array<{ relPath: string; absPath: string; size: number; artifactType: 'json' | 'joblib' }> = [];
    if (!fs.existsSync(modelsDir)) return results;
    const rootStat = fs.lstatSync(modelsDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('ML 资产根目录不是普通目录或属于 reparse point');
    let totalSize = 0;
    const walk = (dir: string, rel: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        const rel2 = rel ? `${rel}/${entry.name}` : entry.name;
        const stat = fs.lstatSync(abs);
        if (entry.isSymbolicLink() || stat.isSymbolicLink()) throw new Error(`ML 资产目录包含符号链接/reparse，已拒绝: ${rel2}`);
        if (stat.isDirectory()) walk(abs, rel2);
        else if (stat.isFile()) {
          if (entry.name === ML_TRUST_MANIFEST_NAME) continue;
          if (!isAllowedMlArtifact(rel2)) throw new Error(`ML 资产扩展名/路径不在白名单内: ${rel2}`);
          if (!Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > MAX_ASSET_PAYLOAD_SIZE) {
            throw new Error(`ML 资产单文件体积超过读取上限: ${rel2}`);
          }
          totalSize += stat.size;
          if (!Number.isSafeInteger(totalSize) || totalSize > MAX_ASSET_PAYLOAD_SIZE) throw new Error('ML 资产总量超过读取上限');
          results.push({ relPath: rel2, absPath: abs, size: stat.size, artifactType: path.posix.extname(rel2).toLowerCase() === '.json' ? 'json' : 'joblib' });
        } else throw new Error(`ML 资产包含非普通文件，已拒绝: ${rel2}`);
      }
    };
    walk(modelsDir, '');
    if (results.length > MAX_ML_FILES) throw new Error(`ML 资产文件数量超过上限 ${MAX_ML_FILES}`);
    return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  private readMlSnapshot(): MlFileSnapshot[] {
    const files = this.listMlModelFiles(getMlModelsDirPath());
    // 在读取任何模型字节前，把 payload manifest 的固定开销也计入总量门。
    const projectedManifest = canonicalJson({
      schema: 'cognig.ml.payload.v2', version: 2, backup_id: '00000000-0000-4000-8000-000000000000',
      files: files.map((file) => ({ rel_path: file.relPath, size: file.size, sha256: '0'.repeat(64), artifact_type: file.artifactType })),
    });
    const projectedSize = 4 + Buffer.byteLength(projectedManifest, 'utf8') + files.reduce((sum, file) => sum + file.size, 0);
    if (!Number.isSafeInteger(projectedSize) || projectedSize > MAX_ASSET_PAYLOAD_SIZE) throw new Error('ML 资产 payload 总体积超过读取上限');
    return files.map((file) => {
      // 缩小预检到读取间的替换窗口：对即将读取的同一路径再次核对普通文件与大小。
      const stat = fs.lstatSync(file.absPath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.size) throw new Error(`ML 资产在读取前发生替换: ${file.relPath}`);
      const buffer = fs.readFileSync(file.absPath);
      return {
        ...file,
        buffer,
        sha256: sha256(buffer),
      };
    });
  }

  private buildMlPayload(backupId: string, files: MlFileSnapshot[], localSettings?: BackupLocalSettings): Buffer {
    const payloadManifest = {
      schema: 'cognig.ml.payload.v2',
      version: 2,
      backup_id: backupId,
      ...(localSettings ? { local_settings: localSettings } : {}),
      files: files.map(({ relPath, size, sha256: digest, artifactType }) => ({
        rel_path: relPath,
        size,
        sha256: digest,
        artifact_type: artifactType,
      })),
    };
    const manifestBuffer = Buffer.from(canonicalJson(payloadManifest), 'utf8');
    const lengthBytes = 4 + manifestBuffer.length + files.reduce((sum, file) => sum + file.size, 0);
    if (lengthBytes > MAX_ASSET_PAYLOAD_SIZE) throw new Error('备份 ML 与密钥环载荷总体积超过上限');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(manifestBuffer.length, 0);
    return Buffer.concat([length, manifestBuffer, ...files.map((file) => file.buffer)]);
  }

  private createManifestContext(
    backupId: string,
    createdAt: string,
    main: DatabaseSnapshot,
    archive: DatabaseSnapshot,
    mlPayload: Buffer,
    mlFiles: MlFileSnapshot[],
    mlFileName: string,
  ): ManifestContext {
    const appVersion = getAppVersion();
    const maxSupported = Math.max(main.migrationVersion, archive.migrationVersion, 0);
    const manifest: BackupManifest = {
      schema: 'cognig.backup.manifest.v2',
      manifestVersion: 2,
      backupId,
      formatVersion: 2,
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
    return { manifest, manifestJson, manifestHash: sha256(manifestJson) };
  }

  private trustMetadata(role: BackupAssetRole, context: ManifestContext): BackupTrustMetadata {
    return {
      schema: 'cognig.backup.header-trust.v2',
      assetRole: role,
      backupId: context.manifest.backupId,
      manifestHash: context.manifestHash,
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
    if (!Number.isSafeInteger(payload.size) || payload.size <= 0 || payload.size > MAX_ASSET_PAYLOAD_SIZE) {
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

  /**
   * V6.7 J73：一次备份产出的**三个文件**——它们必须一起保管，缺任何一个恢复都会被拒绝
   * （产品对缺文件 fail-closed，这点是对的）。
   *
   * 命名规则此前在四处各写一遍（写入、轮转清理、恢复的归档分支、恢复的 ML 分支）。
   * 收口成唯一入口：改名规则漂移会让"写的时候叫 A、恢复的时候找 B"，
   * 而那类故障要到真的恢复时才暴露。
   */
  backupSetPaths(mainPath: string): { main: string; archive: string; ml: string } {
    return {
      main: mainPath,
      archive: mainPath.replace(/\.cdbenc$/, '.archive.cdbenc'),
      ml: `${mainPath.replace(/\.cdbenc$/, '')}.mlbak`,
    };
  }

  async createBackup(password: string, actorName: string): Promise<{ success: boolean; filePath?: string; files?: string[]; error?: string }> {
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
      const set = this.backupSetPaths(result.filePath);
      // J73：把三个文件一并告诉调用方——界面要能当场把"这三个必须一起保管"说给用户听。
      return { success: true, filePath: result.filePath, files: [set.main, set.archive, set.ml] };
    } catch (err) {
      return { success: false, error: `备份失败: ${(err as Error).message}` };
    }
  }

  private async writeEncryptedBackup(targetFilePath: string, password: string, actorName: string, verifyBeforeClear = false): Promise<void> {
    const archiveBackupPath = this.backupSetPaths(targetFilePath).archive;
    const mlBackupPath = targetFilePath.replace(/\.cdbenc$/, '') + '.mlbak';
    const outputs = [targetFilePath, archiveBackupPath, mlBackupPath];
    if (outputs.some((file) => fs.existsSync(file))) throw new Error('目标备份三件套已有文件；已拒绝覆盖');
    const main = await this.snapshotDatabase();
    const archive = await this.snapshotArchiveDatabase();
    const mlFiles = this.readMlSnapshot();
    const backupId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const mlPayload = this.buildMlPayload(backupId, mlFiles, main.localSettings);
    const manifestContext = this.createManifestContext(
      backupId,
      createdAt,
      main,
      archive,
      mlPayload,
      mlFiles,
      path.basename(mlBackupPath),
    );

    try {
      this.writeEncryptedPayload(targetFilePath, password, main, 'main', this.trustMetadata('main', manifestContext));
      this.writeEncryptedPayload(archiveBackupPath, password, archive, 'archive', this.trustMetadata('archive', manifestContext));
      this.createMlAssetsBackup(targetFilePath, password, {
        trust: this.trustMetadata('ml_assets', manifestContext),
        payload: mlPayload,
        checksum: sha256(mlPayload),
      });

      // 破坏性清理前逐份回读密文。仅检查文件头不能发现密文损坏或三件套混用。
      if (verifyBeforeClear) {
        for (const [file, role] of [[targetFilePath, 'main'], [archiveBackupPath, 'archive'], [mlBackupPath, 'ml_assets']] as const) {
          const { trust } = this.decryptBackupFile(file, password).header;
          if (trust.assetRole !== role || trust.backupId !== backupId || trust.manifestHash !== manifestContext.manifestHash) {
            throw new Error('清库前备份三件套不一致');
          }
        }
      }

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
          manifest_hash: manifestContext.manifestHash,
        }),
      });
    } catch (error) {
      // 文件系统与 SQLite 无法组成同一事务；审计或任一写入失败时删除本次新建的
      // 全部输出，绝不留下“看似完整但没有审计收据”的备份集。
      for (const output of outputs) removePathAndSidecars(output, false);
      throw error;
    }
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
      const db = getDatabase();
      db.transaction(() => {
        settingsRepository.set(BACKUP_PASSWORD_SETTING_KEY, stored.value);
        auditRepository.writeAuditLog({
          action_code: 'BACKUP_PASSWORD_SET',
          action_target_type: 'system',
          action_target_id: 0,
          operator_name: actorName,
          detail_json: JSON.stringify({ event: 'backup_password_set', storage_mode: stored.mode }),
        }, db);
      })();
      return { success: true };
    } catch (e) {
      return { success: false, error: '保存备份密码失败：' + (e as Error).message };
    }
  }

  getStoredPassword(): string | null {
    return this.readStoredPassword(true);
  }

  private readStoredPassword(migrateLegacy: boolean): string | null {
    const stored = settingsRepository.get(BACKUP_PASSWORD_SETTING_KEY);
    if (!stored) return null;
    try {
      if (stored.startsWith('plain:')) {
        const legacy = Buffer.from(stored.slice(6), 'base64').toString('utf8');
        if (this.validatePasswordStrength(legacy)) throw new Error('历史备份密码格式无效');
        if (!migrateLegacy) return legacy;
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
    // Q-229：其他机器的密文或损坏的密文不算可用；状态查询不得迁移历史口令。
    return !!this.readStoredPassword(false);
  }

  /** 清库前的加密三件套独立于定时备份轮换。 */
  async createPreClearBackup(actorName: string): Promise<{ success: boolean; filePath?: string; error?: string }> {
    try {
      const password = this.getStoredPassword();
      if (!password || this.validatePasswordStrength(password)) return { success: false, error: '请先设置可用的统一备份密码' };
      const directory = (settingsRepository.get('backup_path') || '').trim()
        || path.join(app.getPath('desktop'), 'chemical-decision-backups');
      fs.mkdirSync(directory, { recursive: true });
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filePath = path.join(directory, `pre-clear-backup-${timestamp}-${crypto.randomUUID()}${BACKUP_FILE_EXTENSION}`);
      await this.writeEncryptedBackup(filePath, password, actorName, true);
      return { success: true, filePath };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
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

  private restoreJournalPath(): string {
    return path.join(path.dirname(getDatabasePath()), '.cognig-bundle-restore-journal.v1.json');
  }

  /**
   * journal 位于待替换数据库之外。每次状态转换都先写临时文件、fsync，再以 rename
   * 原子替换旧版本；崩溃最多留下 .next，旧 journal 仍是可恢复的保守状态。
   */
  private persistRestoreJournal(journal: RestoreJournal): void {
    journal.sequence += 1;
    journal.updatedAt = new Date().toISOString();
    const target = this.restoreJournalPath();
    const temporary = `${target}.next`;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let fd: number | null = null;
    try {
      fd = fs.openSync(temporary, 'w');
      fs.writeFileSync(fd, canonicalJson(journal), 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(temporary, target);
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch { /* no-op */ }
      try { fs.rmSync(temporary, { force: true }); } catch { /* no-op */ }
    }
  }

  private parseRestoreJournalFile(source: string): RestoreJournal {
    const stat = fs.lstatSync(source);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > MAX_RESTORE_JOURNAL_SIZE) {
      throw new Error(`恢复 journal 不是受支持的普通文件或体积非法，拒绝启动: ${source}`);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(source, 'utf8')); }
    catch (e) { throw new Error(`恢复 journal 损坏，拒绝启动: ${(e as Error).message}`); }
    const journal = parsed as Partial<RestoreJournal>;
    const destinations: Record<RestoreAssetKey, string> = {
      main: getDatabasePath(),
      archive: getArchiveDatabasePath(),
      ml_assets: getMlModelsDirPath(),
    };
    const validPhases: RestoreJournalPhase[] = ['VALIDATED', 'SWAPPING', 'POST_SWAP_VALIDATED', 'COMMITTED', 'ROLLING_BACK', 'ROLLED_BACK', 'ROLLBACK_FAILED'];
    if (journal.schema !== 'cognig.bundle-restore-journal.v1' || journal.version !== 1
      || typeof journal.restoreId !== 'string' || !/^[0-9]+-[0-9a-f]{8}$/.test(journal.restoreId)
      || typeof journal.backupId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(journal.backupId)
      || typeof journal.manifestHash !== 'string' || !/^[0-9a-f]{64}$/.test(journal.manifestHash)
      || !journal.phase || !validPhases.includes(journal.phase)
      || !journal.assets || canonicalJson(Object.keys(journal.assets).sort()) !== canonicalJson(['archive', 'main', 'ml_assets'])
      || !Number.isSafeInteger(journal.sequence) || (journal.sequence as number) < 0) {
      throw new Error('恢复 journal schema/字段非法，拒绝启动');
    }
    for (const key of Object.keys(destinations) as RestoreAssetKey[]) {
      const asset = journal.assets[key];
      const recursive = key === 'ml_assets';
      const expectedStage = `${destinations[key]}.restore-stage-quarantine-${journal.restoreId}`;
      const expectedRollback = `${destinations[key]}.restore-rollback-${journal.restoreId}`;
      if (!asset || asset.destination !== destinations[key] || asset.stage !== expectedStage
        || asset.rollback !== expectedRollback || asset.recursive !== recursive
        || typeof asset.hadOriginal !== 'boolean'
        || !['PREPARED', 'ORIGINAL_MOVE_INTENT', 'ORIGINAL_MOVED', 'STAGE_MOVE_INTENT', 'SWAPPED', 'ROLLBACK_MOVE_INTENT', 'ROLLED_BACK'].includes(asset.state)) {
        throw new Error(`恢复 journal ${key} 路径或状态非法，拒绝启动`);
      }
    }
    return journal as RestoreJournal;
  }

  private readRestoreJournal(): RestoreJournal | null {
    const target = this.restoreJournalPath();
    const pending = `${target}.next`;
    const hasTarget = pathEntryExists(target);
    const hasPending = pathEntryExists(pending);
    if (!hasTarget && !hasPending) return null;

    if (!hasTarget) {
      // 首次 journal 已完成 write+fsync、但在 rename 前硬崩溃：严格验证 .next 后
      // 原子接管为正式 journal。此时尚未开始任何 swap，可按 VALIDATED 状态保守回滚。
      const adopted = this.parseRestoreJournalFile(pending);
      fs.renameSync(pending, target);
      return adopted;
    }

    const current = this.parseRestoreJournalFile(target);
    if (hasPending) {
      // 两者并存意味着更新 journal 在 rename 前崩溃。旧 target 是最后明确持久化状态，
      // 必须据它保守回滚；但 .next 仍需完整验证，不能把损坏/链接文件静默删除。
      const next = this.parseRestoreJournalFile(pending);
      if (next.restoreId !== current.restoreId || next.backupId !== current.backupId
        || next.manifestHash !== current.manifestHash || next.sequence <= current.sequence) {
        throw new Error('恢复 journal 与 .next 身份或序列不一致，拒绝启动');
      }
      fs.rmSync(pending);
      if (pathEntryExists(pending)) throw new Error('恢复 journal .next 清理失败，拒绝启动');
    }
    return current;
  }

  private removeRestoreJournal(): void {
    fs.rmSync(this.restoreJournalPath(), { force: true });
    fs.rmSync(`${this.restoreJournalPath()}.next`, { force: true });
  }

  private removeRestoreArtifactStrict(target: string, recursive: boolean): void {
    removePathAndSidecars(target, recursive);
    if (fs.existsSync(target) || (!recursive && (fs.existsSync(`${target}-wal`) || fs.existsSync(`${target}-shm`)))) {
      throw new Error(`恢复工件清理失败: ${target}`);
    }
  }

  private cleanupCommittedRestore(journal: RestoreJournal): void {
    for (const key of Object.keys(journal.assets) as RestoreAssetKey[]) {
      const asset = journal.assets[key];
      this.removeRestoreArtifactStrict(asset.stage, asset.recursive);
      this.removeRestoreArtifactStrict(asset.rollback, asset.recursive);
    }
    this.removeRestoreJournal();
  }

  /** 非显式 COMMITTED 的 bundle 一律恢复到 journal 记录的三资产原状态。 */
  private rollbackRestoreJournal(journal: RestoreJournal): void {
    closeDatabase();
    closeArchiveDatabase();
    journal.phase = 'ROLLING_BACK';
    this.persistRestoreJournal(journal);
    let failure: Error | null = null;
    for (const key of ['ml_assets', 'archive', 'main'] as RestoreAssetKey[]) {
      const asset = journal.assets[key];
      try {
        if (asset.state === 'ROLLED_BACK') {
          if (asset.hadOriginal !== fs.existsSync(asset.destination) || fs.existsSync(asset.rollback)) {
            throw new Error('已记录回滚状态与文件系统不一致');
          }
          continue;
        }
        if (asset.hadOriginal) {
          if (fs.existsSync(asset.rollback)) {
            asset.state = 'ROLLBACK_MOVE_INTENT';
            this.persistRestoreJournal(journal);
            if (fs.existsSync(asset.destination)) this.removeRestoreArtifactStrict(asset.destination, asset.recursive);
            movePathAndSidecars(asset.rollback, asset.destination, asset.recursive);
          } else if (asset.state === 'PREPARED' || asset.state === 'ORIGINAL_MOVE_INTENT') {
            if (!fs.existsSync(asset.destination)) throw new Error('原资产与 rollback 均缺失');
          } else if (asset.state === 'ROLLBACK_MOVE_INTENT' && fs.existsSync(asset.destination)) {
            // 上次进程可能已完成 rollback -> destination，只在状态落盘前崩溃。
          } else {
            throw new Error('需要原资产但 rollback 证据缺失');
          }
          if (!fs.existsSync(asset.destination)) throw new Error('原资产恢复后仍不存在');
        } else {
          if (fs.existsSync(asset.rollback)) throw new Error('journal 声明无原资产但发现 rollback');
          asset.state = 'ROLLBACK_MOVE_INTENT';
          this.persistRestoreJournal(journal);
          if (fs.existsSync(asset.destination)) this.removeRestoreArtifactStrict(asset.destination, asset.recursive);
        }
        asset.state = 'ROLLED_BACK';
        delete asset.error;
        this.persistRestoreJournal(journal);
      } catch (e) {
        asset.error = (e as Error).message;
        failure = failure || new Error(`${key} 回滚失败: ${(e as Error).message}`);
        // 不再处理后续资产，保留尚未移动的 rollback/stage 作为重试证据。
        break;
      }
    }
    if (failure) {
      journal.phase = 'ROLLBACK_FAILED';
      journal.lastError = failure.message;
      this.persistRestoreJournal(journal);
      throw failure;
    }
    for (const key of Object.keys(journal.assets) as RestoreAssetKey[]) {
      this.removeRestoreArtifactStrict(journal.assets[key].stage, journal.assets[key].recursive);
    }
    journal.phase = 'ROLLED_BACK';
    delete journal.lastError;
    this.persistRestoreJournal(journal);
    this.removeRestoreJournal();
  }

  private manifestFromHeader(header: BackupHeader, expectedRole?: BackupAssetRole): BackupManifest {
    const trust = header.trust;
    if (!trust || trust.schema !== 'cognig.backup.header-trust.v2') throw new Error('备份文件缺少可识别的头部信息，可能不是本产品生成的备份或已损坏');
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
    if (typeof manifest.appVersion !== 'string' || typeof manifest.product?.version !== 'string'
      || manifest.appVersion !== manifest.product.version || header.appVersion !== manifest.appVersion
      || !parseSemver(manifest.appVersion)) {
      throw new Error('备份应用版本字段不一致或不是合法 semver');
    }
    // V6.7 J71：只校验**完整性绑定**——这个资产头说的 backupId 必须就是 manifest 自己的。
    // 原先这里还比对发布者身份并做 Ed25519 验签，而验签用的是**本机**信任锚 ⇒
    // 换机/重装后必然失败。发布者那一层已随 D2=④ 整体退役（本产品不分发、不外流）。
    if (manifest.backupId !== trust.backupId) {
      throw new Error('备份 manifest 与资产头的备份编号不一致：这三个文件不是同一次备份产生的');
    }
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
      // V6.8 H10：<工艺>/versions/<run_id>/ 是独立的信任根（自带清单），备份恢复时按版本目录各写一份清单，
      // 不并入工艺目录清单——与侧车 write_trust_manifest / 发布生成器的约定一致。
      const versioned = parts.length >= 4 && parts[1] === 'versions';
      const group = versioned ? parts.slice(0, 3).join('/') : (parts.length > 1 ? parts[0] : '');
      const relative = versioned ? parts.slice(3).join('/') : (parts.length > 1 ? parts.slice(1).join('/') : parts[0]);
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

  private parseMlPayload(payload: Buffer): { backupId: string; files: MlFileMeta[]; dataOffset: number; localSettings?: unknown } {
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
    return { backupId: parsed.backup_id, files, dataOffset: 4 + manifestLength, localSettings: parsed.local_settings };
  }

  private prepareMlAssets(stageDir: string, backupPath: string, password: string, expected: BackupManifest, mainHeader: BackupHeader): { count: number; localSettings?: unknown } {
    const mlbakPath = this.backupSetPaths(backupPath).ml;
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
    return { count: payloadManifest.files.length, localSettings: payloadManifest.localSettings };
  }

  private rewrapStagedLocalSettings(mainStage: string, raw: unknown): void {
    if (raw === undefined) return; // 旧版三件套没有可移植信封，继续沿用原备份内容。
    const settings = raw as Partial<BackupLocalSettings> | null;
    if (!settings || settings.version !== 1 || !Array.isArray(settings.keyrings) ||
      !(settings.backupPassword === null || (typeof settings.backupPassword === 'string' && settings.backupPassword.length))) {
      throw new Error('备份的本机设置密钥环格式无效');
    }
    const stage = new Database(mainStage, { fileMustExist: true });
    try {
      stage.pragma('journal_mode = DELETE');
      stage.transaction(() => {
        protectedSettingsSecretService.restoreBackupKeyrings(stage, settings.keyrings);
        if (typeof settings.backupPassword === 'string') {
          const updated = stage.prepare('UPDATE app_settings SET setting_value=? WHERE setting_key=?')
            .run(encryptLocalSecret(settings.backupPassword, 'backup-password').value, BACKUP_PASSWORD_SETTING_KEY);
          if (updated.changes !== 1) throw new Error('备份的统一备份密码与主库快照不匹配');
        } else if (stage.prepare('SELECT 1 FROM app_settings WHERE setting_key=? AND setting_value<>?')
          .get(BACKUP_PASSWORD_SETTING_KEY, '')) {
          throw new Error('备份缺少主库快照对应的统一备份密码');
        }
      })();
    } finally {
      stage.close();
    }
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
    const runningSemver = parseSemver(getAppVersion());
    const backupSemver = parseSemver(manifest.appVersion);
    if (!runningSemver || !backupSemver) throw new Error('当前应用或备份产品版本不是合法 semver');
    if (manifest.product?.id !== 'cognig' || manifest.product.major !== backupSemver.major
      || backupSemver.major !== runningSemver.major) throw new Error('备份产品主版本不兼容');
    if (compareSemver(backupSemver, runningSemver) > 0) throw new Error(`备份来自更高产品版本 ${manifest.appVersion}，旧客户端拒绝降级恢复`);
    if (!Number.isInteger(manifest.migration.mainVersion) || !Number.isInteger(manifest.migration.archiveVersion)
      || !Number.isInteger(manifest.migration.minSupported) || !Number.isInteger(manifest.migration.maxSupported)
      || manifest.migration.mainVersion < 0 || manifest.migration.archiveVersion < 0
      || manifest.migration.minSupported < 0 || manifest.migration.maxSupported < 0
      || manifest.migration.minSupported > manifest.migration.maxSupported
      || manifest.migration.mainVersion < manifest.migration.minSupported
      || manifest.migration.archiveVersion < manifest.migration.minSupported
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
    if (!password) return { success: false, reasonCode: 'BACKUP_PASSWORD_REQUIRED', error: '未提供备份密码', state, assets };
    try {
      const win = BrowserWindow.getFocusedWindow();
      if (!win) return { success: false, reasonCode: 'NO_ACTIVE_WINDOW', error: '无法获取活动窗口', state, assets };
      const result = await dialog.showOpenDialog(win, {
        title: '选择加密备份文件',
        filters: [
          { name: '加密备份文件', extensions: ['cdbenc'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      // ⚠ V6.7 J72 顺带修：这里原本也返回 `{success:false}`，而渲染层判的是 `result.canceled`
      // ——那个字段从来不存在，于是**用户按下"取消"会看到一条红色的「恢复失败」**。
      // 取消不是失败，显式标出来。
      if (result.canceled || result.filePaths.length === 0) return { success: false, canceled: true, reasonCode: 'USER_CANCELED', error: '用户取消了恢复操作', state, assets };

      if (fs.existsSync(this.restoreJournalPath())) {
        return { success: false, reasonCode: 'RESTORE_JOURNAL_PENDING', error: '发现未完成的恢复记录；请重启应用完成整组回滚后再恢复', state: 'FAILED', assets };
      }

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
      let journal: RestoreJournal | null = null;
      const cleanupStage = () => {
        for (const [key, staged] of Object.entries(stages)) removePathAndSidecars(staged, key === 'ml_assets');
      };

      try {
        const main = this.decryptBackupFile(backupPath, password);
        const manifest = main.manifest;
        if (main.header.trust.assetRole !== 'main') throw new Error('选择的备份文件不是主库资产');
        this.manifestCompatible(manifest);
        fs.writeFileSync(mainStage, main.buffer, { flag: 'wx' });
        this.validateStagedSqlite(mainStage, '主库 quarantine', manifest.migration.mainVersion, ['app_settings', 'users']);
        assets.main.prepared = true; assets.main.phase = 'QUARANTINED';

        const archiveBackupPath = this.backupSetPaths(backupPath).archive;
        if (!fs.existsSync(archiveBackupPath)) throw new Error('未找到对应的归档库备份文件；为避免部分恢复已拒绝执行');
        const archive = this.decryptBackupFile(archiveBackupPath, password);
        if (archive.header.trust.assetRole !== 'archive' || archive.manifest.backupId !== manifest.backupId || canonicalJson(archive.manifest) !== canonicalJson(manifest)) {
          throw new Error('归档库与主库不属于同一签名备份集');
        }
        fs.writeFileSync(archiveStage, archive.buffer, { flag: 'wx' });
        this.validateStagedSqlite(archiveStage, '归档库 quarantine', manifest.migration.archiveVersion, ['archived_audit_logs']);
        assets.archive.prepared = true; assets.archive.phase = 'QUARANTINED';

        const { localSettings } = this.prepareMlAssets(mlStage, backupPath, password, manifest, main.header);
        this.validateMlDryRun(mlStage, manifest.mlFiles);
        this.rewrapStagedLocalSettings(mainStage, localSettings);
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

        journal = {
          schema: 'cognig.bundle-restore-journal.v1',
          version: 1,
          restoreId: token,
          backupId: manifest.backupId,
          manifestHash: main.header.trust.manifestHash,
          phase: 'VALIDATED',
          sequence: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          assets: {
            main: { destination: dbPath, stage: mainStage, rollback: rollback.main, recursive: false, hadOriginal: fs.existsSync(dbPath), state: 'PREPARED' },
            archive: { destination: archivePath, stage: archiveStage, rollback: rollback.archive, recursive: false, hadOriginal: fs.existsSync(archivePath), state: 'PREPARED' },
            ml_assets: { destination: mlDir, stage: mlStage, rollback: rollback.ml_assets, recursive: true, hadOriginal: fs.existsSync(mlDir), state: 'PREPARED' },
          },
        };
        this.persistRestoreJournal(journal);

        state = 'SWAPPING';
        journal.phase = 'SWAPPING';
        this.persistRestoreJournal(journal);
        closeDatabase();
        closeArchiveDatabase();
        for (const key of Object.keys(destinations) as RestoreAssetKey[]) {
          assets[key].phase = 'SWAPPING';
          const journalAsset = journal.assets[key];
          journalAsset.state = 'ORIGINAL_MOVE_INTENT';
          this.persistRestoreJournal(journal);
          if (journalAsset.hadOriginal) movePathAndSidecars(destinations[key], rollback[key], key === 'ml_assets');
          journalAsset.state = 'ORIGINAL_MOVED';
          this.persistRestoreJournal(journal);
          journalAsset.state = 'STAGE_MOVE_INTENT';
          this.persistRestoreJournal(journal);
          movePathAndSidecars(stages[key], destinations[key], key === 'ml_assets');
          journalAsset.state = 'SWAPPED';
          this.persistRestoreJournal(journal);
          assets[key].swapped = true;
        }

        initDatabase(dbPath);
        const restoredIntegrity = getDatabase().pragma('integrity_check', { simple: true }) as string;
        const archiveIntegrity = getArchiveDatabase().pragma('integrity_check', { simple: true }) as string;
        if (restoredIntegrity !== 'ok' || archiveIntegrity !== 'ok') throw new Error(`恢复后完整性检查失败（主库=${restoredIntegrity}，归档库=${archiveIntegrity}）`);
        // 对正式目的地再做一次 ML 清单/hash 检查；不能用 quarantine 的成功外推 swap 后仍可用。
        this.validateMlDryRun(mlDir, manifest.mlFiles);
        journal.phase = 'POST_SWAP_VALIDATED';
        this.persistRestoreJournal(journal);
        auditRepository.writeAuditLog({
          action_code: AuditActionCode.DATABASE_BACKUP_RESTORED,
          action_target_type: 'system',
          action_target_id: 0,
          operator_name: actorName,
          detail_json: JSON.stringify({ event: 'database_backup_restored', backup_file: path.basename(backupPath), backup_id: manifest.backupId, original_file: main.header.originalFileName, original_size: main.header.originalFileSize, checksum: main.header.dbChecksum, backup_created_at: main.header.createdAt, manifest_hash: main.header.trust.manifestHash }),
        });
        // 审计已写入新主库、主库/归档/ML 均已从正式路径验证后，才显式提交。
        // 一旦 COMMITTED 持久化，启动恢复只清理 rollback，不再反向恢复旧资产。
        journal.phase = 'COMMITTED';
        this.persistRestoreJournal(journal);
        state = 'COMMITTED';
        for (const key of Object.keys(assets) as RestoreAssetKey[]) assets[key].phase = 'COMMITTED';
        try { this.cleanupCommittedRestore(journal); }
        catch (e) { log.warn(`[backup] 已提交恢复的清理延后到下次启动: ${(e as Error).message}`); }
        return { success: true, state, assets };
      } catch (error) {
        // J72/J74/J75：分型只认结构化证据（ReasonedError 自带的码、Node 的 errno），
        // 不按 message 文本猜；`reasonText` 是**原因正文**，不带「恢复失败」这类前缀。
        const { reasonCode, reasonText } = classifyFailure(error);
        const message = reasonText || (error as Error).message;
        state = 'FAILED';
        for (const key of Object.keys(assets) as RestoreAssetKey[]) {
          if (!assets[key].error) assets[key].error = message;
        }
        if (journal) {
          try {
            journal.lastError = message;
            this.persistRestoreJournal(journal);
            this.rollbackRestoreJournal(journal);
            state = 'ROLLED_BACK';
            for (const key of Object.keys(assets) as RestoreAssetKey[]) {
              assets[key].rolledBack = true;
              assets[key].phase = 'ROLLED_BACK';
            }
            try { initDatabase(dbPath); getArchiveDatabase(); } catch (e) { log.error(`[backup] 回滚后重连失败: ${e}`); }
          } catch (rollbackError) {
            return {
              success: false,
              reasonCode: 'RESTORE_ROLLBACK_INCOMPLETE',
              error: `${message}；且整组回滚未完成，恢复记录已保留，请重启应用完成回滚后再试（回滚错误：${(rollbackError as Error).message}）`,
              state: 'FAILED', assets,
            };
          }
        } else {
          cleanupStage();
        }
        return {
          success: false,
          reasonCode,
          // 回滚成功是**好消息**，要说出来（数据没动），但它是原因正文的一部分，不是措辞前缀。
          error: state === 'ROLLED_BACK' ? `${message}。已整组回滚，本机数据未发生变更` : message,
          state, assets,
        };
      }
    } catch (err) {
      const { reasonCode, reasonText } = classifyFailure(err);
      return { success: false, reasonCode, error: reasonText || (err as Error).message, state, assets };
    }
  }

  /** 在数据库打开前按外置 bundle journal 恢复；失败必须阻断启动并保留重试证据。 */
  recoverInterruptedRestores(): void {
    const journal = this.readRestoreJournal();
    if (!journal) {
      // 旧实现没有 bundle journal，无法区分 destination 是旧资产还是已 swap 的新资产。
      // 绝不能继续沿用“destination 存在就删除 rollback”的静默提交行为。
      const legacy = [getDatabasePath(), getArchiveDatabasePath(), getMlModelsDirPath()].flatMap((destination) => {
        const parent = path.dirname(destination);
        const base = path.basename(destination);
        if (!fs.existsSync(parent)) return [];
        return fs.readdirSync(parent).filter((entry) => entry.startsWith(`${base}.restore-rollback-`) || entry.startsWith(`${base}.restore-stage-quarantine-`));
      });
      if (legacy.length > 0) throw new Error(`发现无 bundle journal 的旧恢复残留，无法安全判定原状态，已阻断启动: ${legacy.join(', ')}`);
      return;
    }
    if (journal.phase === 'COMMITTED') {
      this.cleanupCommittedRestore(journal);
      return;
    }
    this.rollbackRestoreJournal(journal);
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
    const contextManifest = this.createManifestContext(backupId, new Date().toISOString(), emptyDb, emptyDb, payload, files, path.basename(mlbakPath));
    this.writeEncryptedPayload(mlbakPath, password, { fileName: 'ml-assets-bundle', size: payload.length, checksum: sha256(payload), buffer: payload }, 'ml_assets', this.trustMetadata('ml_assets', contextManifest));
  }

  verifyBackupIntegrity(filePath: string): BackupVerifyResult {
    try {
      if (!fs.existsSync(filePath)) return { valid: false, header: null, error: '备份文件不存在' };
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) return { valid: false, header: null, error: '备份路径不是受支持的普通文件（链接/reparse 已拒绝）' };
      if (!Number.isSafeInteger(stat.size) || stat.size < 8 || stat.size > MAX_NODE_READFILE_SIZE) {
        return { valid: false, header: null, error: `备份文件体积超出读取上限 ${MAX_NODE_READFILE_SIZE}` };
      }
      const buffer = fs.readFileSync(filePath);
      if (buffer.length < 8) return { valid: false, header: null, error: '备份文件格式无效（文件过小）' };
      const headerLength = buffer.readUInt32BE(0);
      if (headerLength === 0 || headerLength > MAX_HEADER_LENGTH) return { valid: false, header: null, error: '备份文件格式无效（头部长度异常）' };
      if (buffer.length < 4 + headerLength + 1) return { valid: false, header: null, error: '备份文件格式无效（头部不完整）' };
      const header = this.deserializeHeader(buffer.subarray(4, 4 + headerLength));
      if (!header.magic.equals(BACKUP_MAGIC)) return { valid: false, header: null, error: '备份文件格式无效（魔术字节不匹配）' };
      if (header.version !== BACKUP_VERSION) return { valid: false, header: null, error: `不支持的备份版本: ${header.version}` };
      if (!Number.isInteger(header.originalFileSize) || header.originalFileSize <= 0 || header.originalFileSize > MAX_ASSET_PAYLOAD_SIZE) return { valid: false, header: null, error: '备份文件格式无效（原始文件大小超出合理范围）' };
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
