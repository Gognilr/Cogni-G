/**
 * H7 系统体检页 IPC handlers
 *
 * 体检项（7 个）：孤儿 ML 进程 / _MEI 残留 / WAL 膨胀 / data_pool 健康
 *                 ML 资产备份覆盖 / ml_python_path 有效性 / 磁盘剩余空间
 */
import { ipcMain, app } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync, spawnSync } from 'child_process';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { getDatabase, getDatabasePath } from '../database';
import { getMlBundlePath, getMlModelsDir, killOrphanMlProcessesByPath } from '../bootstrap';
import { settingsRepository } from '../../repositories/settings-repository';

export interface HealthItem {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'error';
  detail: string;
  fixable: boolean;
  fix_label?: string;
}

// ── 语言（详情/修复文案按界面语言输出；label 保持中文，由渲染进程 t() 翻译）─────────
function _uiLang(): 'en' | 'zh' {
  try { return (settingsRepository.get('ui_language') as string) === 'en' ? 'en' : 'zh'; }
  catch { return 'zh'; }
}
/** 二选一双语：中文界面取 zh，英文界面取 en。 */
function L(zh: string, en: string): string { return _uiLang() === 'en' ? en : zh; }

// ── 各检查项实现 ─────────────────────────────────────────────────────────────

function checkOrphanMlProcesses(): HealthItem {
  if (process.platform !== 'win32') {
    return { id: 'orphan_ml', label: '孤儿 ML 进程', status: 'ok', detail: L('非 Windows 平台，跳过', 'Non-Windows platform, skipped'), fixable: false };
  }
  let count = 0;
  try {
    const bundlePath = getMlBundlePath();
    const escaped = bundlePath.replace(/'/g, "''").replace(/\\/g, '\\\\');
    const out = execSync(
      `powershell -NoProfile -NonInteractive -Command "` +
      `(Get-CimInstance Win32_Process -Filter \\"Name='ml_server.exe'\\" | ` +
      `Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${escaped}') } | ` +
      `Measure-Object).Count"`,
      { timeout: 6000, encoding: 'utf8' }
    );
    count = parseInt(out.trim(), 10) || 0;
  } catch {
    count = 0;
  }
  if (count <= 1) {
    return { id: 'orphan_ml', label: '孤儿 ML 进程', status: 'ok', detail: L(`进程数正常（${count} 个，预期 0-1）`, `Process count normal (${count}, expected 0-1)`), fixable: false };
  }
  return {
    id: 'orphan_ml', label: '孤儿 ML 进程',
    status: count >= 4 ? 'error' : 'warn',
    detail: L(`发现 ${count} 个同路径 ML 进程（预期 0-1），可能导致端口占用与反复重启死循环`,
              `Found ${count} ML processes on the same path (expected 0-1); may cause port contention and restart loops`),
    fixable: true, fix_label: L('终止孤儿进程（ML 服务将自动重启）', 'Terminate orphan processes (ML service auto-restarts)'),
  };
}

function checkMeiDirs(): HealthItem {
  const tmpDir = os.tmpdir();
  let count = 0;
  try {
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true });
    count = entries.filter(e => e.isDirectory() && e.name.startsWith('_MEI')).length;
  } catch {
    count = 0;
  }
  if (count <= 2) {
    return { id: 'mei_dirs', label: 'PyInstaller _MEI 残留', status: 'ok', detail: L(`残留目录 ${count} 个，正常`, `${count} residue dir(s), normal`), fixable: false };
  }
  return {
    id: 'mei_dirs', label: 'PyInstaller _MEI 残留',
    status: count >= 10 ? 'error' : 'warn',
    detail: L(`%TEMP% 下发现 ${count} 个 _MEI* 解包目录（来自历史会话异常退出），占用磁盘空间`,
              `Found ${count} _MEI* unpack dir(s) under %TEMP% (from past abnormal exits), consuming disk space`),
    fixable: true, fix_label: L(`清理 ${count} 个 _MEI 目录`, `Clean up ${count} _MEI dir(s)`),
  };
}

function checkWal(): HealthItem {
  try {
    const dbPath = getDatabasePath();
    const walPath = dbPath + '-wal';
    if (!fs.existsSync(walPath)) {
      return { id: 'wal', label: 'WAL 日志大小', status: 'ok', detail: L('WAL 文件不存在（正常：数据库已检查点）', 'WAL file absent (normal: database already checkpointed)'), fixable: false };
    }
    const walSizeMb = fs.statSync(walPath).size / 1024 / 1024;
    const sizeStr = walSizeMb.toFixed(1) + ' MB';
    if (walSizeMb < 10) {
      return { id: 'wal', label: 'WAL 日志大小', status: 'ok', detail: L(`WAL 大小 ${sizeStr}，正常`, `WAL size ${sizeStr}, normal`), fixable: false };
    }
    return {
      id: 'wal', label: 'WAL 日志大小',
      status: walSizeMb >= 50 ? 'error' : 'warn',
      detail: L(`WAL 文件已达 ${sizeStr}（超过 10 MB 建议检查点）`, `WAL file reached ${sizeStr} (over 10 MB; checkpoint recommended)`),
      fixable: true, fix_label: L('执行 WAL checkpoint（FULL）', 'Run WAL checkpoint (FULL)'),
    };
  } catch (e) {
    return { id: 'wal', label: 'WAL 日志大小', status: 'warn', detail: L('检查失败: ', 'Check failed: ') + (e as Error).message, fixable: false };
  }
}

/** 解析单个 data_pool.json 的样本数（兼容两种格式：顶层数组 [..] 或 {data:[..]}）。 */
function _poolSampleCount(poolPath: string): number {
  const parsed = JSON.parse(fs.readFileSync(poolPath, 'utf8')) as unknown;
  if (Array.isArray(parsed)) return parsed.length;
  const obj = parsed as { data?: unknown[] };
  return Array.isArray(obj?.data) ? obj.data.length : 0;
}

function checkDataPool(): HealthItem {
  try {
    const modelsDir = getMlModelsDir();
    // 数据池按工艺分子目录存放：<modelsDir>/<process_code>/data_pool.json。
    // 历史 bug（2026-06-29）：此处曾查顶层 <modelsDir>/data_pool.json（永远不存在）→ 误报「找不到」。
    if (!fs.existsSync(modelsDir)) {
      return { id: 'data_pool', label: 'ML 训练数据池', status: 'warn', detail: L('模型目录不存在，ML 模型尚未训练', 'Models dir not found; ML model not trained yet'), fixable: false };
    }
    const subdirs = fs.readdirSync(modelsDir, { withFileTypes: true }).filter(e => e.isDirectory());
    const found: string[] = [];
    let total = 0;
    for (const d of subdirs) {
      const poolPath = path.join(modelsDir, d.name, 'data_pool.json');
      if (!fs.existsSync(poolPath)) continue;
      try { const n = _poolSampleCount(poolPath); found.push(`${d.name}:${n}`); total += n; }
      catch { found.push(L(`${d.name}:解析失败`, `${d.name}:parse failed`)); }
    }
    if (found.length === 0) {
      return { id: 'data_pool', label: 'ML 训练数据池', status: 'warn', detail: L('未找到任何工艺的 data_pool.json，ML 模型尚未训练', 'No per-process data_pool.json found; ML model not trained yet'), fixable: false };
    }
    if (total === 0) {
      return { id: 'data_pool', label: 'ML 训练数据池', status: 'warn', detail: L(`数据池存在但样本数为 0（${found.join('、')}）`, `Data pool exists but sample count is 0 (${found.join(', ')})`), fixable: false };
    }
    return { id: 'data_pool', label: 'ML 训练数据池', status: 'ok', detail: L(`数据池正常：${found.join('、')}（共 ${total} 样本）`, `Data pool healthy: ${found.join(', ')} (${total} samples total)`), fixable: false };
  } catch (e) {
    return { id: 'data_pool', label: 'ML 训练数据池', status: 'error', detail: L('data_pool.json 解析失败: ', 'Failed to parse data_pool.json: ') + (e as Error).message, fixable: false };
  }
}

// ── 防复发探针（2026-06-29 大坑）：模型特征/目标列必须用真实 field_code ──────────
// 历史事故：模型用「固定 Excel 模板」裸名（density_20…CTE_value）训练，但应用预测按
// field_dictionary 命名空间码（rm_*/prod_*）取数 → 几乎全不匹配 → 退化预测、机理「无数据」、
// 反算「未训练」、收益矩阵全「—」、实绩无对照。此探针在体检时即抓出该错位，避免再次发生。
const _DERIVED_COL_RE = /(__rate|__accel|__dev|__std|__cyc_|dq_flag_count|cycle_phase_hours|run_length_days)/;
function checkModelSchemaAlignment(): HealthItem {
  try {
    const modelsDir = getMlModelsDir();
    if (!fs.existsSync(modelsDir)) {
      return { id: 'model_schema', label: '模型特征对齐', status: 'ok', detail: L('无模型目录，跳过', 'No models dir, skipped'), fixable: false };
    }
    const db = getDatabase();
    const codes = new Set((db.prepare('SELECT field_code FROM field_dictionary').all() as { field_code: string }[]).map(r => r.field_code));
    if (codes.size === 0) {
      return { id: 'model_schema', label: '模型特征对齐', status: 'ok', detail: L('字段字典为空，跳过', 'Field dictionary empty, skipped'), fixable: false };
    }
    const subdirs = fs.readdirSync(modelsDir, { withFileTypes: true }).filter(e => e.isDirectory());
    const problems: string[] = [];
    let checked = 0;
    for (const d of subdirs) {
      const metaPath = path.join(modelsDir, d.name, 'model_meta.json');
      if (!fs.existsSync(metaPath)) continue;
      let meta: { feature_cols?: string[]; target_cols?: string[] };
      try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { continue; }
      const cols = [...(meta.feature_cols || []), ...(meta.target_cols || [])].filter(c => !_DERIVED_COL_RE.test(c));
      if (cols.length === 0) continue;
      checked++;
      const matched = cols.filter(c => codes.has(c)).length;
      if (matched / cols.length < 0.5) problems.push(L(`${d.name}（仅 ${matched}/${cols.length} 列匹配字段字典）`, `${d.name} (only ${matched}/${cols.length} cols match field dictionary)`));
    }
    if (checked === 0) {
      return { id: 'model_schema', label: '模型特征对齐', status: 'ok', detail: L('暂无已训练模型，跳过', 'No trained model yet, skipped'), fixable: false };
    }
    if (problems.length > 0) {
      return {
        id: 'model_schema', label: '模型特征对齐', status: 'error',
        detail: L(`模型特征/目标列与字段字典严重不匹配：${problems.join('；')}。预测/机理发现/目标反算/收益矩阵将全部失效——请用真实 field_code 重训模型（见 tools/seeds/retrain_needle_coke_realcodes.py）。`,
                  `Model feature/target columns badly mismatch the field dictionary: ${problems.join('; ')}. Prediction/discovery/reverse/gain-matrix will all fail — retrain with real field_code (see tools/seeds/retrain_needle_coke_realcodes.py).`),
        fixable: false,
      };
    }
    return { id: 'model_schema', label: '模型特征对齐', status: 'ok', detail: L(`已训练模型特征/目标列与字段字典对齐（检查 ${checked} 个工艺）`, `Trained model columns aligned with field dictionary (${checked} process(es) checked)`), fixable: false };
  } catch (e) {
    return { id: 'model_schema', label: '模型特征对齐', status: 'warn', detail: L('检查失败: ', 'Check failed: ') + (e as Error).message, fixable: false };
  }
}

function checkMlBackupCoverage(): HealthItem {
  try {
    const cfgDir = (settingsRepository.get('backup_path') as string || '').trim();
    const dir = cfgDir || path.join(app.getPath('desktop'), 'chemical-decision-backups');
    if (!fs.existsSync(dir)) {
      return { id: 'ml_backup', label: 'ML 资产备份覆盖', status: 'warn', detail: L('备份目录不存在，尚未创建任何备份', 'Backup directory does not exist; no backup has been created yet'), fixable: false };
    }
    const mlbaks = fs.readdirSync(dir).filter(f => f.endsWith('.mlbak'));
    if (mlbaks.length === 0) {
      return {
        id: 'ml_backup', label: 'ML 资产备份覆盖', status: 'warn',
        detail: L('备份目录下没有 .mlbak 文件——ML 模型与训练数据未被备份。请在「数据备份」页面创建一次新备份，此后每次备份将自动包含 ML 资产',
                  'No .mlbak file in the backup directory — ML model and training data are not backed up. Create a new backup on the "Data Backup" page; subsequent backups will include ML assets automatically'),
        fixable: false,
      };
    }
    // 找最近的 .mlbak
    const latest = mlbaks
      .map(f => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)[0];
    const ageDays = (Date.now() - latest.m) / 86400000;
    const ageStr = ageDays < 1 ? L('今天', 'today') : L(`${Math.round(ageDays)} 天前`, `${Math.round(ageDays)} day(s) ago`);
    if (ageDays > 30) {
      return {
        id: 'ml_backup', label: 'ML 资产备份覆盖', status: 'warn',
        detail: L(`最近 ML 备份为 ${ageStr}（${latest.f}），超过 30 天，建议重新备份`,
                  `Latest ML backup was ${ageStr} (${latest.f}), over 30 days; re-backup recommended`),
        fixable: false,
      };
    }
    return { id: 'ml_backup', label: 'ML 资产备份覆盖', status: 'ok', detail: L(`ML 资产已备份（${ageStr}，共 ${mlbaks.length} 个快照）`, `ML assets backed up (${ageStr}, ${mlbaks.length} snapshot(s))`), fixable: false };
  } catch (e) {
    return { id: 'ml_backup', label: 'ML 资产备份覆盖', status: 'warn', detail: L('检查失败: ', 'Check failed: ') + (e as Error).message, fixable: false };
  }
}

function checkMlPython(): HealthItem {
  try {
    const raw = (settingsRepository.get('ml_python_path') as string || '').trim();
    if (!raw) {
      return { id: 'ml_python', label: 'ML Python 路径', status: 'warn', detail: L('未配置专用 Python 路径，使用系统默认 python（若缺 ML 依赖则无法用脚本模式）', 'No dedicated Python path configured; using system default python (script mode unavailable if ML deps are missing)'), fixable: false };
    }
    const exePath = raw.endsWith('.exe') || raw.endsWith('python') || raw.endsWith('python3') ? raw : path.join(raw, process.platform === 'win32' ? 'python.exe' : 'python');
    if (!fs.existsSync(exePath)) {
      return { id: 'ml_python', label: 'ML Python 路径', status: 'error', detail: L('配置的 Python 路径不存在: ', 'Configured Python path does not exist: ') + exePath, fixable: false };
    }
    // 快速探测版本（P2 加固：spawnSync 数组传参，exePath 来自 ml_python_path 设置，
    // 避免 shell 字符串拼接的注入面；python --version 历史上走 stderr，故合并 out+err）
    const probe = spawnSync(exePath, ['--version'], { timeout: 5000, encoding: 'utf8' });
    if (probe.error || probe.status !== 0) {
      return { id: 'ml_python', label: 'ML Python 路径', status: 'error', detail: L('Python 路径检测失败: ', 'Python path probe failed: ') + (probe.error?.message || (L('退出码 ', 'exit code ') + probe.status)), fixable: false };
    }
    const ver = `${probe.stdout || ''}${probe.stderr || ''}`.trim();
    return { id: 'ml_python', label: 'ML Python 路径', status: 'ok', detail: L(`Python 可用 (${ver})，路径: ${exePath}`, `Python available (${ver}), path: ${exePath}`), fixable: false };
  } catch (e) {
    return { id: 'ml_python', label: 'ML Python 路径', status: 'error', detail: L('Python 路径检测失败: ', 'Python path probe failed: ') + (e as Error).message, fixable: false };
  }
}

function checkDiskSpace(): HealthItem {
  try {
    const dbPath = getDatabasePath();
    const drive  = path.parse(dbPath).root; // 'C:\\'
    let freeGb = 0;
    if (process.platform === 'win32') {
      const out = execSync(
        `powershell -NoProfile -NonInteractive -Command "(Get-PSDrive -Name '${drive.replace('\\', '').replace(':', '')}').Free"`,
        { timeout: 5000, encoding: 'utf8' }
      );
      freeGb = parseInt(out.trim(), 10) / (1024 ** 3);
    } else {
      const out = execSync(`df -k "${drive}" | tail -1 | awk '{print $4}'`, { timeout: 5000, encoding: 'utf8' });
      freeGb = parseInt(out.trim(), 10) * 1024 / (1024 ** 3);
    }
    const freeStr = freeGb.toFixed(1) + ' GB';
    if (freeGb >= 5) return { id: 'disk_space', label: '磁盘剩余空间', status: 'ok', detail: L(`剩余 ${freeStr}，充足`, `${freeStr} free, sufficient`), fixable: false };
    if (freeGb >= 1) return { id: 'disk_space', label: '磁盘剩余空间', status: 'warn', detail: L(`剩余 ${freeStr}，建议清理磁盘`, `${freeStr} free; cleaning up disk recommended`), fixable: false };
    return { id: 'disk_space', label: '磁盘剩余空间', status: 'error', detail: L(`剩余 ${freeStr}，严重不足！可能导致数据库写入失败`, `${freeStr} free — critically low! May cause database write failures`), fixable: false };
  } catch {
    return { id: 'disk_space', label: '磁盘剩余空间', status: 'warn', detail: L('磁盘空间检测失败（非阻断）', 'Disk space probe failed (non-blocking)'), fixable: false };
  }
}

// ── 修复操作 ──────────────────────────────────────────────────────────────────

function fixOrphanMl(): { success: boolean; message: string } {
  try {
    const bundlePath = getMlBundlePath();
    if (fs.existsSync(bundlePath)) {
      killOrphanMlProcessesByPath(bundlePath);
    }
    return { success: true, message: L('已执行孤儿进程终止命令，ML 服务将在约 5 秒后自动重启', 'Orphan-process termination issued; ML service will auto-restart in ~5s') };
  } catch (e) {
    return { success: false, message: L('终止失败: ', 'Termination failed: ') + (e as Error).message };
  }
}

function fixMeiDirs(): { success: boolean; message: string } {
  const tmpDir = os.tmpdir();
  let deleted = 0;
  let failed  = 0;
  try {
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || !e.name.startsWith('_MEI')) continue;
      try {
        fs.rmSync(path.join(tmpDir, e.name), { recursive: true, force: true });
        deleted++;
      } catch {
        failed++;
      }
    }
  } catch (e) {
    return { success: false, message: L('清理失败: ', 'Cleanup failed: ') + (e as Error).message };
  }
  return { success: failed === 0, message: L(`已删除 ${deleted} 个 _MEI 目录${failed > 0 ? `，${failed} 个删除失败（可能被占用）` : ''}`,
                                            `Deleted ${deleted} _MEI dir(s)${failed > 0 ? `, ${failed} failed (possibly in use)` : ''}`) };
}

function fixWal(): { success: boolean; message: string } {
  try {
    const db = getDatabase();
    const result = db.pragma('wal_checkpoint(FULL)') as { busy: number; log: number; checkpointed: number }[];
    const r = result[0];
    return { success: true, message: L(`WAL checkpoint 完成：日志 ${r?.log ?? '?'} 页，已检查点 ${r?.checkpointed ?? '?'} 页`,
                                       `WAL checkpoint done: log ${r?.log ?? '?'} pages, checkpointed ${r?.checkpointed ?? '?'} pages`) };
  } catch (e) {
    return { success: false, message: L('checkpoint 失败: ', 'checkpoint failed: ') + (e as Error).message };
  }
}

// ── 注册 IPC ──────────────────────────────────────────────────────────────────

export function registerHealthHandlers(_ctx: IpcContext): void {
  ipcMain.handle('health:runCheck', () => {
    const items: HealthItem[] = [
      checkOrphanMlProcesses(),
      checkMeiDirs(),
      checkWal(),
      checkDataPool(),
      checkMlBackupCoverage(),
      checkMlPython(),
      checkDiskSpace(),
    ];
    return ipcOk({ items, checked_at: new Date().toISOString() });
  });

  ipcMain.handle('health:fix', (_event, id: string) => {
    switch (id) {
      case 'orphan_ml': return ipcOk(fixOrphanMl());
      case 'mei_dirs':  return ipcOk(fixMeiDirs());
      case 'wal':       return ipcOk(fixWal());
      default:          return ipcErr('HEALTH_NO_FIX', L('无法修复项：', 'No fix available for item: ') + id);
    }
  });
}
