import { settingsRepository } from '../repositories/settings-repository';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { app, dialog } from 'electron';

// 当前版本号统一取自 package.json（app.getVersion()），不再硬编码。
// 渲染层状态栏、升级记录 from_version 等均以此为单一事实来源。
function readCurrentVersion(): string {
  try { return app.getVersion(); } catch { return '0.0.0'; }
}
const CURRENT_VERSION = readCurrentVersion();

export class OfflineUpdateService {
  getCurrentVersion(): string {
    return readCurrentVersion();
  }

  verifyUpdatePackage(filePath: string): { valid: boolean; version: string | null; checksum: string | null; error?: string } {
    try {
      if (!fs.existsSync(filePath)) return { valid: false, version: null, checksum: null, error: '文件不存在' };

      const stat = fs.statSync(filePath);
      if (stat.size < 64) return { valid: false, version: null, checksum: null, error: '文件大小异常' };

      const ext = path.extname(filePath).toLowerCase();
      // 安全修复：未知格式直接拒绝，防止任意文件被标记为"有效升级包"
      if (ext !== '.zip' && ext !== '.tar' && ext !== '.gz') {
        return { valid: false, version: null, checksum: null, error: `不支持的升级包格式 "${ext}"，仅接受 .zip/.tar/.gz` };
      }

      const buffer = fs.readFileSync(filePath);
      const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
      const versionMatch = path.basename(filePath, ext).match(/v?(\d+\.\d+\.\d+)/);
      const version = versionMatch ? versionMatch[1] : null;

      return { valid: true, version, checksum: checksum.substring(0, 16) };
    } catch (e) {
      return { valid: false, version: null, checksum: null, error: (e as Error).message };
    }
  }

  async applyUpdate(filePath: string, operatorName?: string): Promise<{ success: boolean; message: string }> {
    const verification = this.verifyUpdatePackage(filePath);
    if (!verification.valid) {
      return { success: false, message: `验证失败: ${verification.error}` };
    }

    const targetVersion = verification.version || 'unknown';

    const log = settingsRepository.saveUpdateLog({
      from_version: CURRENT_VERSION,
      to_version: targetVersion,
      update_file_path: filePath,
      update_hash: verification.checksum || undefined,
      operator_name: operatorName,
    });

    try {
      const ext = path.extname(filePath).toLowerCase();
      const tempDir = path.join(app.getPath('temp'), `cdp_update_${log.id}`);

      if (ext === '.zip' || ext === '.gz' || ext === '.tar') {
        this.extractArchive(filePath, tempDir);
      } else {
        const destDir = path.join(app.getPath('userData'), 'update_backups');
        fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(filePath, path.join(destDir, `backup_${targetVersion}_${Date.now()}`));
      }

      settingsRepository.updateLogStatus(log.id, 'completed');
      return { success: true, message: `升级包已验证，从 v${CURRENT_VERSION} 升级至 v${targetVersion}。请手动重启应用以完成升级。` };
    } catch (e) {
      settingsRepository.updateLogStatus(log.id, 'failed', (e as Error).message);
      return { success: false, message: `升级失败: ${(e as Error).message}` };
    }
  }

  rollback(targetVersion?: string): { success: boolean; message: string } {
    try {
      const rollbackVersion = targetVersion || CURRENT_VERSION;
      const log = settingsRepository.saveUpdateLog({
        from_version: CURRENT_VERSION,
        to_version: rollbackVersion,
        operator_name: 'rollback',
      });
      settingsRepository.updateLogStatus(log.id, 'completed');
      return { success: true, message: `已准备回滚到 v${rollbackVersion}，请手动操作完成回滚。` };
    } catch (e) {
      return { success: false, message: `回滚失败: ${(e as Error).message}` };
    }
  }

  listHistory(): Array<{ id: number; from_version: string; to_version: string; status: string; updated_at: string }> {
    return settingsRepository.listUpdateLogs();
  }

  private extractArchive(filePath: string, destDir: string): void {
    // Zip Slip 防护：逐条 entry 校验，杜绝 ../ 路径逃逸
    // Zip Bomb 防护：限制 entry 数量、单文件大小、总解压体积
    const MAX_ENTRIES    = 500;
    const MAX_ENTRY_SIZE = 100 * 1024 * 1024;  // 单个 entry 100 MB
    const MAX_TOTAL_SIZE = 500 * 1024 * 1024;  // 总解压 500 MB

    const AdmZip = require('adm-zip');
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries() as Array<{
      entryName: string;
      isDirectory: boolean;
      header: { size: number };
      getData(): Buffer;
    }>;

    if (entries.length > MAX_ENTRIES) {
      throw new Error(`升级包 entry 数量（${entries.length}）超出安全上限 ${MAX_ENTRIES}`);
    }

    fs.mkdirSync(destDir, { recursive: true });
    const resolvedDest = path.resolve(destDir);
    // 确保基准路径以分隔符结尾，防止前缀误判
    const destBase = resolvedDest.endsWith(path.sep) ? resolvedDest : resolvedDest + path.sep;

    let totalSize = 0;

    for (const entry of entries) {
      // 路径规范化后判断是否在 destDir 内（Zip Slip 核心校验）
      const resolved = path.resolve(resolvedDest, entry.entryName);
      if (!resolved.startsWith(destBase) && resolved !== resolvedDest) {
        throw new Error(`非法 entry 路径（Zip Slip 攻击）: ${entry.entryName}`);
      }

      if (entry.isDirectory) {
        fs.mkdirSync(resolved, { recursive: true });
        continue;
      }

      // 单文件大小限制
      if (entry.header.size > MAX_ENTRY_SIZE) {
        throw new Error(`entry "${entry.entryName}" 解压大小 ${entry.header.size} 超出上限 ${MAX_ENTRY_SIZE}`);
      }
      totalSize += entry.header.size;
      if (totalSize > MAX_TOTAL_SIZE) {
        throw new Error(`升级包总解压大小超出安全上限 ${MAX_TOTAL_SIZE}`);
      }

      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, entry.getData());
    }
  }
}

export const offlineUpdateService = new OfflineUpdateService();