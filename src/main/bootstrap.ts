import { app } from 'electron';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import { spawn, ChildProcess, execSync, spawnSync } from 'child_process';
import { initDatabase, getDatabase, getDatabasePath, getArchiveDatabasePath } from './database';
import { MAIN_DB_FILE_NAME, ARCHIVE_DB_FILE_NAME } from './user-data-layout';
import {
  planSeedDatabaseAction, clearResidueForReseed, pruneSupersededDirs, writeSeedOrigin,
  KEEP_EXISTING_DB_ENV,
} from './seed-db-residue';
import { probeExistingDatabaseRuntimeMode } from './existing-db-runtime-mode';
import { auditRepository } from '../repositories/audit-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { initializeSeedData } from '../services/seed-data';
import { resolveBootstrapRuntimeMode } from '../services/runtime-mode-service';
import { mlBridgeService } from '../services/ml-bridge-service';
import { archiveMaintenanceService, MAINTENANCE_INTERVAL_MS } from '../services/archive-maintenance-service';
import { backupService } from '../services/backup-service';
import { getIsQuitting } from './ipc-context';
import { isSandboxActive, getSandboxDir } from './sandbox-mode';
import { mlEngineOrchestrator, engineStartDecision } from '../services/ml-engine-orchestrator';
import { isProductionMode as isEngineProductionMode } from '../services/runtime-mode-service';
import { securityProfileForAuthorization as engineSecurityProfile } from './ipc-capabilities';
import { applySandboxLicenseSeed } from './sandbox-license-seed';
import { licenseService } from '../services/license-service';
import { makeLogger } from './logger';
import { referentialIntegrityService } from '../services/referential-integrity-service';
import { getMlModelsDir } from './ml-paths';
import { writeBundledModelOrigin } from '../services/bundled-model-provenance';
import type { StartupFailure, StartupStage } from './startup-failure';

export { getMlModelsDir };

const log         = makeLogger('App');
const mlLog       = makeLogger('ML');
const autoLog     = makeLogger('AutoConfig');
const seedDbLog   = makeLogger('SeedDB');
const watchdogLog = makeLogger('Watchdog');
const backupLog   = makeLogger('AutoBackup');
const quitLog     = makeLogger('QuitBackup');

// ── 首次启动自动配置（仅非敏感模型预设）─────────────────────────────────────────
// 读取随包 resources/auto-config.json，仅在 auto_config_applied 标记缺失时执行一次。
// 发布包不得携带许可证或云端 API Key；二者必须由管理员在部署后单独导入/录入。
function applyAutoConfigIfNeeded(): void {
  try {
    if (settingsRepository.get('auto_config_applied') === '1') return;

    const configPath = app.isPackaged
      ? path.join(process.resourcesPath, 'auto-config.json')
      : path.join(__dirname, '..', '..', 'resources', 'auto-config.json');

    if (!fs.existsSync(configPath)) return;

    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      version?: number;
      license?: Record<string, unknown>;
      model_providers?: Array<Record<string, unknown>>;
    };

    if (cfg.license && typeof cfg.license === 'object') {
      settingsRepository.set('license_file', JSON.stringify(cfg.license));
      autoLog.info('许可证已自动导入');
    }

    if (Array.isArray(cfg.model_providers) && cfg.model_providers.length > 0) {
      const { modelConfigService } = require('../services/model-config-service') as typeof import('../services/model-config-service');
      for (const p of cfg.model_providers) {
        modelConfigService.saveProvider(p as Parameters<typeof modelConfigService.saveProvider>[0]);
      }
      autoLog.info(`已导入 ${cfg.model_providers.length} 个模型配置`);
    }

    settingsRepository.set('auto_config_applied', '1');
    autoLog.info('首次自动配置完成');
  } catch (err) {
    autoLog.error(`自动配置失败（不阻断启动）: ${err}`);
  }
}

// ── 随包演示语料库植入 ────────────────────────────────────────────────────────
// 用途：功能测试包要"装完即可测"，而不是装完得到一个空库、再走备份恢复四步。
//
// **判据按包的身份分流，不按目标机的状态分流**（R65）。原实现叫 `…IfAbsent`：主库位置
// 只要有 `.db`/`-wal`/`-shm` 任一痕迹就整体放弃植入。这条对**正式包**完全正确（绝不覆盖
// 客户数据），但它把**功能测试包**也一并管住了——装到用过的测试机上语料整体跳过，装完
// 得到的是那台机器原来那个库，随包演示账号根本不存在；而 `auth:login` 对"用户名不存在"
// 与"密码不对"返回同一句文案（防用户名枚举，故意的），现场看到的现象是**密码错误**，
// 唯一出路是人工删数据目录。**让现场手动删，等于把设计缺口转嫁给使用者。** 现在分两条路：
//
//   - `resources/seed-db/` **不存在**（干净包 / 正式包）：立即返回，一个字节都不碰目标机
//     的库。这条边界不靠约定：`electron-release-config.js` 有双向 fail-closed 闸（按 `to`、
//     按 `from` 各一条，`package.json` 另一条），发布配置**不可能**携带 seed-db，所以
//     "包里带语料"可证地等价于"这是一次性演示包"。
//   - `resources/seed-db/` **存在**（功能测试包）：这台机器上的库理应就是本包那份语料。
//     比对落款，不一致就**自己清掉残留再重植**，不需要任何人工步骤。
//
// 仍然保留的三条 fail-closed：
//   1. 只在打包态执行。开发态的 userData 是本机正式目录，绝不能被随包库覆盖。
//   2. 清理必须可回滚：搬迁中途失败要把已搬的整体退回并放弃植入。原约束 ② 真正要防的是
//      "新主库 + 老归档库"这种跨库血缘错配，以及"陌生主库配半个 WAL"——两者现在由
//      "全部搬完才允许植入" + "伴生文件先走、主库最后走"共同挡住，而不是靠拒绝干活。
//   3. 先复制到 .seeding 临时名再 rename。复制到一半断电留下的截断文件若直接顶着
//      正式库名，下一次启动就会被迁移当成"损坏的老库"处理。
//
// 植入的库自身已在 head 版本，initDatabase 的迁移链对它是空操作；万一随包库版本落后，
// 迁移会照常把它升上来，这也是把植入放在 initDatabase **之前**的原因。

// 判据与残留清理的实现在 `./seed-db-residue`（不导入 electron，故可被门直接 require
// 并用临时目录逐分支逼出来）。本函数只负责**执行**计划，不再自行推断。
function seedBundledDatabase(): void {
  if (!app.isPackaged) return;
  if (isSandboxActive() || process.env.GZT_SMOKE === '1' || process.env.GZT_SMOKE_USERDATA) return;

  const mainDst = getDatabasePath();
  const dataDir = path.dirname(mainDst);

  // V6.7 J3/J2：随包语料是**演示语料**，生产库里不该有它。
  // 这一整段跑在 initDatabase() 之前，库还不存在、getActiveMode() 无从查起，
  // 所以按"新库即将采用的模式"判（首启第一屏的选择 > 环境变量 > 默认值）。
  // 全新库此时还没有运行模式表，只能按“即将采用的模式”判。已有库则必须读取库内
  // system_runtime_profiles；不能拿“没有演示落款”反推成旧演示库（J83）。
  if (!fs.existsSync(mainDst) && resolveBootstrapRuntimeMode() === 'PRODUCTION') {
    seedDbLog.info('首启运行模式=PRODUCTION：随包演示语料整段跳过，生产库从空库起步');
    return;
  }

  try {
    const srcDir = path.join(process.resourcesPath, 'seed-db');
    const existingMode = probeExistingDatabaseRuntimeMode(mainDst);
    if (existingMode.error) {
      // 身份读不出来不等于“可以删除”。让后续 initDatabase 给出真正的损坏/锁定诊断，
      // 也不能拿一份演示库把原始现场盖掉。
      seedDbLog.warn(`已有主库运行模式只读探测失败：保留原库并交由数据库初始化诊断（${existingMode.error}）`);
      return;
    }
    const plan = planSeedDatabaseAction({
      srcDir,
      dataDir,
      appVersion: app.getVersion(),
      keepExisting: (process.env[KEEP_EXISTING_DB_ENV] || '').trim() === '1',
      existingRuntimeMode: existingMode.mode,
    });

    if (plan.action === 'skip_no_corpus') return;   // 干净包 / 正式包：不留日志噪声
    if (plan.action === 'skip_same_origin') { seedDbLog.info(plan.reason); return; }
    if (plan.action === 'skip_existing_production') { seedDbLog.info(plan.reason); return; }
    if (plan.action === 'skip_opt_out')     { seedDbLog.warn(plan.reason); return; }

    // 带了 seed-db 目录却没有主库 = 出包出错了，必须炸而不是静默当成干净包。
    if (!plan.origin) throw new Error(plan.reason);

    seedDbLog.info(plan.reason);
    if (plan.residue.length > 0) {
      clearResidueForReseed(dataDir, plan.residue, seedDbLog);   // 失败即抛，不会走到植入
    }

    fs.mkdirSync(dataDir, { recursive: true });
    const pairs: Array<{ src: string; dst: string; label: string; required: boolean }> = [
      { src: path.join(srcDir, MAIN_DB_FILE_NAME),    dst: mainDst,                  label: '主库',   required: true  },
      { src: path.join(srcDir, ARCHIVE_DB_FILE_NAME), dst: getArchiveDatabasePath(), label: '归档库', required: false },
    ];
    for (const p of pairs) {
      if (!fs.existsSync(p.src)) {
        if (p.required) throw new Error(`随包语料缺少${p.label}：${p.src}`);
        continue;
      }
      const tmp = p.dst + '.seeding';
      fs.copyFileSync(p.src, tmp);          // 约束 3：先临时名
      fs.renameSync(tmp, p.dst);            // 同目录 rename，原子
      seedDbLog.info(`已植入随包${p.label}：${(fs.statSync(p.dst).size / 1048576).toFixed(1)} MB`);
    }

    // 落款必须**最后**写：先写落款再植入的话，植入途中失败会留下"落款说已植入、库却不完整"
    // 的状态，而下次启动会因为落款一致直接跳过。
    writeSeedOrigin(dataDir, plan.origin);
    pruneSupersededDirs(dataDir, seedDbLog);
    seedDbLog.info('随包演示语料植入完成');
  } catch (err) {
    // 不阻断启动：植入失败时 initDatabase 会正常建一个空库，用户仍可走备份恢复。
    seedDbLog.error(`随包语料植入失败（不阻断启动，将以空库启动）: ${err}`);
    for (const leftover of [mainDst + '.seeding', getArchiveDatabasePath() + '.seeding']) {
      try { if (fs.existsSync(leftover)) fs.unlinkSync(leftover); } catch { /* 清理失败忽略 */ }
    }
  }
}

// ── 随包 ML 模型植入 ──────────────────────────────────────────────────────────
// ⚠ 必须独立于 applyAutoConfigIfNeeded：该函数在 auto_config_applied='1' 时整体早退，
//   而"带着现有数据库部署"（恢复备份 / 直接投放已有库）时该标记天然已是 '1'，
//   植入若寄生在其中就永远不会执行 → 现场得到一个业务数据齐全、ML 全空的系统。
// 逐工艺目录判断，缺哪个补哪个：幂等、可重入，且不会覆盖用户已训练出的新模型。
function seedBundledMlModels(): void {
  // 把解析结果落到本进程 env：供不引 electron 的纯 node 服务（如
  // field-economics-derivation-service.readModelFeatureCols）取到打包态的正确目录。
  // 已由外部设置时不覆盖，保住 M5 在线回归的临时目录隔离。
  if (!(process.env.ML_MODEL_DIR || '').trim()) {
    process.env.ML_MODEL_DIR = getMlModelsDir();
  }
  if (!app.isPackaged) return;
  try {
    const srcModels = path.join(process.resourcesPath, 'cognig-ml-release', 'ml_models');
    if (!fs.existsSync(srcModels)) return;

    const dstModels = getMlModelsDir();
    fs.mkdirSync(dstModels, { recursive: true });

    const seeded: string[] = [];
    for (const entry of fs.readdirSync(srcModels, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dst = path.join(dstModels, entry.name);
      if (fs.existsSync(dst)) continue; // 已存在（含用户自行训练的同名工艺）一律不覆盖
      fs.cpSync(path.join(srcModels, entry.name), dst, { recursive: true });
      // V6.7 J81：落**出厂标记**。没有它，"这套模型是包带来的还是本机训过的"就只能靠
      // "库里有没有记录"反推——那是间接信号，会把首启被打断之类的状态一起误判。
      // 标记只在这里写（植入的那一刻），是唯一能确知来源的时点。
      writeBundledModelOrigin(dst, {
        appVersion: app.getVersion(),
        seededAt: new Date().toISOString(),
        source: 'packaged_resources',
        data_origin: 'SYNTHETIC_DEMO',
        customer_prediction_allowed: false,
      });
      seeded.push(entry.name);
    }
    if (seeded.length > 0) {
      autoLog.info(`随包 ML 模型已植入 ${dstModels}：${seeded.join(', ')}`);
    }
  } catch (err) {
    // 植入失败不阻断启动：ML 相关功能会退化为"无模型"，但业务数据仍可用。
    autoLog.error(`随包 ML 模型植入失败（不阻断启动）: ${err}`);
  }
}

// ── ML 服务进程管理 ───────────────────────────────────────────────────────────
let mlProcess: ChildProcess | null = null;
let mlRestartCount = 0;
let mlRestartTimer: NodeJS.Timeout | null = null;
let mlBuildInProgress = false; // 打包期间禁止自动重启（避免新进程锁住 dist\ exe）
// 跨模式兜底：脚本模式（python server.py）启动失败后置位，强制下次改用随包 exe。
// 背景：dev 下若 server.py 比 exe 新会优先走脚本模式取最新代码，但脚本模式可能因
// Python 环境/依赖/端口等原因起不来；此前重启循环只会反复重选脚本模式、永不回退 exe。
let mlForcePackaged = false;
const ML_MIN_STABLE_MS = 10000; // 运行不足此时长即退出，视为"没起来"，触发跨模式兜底
const ML_MAX_RESTARTS = 5;
const ML_RESTART_BASE_DELAY_MS = 2000; // 首次重启等待 2 秒，指数退避最长 30 秒
// W4-1：用户手动停止锁（防止用户停止后自动拉起）、最大重启已达标志、健康探针失败计数
let mlUserStopped = false;
let mlMaxRestartsHit = false;
let mlHealthFailCount = 0;
// W4-1：崩溃日志流（延迟初始化，首次写入时创建）
let mlLogStream: fs.WriteStream | null = null;

export function setMlBuildInProgress(v: boolean): void {
  mlBuildInProgress = v;
}
export function resetMlRestartCount(): void {
  mlRestartCount = 0;
}

// W4-1：用户停止锁 + 状态查询
export function setMlUserStopped(v: boolean): void {
  mlUserStopped = v;
}
export function getMlStatus(): { running: boolean; userStopped: boolean; restartCount: number; maxRestartsHit: boolean } {
  return { running: mlProcess !== null, userStopped: mlUserStopped, restartCount: mlRestartCount, maxRestartsHit: mlMaxRestartsHit };
}

// W4-1：崩溃日志写入（超 5MB 自动轮转 → .bak）
function writeMlLog(line: string): void {
  try {
    const logPath = path.join(app.getPath('userData'), 'logs', 'ml.log');
    // 与 app.log 一致：每次写入前保证目录和文件仍存在，不能假定临时目录永久有效。
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const fd = fs.openSync(logPath, 'a');
    fs.closeSync(fd);
    if (!mlLogStream) {
      try { const s = fs.statSync(logPath); if (s.size > 5 * 1024 * 1024) fs.renameSync(logPath, logPath + '.bak'); } catch { /* 文件不存在，正常 */ }
      const nextFd = fs.openSync(logPath, 'a');
      fs.closeSync(nextFd);
      mlLogStream = fs.createWriteStream(logPath, { flags: 'a' });
      mlLogStream.on('error', () => { mlLogStream = null; });
    }
    mlLogStream.write(`[${new Date().toISOString()}] ${line}\n`);
  } catch { /* 日志写入失败不得影响主流程 */ }
}

/**
 * ML 服务"实际运行模式"——供 UI 真实展示（而非仅凭 exe 文件是否存在猜测）。
 *  - 'packaged'：使用随包 ml_server.exe
 *  - 'script'  ：直接运行 server.py（dev 脚本模式 / exe 陈旧自愈回退）
 *  - 'none'    ：尚未启动或启动失败
 * 每次 startMlService() 进入对应分支时更新。
 */
export type MlRunMode = 'packaged' | 'script' | 'none';
let mlRunMode: MlRunMode = 'none';
let mlRunCommand = ''; // 实际启动命令（exe 路径 或 python 路径），供 UI 展示
export function getMlRunMode(): { mode: MlRunMode; command: string } {
  return { mode: mlRunMode, command: mlRunCommand };
}

export function getMlBundlePath(): string {
  const exeName = process.platform === 'win32' ? 'ml_server.exe' : 'ml_server';
  if (app.isPackaged) {
    // P0-E：正式包只消费经 manifest 验证的统一 staging。
    return path.join(process.resourcesPath, 'cognig-ml-release', 'ml_server', exeName);
  }
  // 开发模式：onedir 打包输出到 ml/dist/ml_server/ml_server.exe（exe 与 _internal 依赖同目录）
  return path.join(__dirname, '..', '..', 'ml', 'dist', 'ml_server', exeName);
}

/**
 * 解析用户配置的 Python 可执行文件路径。
 * 支持两种写法：
 *   - 目录路径：C:\Python311          → 自动补全为 C:\Python311\python.exe
 *   - 完整路径：C:\Python311\python.exe → 原样返回
 * 未配置时返回系统默认命令（python / python3）。
 */
export function resolvePythonExe(): string {
  const isWin = process.platform === 'win32';
  const raw = (settingsRepository.get('ml_python_path') as string | null || '').trim();
  if (!raw) return isWin ? 'python' : 'python3';
  try {
    if (fs.statSync(raw).isDirectory()) {
      return path.join(raw, isWin ? 'python.exe' : 'python');
    }
  } catch (_e) { /* 路径不存在，原样使用，由调用方报错 */ }
  return raw;
}

/**
 * 自愈清理：杀掉残留的同路径 ml_server.exe 孤儿进程。
 *
 * 背景：Python http.server 默认开启 SO_REUSEADDR，Windows 下该选项允许多个进程
 * "成功"绑定同一端口并互相静默抢占连接——上次会话遗留的孤儿进程会让本次启动看似
 * 绑定成功，实际请求被随机分发到僵尸实例，导致健康检查时灵时不灵、陷入永久重启
 * 死循环（"ML 服务一直启动失败"）。仅按"命令行精确包含本应用打包的 ml_server.exe
 * 完整路径"匹配，不会误杀同名的其他无关程序。
 */
/** H7：体检页可调用的公开版本（正常启动前也会调用此函数） */
export function killOrphanMlProcessesByPath(bundledExePath: string): void {
  killOrphanMlProcesses(bundledExePath);
}

function killOrphanMlProcesses(bundledExePath: string): void {
  if (process.platform !== 'win32') return;
  try {
    const escaped = bundledExePath.replace(/'/g, "''");
    const psCmd =
      `Get-CimInstance Win32_Process -Filter "Name='ml_server.exe'" | ` +
      `Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${escaped}') } | ` +
      `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ` +
      `Start-Sleep -Milliseconds 500`;
    // P2 加固：spawnSync 数组传参，去掉 cmd.exe 外层 shell 与双引号转义（escaped 已对 PS 单引号转义）
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      stdio: 'ignore',
      timeout: 8000,
    });
  } catch (_e) {
    // 静默失败：找不到 PowerShell / 无权限 / 超时均不应阻塞 ML 服务启动流程
  }
}

/**
 * 开发模式下检测打包 exe 是否已"陈旧"（server.py 比 dist/ml_server.exe 更新）。
 *
 * 背景（修复"因果分析报 404 / ML 新功能不可用"的根因）：dist/ml_server.exe 是 PyInstaller
 * 在某个时间点对 server.py 的快照。若之后 server.py 新增了路由（如 /dag_analysis）却没有重新
 * 打包，运行中的 exe 仍是旧快照、缺少新路由 → 对新端点返回 404，但旧端点（/predict 等）照常
 * 工作，于是表现为"ML 在跑，但因果分析 404"这一极具迷惑性的现象。
 *
 * 策略：仅在【开发模式】（非 app.isPackaged，此时 server.py 存在且为权威源）下，
 *   当 server.py 比 exe 更新时，再快速探测所解析的 Python 是否具备 ML 依赖：
 *     - 依赖齐全 → 返回 server.py 路径，改用"脚本模式"直接运行最新权威源（彻底规避陈旧 exe）
 *     - 依赖缺失 → 返回 null（继续用 exe），但由调用方打印醒目的"exe 已陈旧"告警，提示用户
 *       重新打包（系统设置 > ML > 打包 exe）或配置含依赖的 Python 路径
 * 打包模式（生产）下无 server.py，永远使用随包 exe，本函数直接返回 null。
 *
 * @returns server.py 的绝对路径（应改用脚本模式时）；否则 null（继续用 exe）
 */
function detectStaleExeNeedsSourceMode(bundledExePath: string): { serverPath: string } | null | 'stale-no-deps' {
  if (app.isPackaged) return null; // 生产模式无源码，永远用随包 exe
  const serverPath = path.join(__dirname, '..', '..', 'ml', 'server.py');
  try {
    if (!fs.existsSync(serverPath) || !fs.existsSync(bundledExePath)) return null;
    const exeMtime = fs.statSync(bundledExePath).mtimeMs;
    const srcMtime = fs.statSync(serverPath).mtimeMs;
    if (srcMtime <= exeMtime) return null; // exe 不旧于源码，正常用 exe
    // exe 已陈旧：探测 Python 依赖是否齐全（齐全才敢改用脚本模式，避免 import 失败重启死循环）
    const py = resolvePythonExe();
    // P2 加固：用 spawnSync 数组传参（py 来自 ml_python_path 设置，避免 shell 字符串拼接的注入面）
    const probe = spawnSync(py, ['-c', 'import xgboost,sklearn,shap,scipy,pandas,numpy,openpyxl,joblib'], {
      stdio: 'ignore',
      timeout: 15000,
    });
    if (!probe.error && probe.status === 0) {
      return { serverPath }; // 依赖齐全 → 改用权威源
    }
    return 'stale-no-deps'; // 依赖缺失/无法执行 → 仍用陈旧 exe，但告警
  } catch {
    return null;
  }
}

export function startMlService(isRestart = false): void {
  if (mlProcess) return; // 已在运行
  // W4-1：用户主动启动/重启时清除停止锁和最大重启标志
  mlUserStopped = false;
  mlMaxRestartsHit = false;

  // 初次启动时自愈：清理上次会话遗留的同路径孤儿进程，避免端口被僵尸实例占用。
  // 重启时跳过：崩溃退出事件触发重启时，上次实例已退出、端口已释放，
  // 无需再次 spawnSync 阻塞主进程事件循环（否则会导致动画结束后 IPC 积压、页面空白）。
  if (!isRestart) {
    const cleanupTargetPath = getMlBundlePath();
    if (fs.existsSync(cleanupTargetPath)) {
      killOrphanMlProcesses(cleanupTargetPath);
    }
  }

  // 生成新的鉴权 token（每次启动/重启均轮换）
  const mlToken = crypto.randomBytes(32).toString('hex');
  mlBridgeService.setAuthToken(mlToken);

  // 优先使用 PyInstaller 打包的独立可执行文件
  const bundledExePath = getMlBundlePath();
  let command: string;
  let args: string[];
  let spawnCwd: string;

  // 陈旧 exe 自愈：dev 模式下若 server.py 比 exe 新且 Python 依赖齐全，改用权威源（脚本模式）
  const staleCheck = detectStaleExeNeedsSourceMode(bundledExePath);

  if (mlForcePackaged && fs.existsSync(bundledExePath)) {
    // 兜底分支：脚本模式此前起不来，强制改用随包 exe（端口由注入的 ML_PORT 决定，
    // 即便 exe 内容陈旧也至少能把服务拉起来，避免 ML 长期不可用）。
    command = bundledExePath;
    args = [];
    mlRunMode = 'packaged';
    mlRunCommand = bundledExePath;
    if (app.isPackaged) {
      const mlDataDir = path.join(app.getPath('userData'), 'ml');
      fs.mkdirSync(mlDataDir, { recursive: true });
      spawnCwd = mlDataDir;
    } else {
      spawnCwd = path.dirname(bundledExePath);
    }
    mlLog.warn(`兜底模式：脚本模式启动失败，改用随包 exe: ${bundledExePath}`);
  } else if (staleCheck && staleCheck !== 'stale-no-deps') {
    command = resolvePythonExe();
    args = [staleCheck.serverPath];
    spawnCwd = path.join(__dirname, '..', '..', 'ml');
    mlRunMode = 'script';
    mlRunCommand = command;
    mlLog.warn(`检测到 dist/ml_server.exe 已陈旧（server.py 更新），改用最新源码脚本模式: ${command} ${staleCheck.serverPath}`);
  } else if (fs.existsSync(bundledExePath)) {
    if (staleCheck === 'stale-no-deps') {
      mlLog.warn(
        '[ML] ⚠ 警告：dist/ml_server.exe 已陈旧（server.py 比它更新），但当前 Python 缺少 ML 依赖无法改用源码。' +
        '运行中的旧 exe 可能缺少新增端点（如 /dag_analysis 因果分析），表现为 404。' +
        '修复：在「系统设置 > ML」重新打包 exe，或配置一个已安装 requirements.txt 依赖的 Python 路径。'
      );
    }
    command = bundledExePath;
    args = [];
    mlRunMode = 'packaged';
    mlRunCommand = bundledExePath;
    // 打包模式：用 userData/ml 作为工作目录（可写，模型文件存于此）
    // 开发模式：直接用 dist 目录（与 server.py 的 models/ 相对路径一致）
    if (app.isPackaged) {
      const mlDataDir = path.join(app.getPath('userData'), 'ml');
      fs.mkdirSync(mlDataDir, { recursive: true });
      spawnCwd = mlDataDir;
    } else {
      spawnCwd = path.dirname(bundledExePath);
    }
    mlLog.info(`使用打包模式: ${bundledExePath}`);
  } else {
    const serverPath = path.join(__dirname, '..', '..', 'ml', 'server.py');
    command = resolvePythonExe();
    args = [serverPath];
    spawnCwd = path.join(__dirname, '..', '..', 'ml');
    mlRunMode = 'script';
    mlRunCommand = command;
    mlLog.info(`使用脚本模式: ${command} ${serverPath}`);
  }

  try {
    mlProcess = spawn(command, args, {
      cwd: spawnCwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
      // 注入父进程 PID：ML 服务据此做存活看门狗，主进程被强杀时自毁，防僵尸进程
      // 注入 ML_PORT：统一钉死 17765，避开 Windows 动态/Hyper-V 保留端口段（旧默认 7765 落在
      // 6944–8380 保留区，bind 报 WinError 10013）。env 覆盖打包 exe 内的默认值，无需重新打包。
      // 注入 ML_MODEL_DIR：PyInstaller 冻结后 ml/engines/common.py 的 _DEFAULT_ML_MODEL_DIR
      // 解析到包内 `_internal/models`——那里既没有随包模型，又位于安装目录（Program Files
      // 下不可写）。必须显式钉到 getMlModelsDir()，否则随包模型加载不到、训练写盘失败。
      // 已由外部设置时（M5 在线回归用临时目录隔离）不得覆盖，否则测试会污染生产模型。
      env: {
        ...process.env,
        ML_AUTH_TOKEN: mlToken,
        ML_PARENT_PID: String(process.pid),
        ML_PORT: '17765',
        ML_MODEL_DIR: (process.env.ML_MODEL_DIR || '').trim() || getMlModelsDir(),
      },
    });

    // 稳定运行 30 秒后重置重启计数
    const stableTimer = setTimeout(() => { mlRestartCount = 0; }, 30000);
    // 记录本次启动模式与时刻，供 exit 判定"是否没起来"→ 触发跨模式兜底
    const startedMode = mlRunMode;
    const startedAt = Date.now();

    mlProcess.stdout?.on('data', (data: Buffer) => {
      const line = data.toString().trimEnd();
      writeMlLog(line); // W4-1：落盘
    });

    mlProcess.stderr?.on('data', (data: Buffer) => {
      // Python 标准库日志默认走 stderr，不代表错误
      const line = data.toString().trimEnd();
      writeMlLog(line); // W4-1：落盘
    });

    mlProcess.on('exit', (code, signal) => {
      clearTimeout(stableTimer);
      writeMlLog(`[EXIT] code=${code ?? 'null'} signal=${signal ?? 'null'}`); // W4-1
      mlProcess = null;
      if (getIsQuitting()) return; // 应用退出时不重启
      if (mlBuildInProgress) return; // 打包期间不重启，避免新进程锁住 dist\ exe
      if (mlUserStopped) return;    // W4-1：用户手动停止，不自动拉起

      // 跨模式兜底：脚本模式没运行起来（不足 ML_MIN_STABLE_MS 即退出）且有随包 exe →
      // 置位 mlForcePackaged，并清零重启计数给 exe 一个干净的重试预算，下次切到 exe。
      const uptime = Date.now() - startedAt;
      if (uptime < ML_MIN_STABLE_MS && startedMode === 'script' && !mlForcePackaged
          && fs.existsSync(getMlBundlePath())) {
        mlForcePackaged = true;
        mlRestartCount = 0;
        mlLog.warn(`脚本模式启动失败（运行 ${uptime}ms < ${ML_MIN_STABLE_MS}ms），下次重启回退随包 exe`);
      }

      if (mlRestartCount >= ML_MAX_RESTARTS) {
        mlMaxRestartsHit = true; // W4-1：标记已达上限
        writeMlLog(`[MAX_RESTARTS] 已连续重启 ${ML_MAX_RESTARTS} 次，停止自动重启`);
        mlLog.error(`已连续重启 ${ML_MAX_RESTARTS} 次，停止自动重启`);
        return;
      }

      const delay = Math.min(ML_RESTART_BASE_DELAY_MS * (2 ** mlRestartCount), 30000);
      mlRestartCount++;
      writeMlLog(`[RESTART] 第 ${mlRestartCount} 次，延迟 ${delay}ms`);
      mlLog.warn(`进程退出 (code=${code ?? 'null'} signal=${signal ?? 'null'})，${delay}ms 后重启（第 ${mlRestartCount} 次）`);

      mlRestartTimer = setTimeout(() => {
        mlRestartTimer = null;
        startMlService(true); // isRestart=true：跳过孤儿进程清理（上次实例已退出）
      }, delay);
    });

    mlProcess.on('error', (err: Error) => {
      clearTimeout(stableTimer);
      mlLog.error(`启动失败: ${err.message}`);
      mlProcess = null;
      // spawn error 也触发 exit，由 exit 处理重启逻辑
    });

    writeMlLog(`[START] pid=${mlProcess.pid} cmd=${command} ${args.join(' ')}`); // W4-1
    mlLog.info(`已启动 (pid=${mlProcess.pid}) cmd=${command} ${args.join(' ')}`);
  } catch (err) {
    const msg = (err as Error).message;
    writeMlLog(`[SPAWN_ERROR] ${msg}`);
    mlLog.error(`spawn 异常: ${msg}`);
    mlProcess = null;
  }
}

export function stopMlService(): void {
  // V6.8 S3-c：退出时停止数据引擎并把遗留 RUNNING 标 INTERRUPTED（stopMlService 是 before-quit 的必经点）。
  try { mlEngineOrchestrator.stop(); } catch { /* 退出阶段不阻断 */ }
  if (mlRestartTimer) {
    clearTimeout(mlRestartTimer);
    mlRestartTimer = null;
  }
  if (mlProcess) {
    writeMlLog('[STOP] 主动停止'); // W4-1
    const pid = mlProcess.pid;
    try {
      mlProcess.kill('SIGTERM');
    } catch {
      // 忽略已退出的进程
    }
    // Windows 下 child_process.kill() 有时无法可靠终止 PyInstaller onefile 解包出的
    // 子进程树，残留进程会继续占用 17765 端口导致下次启动失败。用 taskkill /T 强制
    // 连同子树一并结束，确保不留孤儿（修复"ML 服务一直启动失败"的根因之一）。
    if (process.platform === 'win32' && typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      // P2 加固：spawnSync 数组传参 + pid 已校验为正整数（杜绝任何注入面）
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    }
    mlProcess = null;
    mlRunMode = 'none';
    mlRunCommand = '';
  }
}

/**
 * Watchdog：应用启动时扫描并修复僵死在 calling_model 的任务。
 *
 * 触发场景：Node 进程在 calling_model 期间被强制 kill（断电/OOM/强制关闭），
 * 此时 ANALYSIS_FAILED 的正常 catch 路径未执行，任务永远卡住。
 *
 * 策略：updated_at 超过 WATCHDOG_TIMEOUT_MS 的 calling_model 任务
 *       视为僵死，回拨至 analysis_failed，允许用户自行重试。
 * 阈值取 max(model_timeout_ms + 60s, 10min)，确保正常分析不被误判。
 */
export function runCallingModelWatchdog(): void {
  try {
    const db = getDatabase();
    const configuredTimeoutMs = parseInt(settingsRepository.get('model_timeout_ms') || '60000', 10) || 60000;
    const watchdogMs = Math.max(configuredTimeoutMs + 60_000, 10 * 60_000); // 最少 10 分钟
    const thresholdIso = new Date(Date.now() - watchdogMs).toISOString();

    const stuckTasks = db.prepare(
      `SELECT id, task_code FROM analysis_tasks
       WHERE task_status = 'calling_model' AND datetime(updated_at) < datetime(?)`
    ).all(thresholdIso) as Array<{ id: number; task_code: string }>;

    if (stuckTasks.length === 0) return;

    watchdogLog.warn(`发现 ${stuckTasks.length} 个僵死的 calling_model 任务，自动回拨为 analysis_failed`);
    const updateStmt = db.prepare(
      `UPDATE analysis_tasks
       SET task_status = 'analysis_failed', updated_at = datetime('now')
       WHERE id = ?`
    );
    for (const task of stuckTasks) {
      db.transaction(() => {
        updateStmt.run(task.id);
        // OBS-7：被回拨任务的未完成外发记录同步收口，不能留下永久 sending。
        // 这里只更新可变外发台账；audit_logs 仍仅通过 writeAuditLog 追加封链。
        db.prepare(`UPDATE external_call_audits SET call_status='timeout',
          error_message='调用因任务超时由系统回拨；未取得完成回执'
          WHERE task_id=? AND call_status='sending'`).run(task.id);
        auditRepository.writeAuditLog({
          action_code: 'WATCHDOG_RESET' as any,
          action_target_type: 'analysis_task',
          action_target_id: task.id,
          operator_name: 'system_watchdog',
          detail_json: JSON.stringify({
            reason: `calling_model 状态超过阈值 ${watchdogMs / 1000}s，Watchdog 自动回拨`,
            task_code: task.task_code,
            threshold_iso: thresholdIso,
          }),
        });
      })();
      watchdogLog.warn(`任务 ${task.task_code} (id=${task.id}) 已回拨至 analysis_failed`);
    }
  } catch (err) {
    // Watchdog 本身不能拖垮启动流程
    watchdogLog.warn(`执行失败（跳过）: ${(err as Error).message}`);
  }
}

/** R61：最近一次启动失败的阶段与原文，供 index.ts 组装可诊断的失败弹窗。 */
let _lastBootstrapFailure: StartupFailure | null = null;

/** 最近一次 `bootstrapApp()` 失败的详情；从未失败时为 `null`。 */
export function getLastBootstrapFailure(): StartupFailure | null {
  return _lastBootstrapFailure;
}

/**
 * 初始化数据库、种子数据、Watchdog、ML 服务、归档维护定时器。
 * 由 index.ts 在 app.whenReady() 中调用。
 */
export function bootstrapApp(): boolean {
  // R61：记录"当前跑到哪一步"。只报一句"数据库初始化或迁移失败"时，现场既不知道是植入
  // 语料、迁移还是种子写入炸的，也无从判断该看哪份证据——阶段名是归因的第一刀。
  let stage: StartupStage = 'recover_restores';
  try {
    // S2：应用启动前先处理上次恢复崩溃留下的精确命名 quarantine/rollback，
    // 再打开数据库，避免把半切换状态当成当前正式库继续运行。
    backupService.recoverInterruptedRestores();
    // 必须在 initDatabase 之前：植入的是库文件本身，一旦库被打开就没有安全的替换时机。
    stage = 'seed_bundled_db';
    seedBundledDatabase();
    stage = 'init_database';
    initDatabase();
    // V6.8 S2-4：沙盘新库带上生产库已验证的许可证（重新验签；验不过就不导入）。失败不阻断启动。
    if (isSandboxActive()) {
      try {
        applySandboxLicenseSeed(getSandboxDir(), {
          hasLicense: () => !!settingsRepository.get('license_file'),
          importLicense: (json) => licenseService.importLicense(json),
          log,
        });
      } catch (seedError) { log.warn(`[SandboxLicense] 处理种子许可证失败：${(seedError as Error).message}`); }
    }
    stage = 'integrity_check';
    const integrityReport = referentialIntegrityService.refreshRepairMode();
    if (integrityReport.repair_mode.active) {
      log.warn(`[RepairMode] 检出 ${integrityReport.total_orphans} 条逻辑孤儿、${integrityReport.sqlite_foreign_key_check.length} 条 SQLite FK 异常；应用以只读修复模式启动`);
      // 不 brick 现装机：数据库仍打开、窗口/登录/报告/手工备份恢复均可用。
      // 同时跳过种子、自动配置、回填、Watchdog、ML 与后台维护，避免生成任何新事实。
      return true;
    }
    stage = 'seed_data';
    initializeSeedData();
    stage = 'auto_config';
    applyAutoConfigIfNeeded();
    stage = 'seed_ml_models';
    seedBundledMlModels(); // 独立于上一行的一次性标记，见函数注释
    // 工艺隔离根治：回填存量稳态窗的 process_code（仅触 NULL 行，幂等，失败不阻断）
    try {
      const { historianImportService } = require('../services/historian-import-service') as typeof import('../services/historian-import-service');
      historianImportService.backfillSteadyWindowProcess();
    } catch { /* 回填失败不阻断启动 */ }
    stage = 'watchdog';
    runCallingModelWatchdog(); // 启动时一次性扫描并修复僵死任务
  } catch (err) {
    // 原文不裁剪：被裁掉的往往正是 SQLITE_* 原因码或缺失的表名。
    const detail = err instanceof Error ? (err.stack || err.message) : String(err);
    _lastBootstrapFailure = { stage, message: err instanceof Error ? err.message : String(err) };
    log.error(`Database initialization failed at stage=${stage}: ${detail}`);
    return false;
  }

  // H5 UI 冒烟：GZT_SMOKE=1 时跳过 ML 服务启动——冒烟实例若启动 ML 会
  // ①抢占 17765 端口 ②killOrphanMlProcesses 按命令行匹配误杀生产实例的 ML 进程。
  if (process.env.GZT_SMOKE === '1') {
    log.info('[Smoke] GZT_SMOKE=1：跳过 ML 服务启动');
  } else {
    startMlService(); // 自动启动 ML 服务（含崩溃自动重启）
  }

  // V6.8 S3-c（R22）：数据引擎只在 PRODUCTION、非沙盘、非冒烟、非受控档启动；其余环境一律不启动。
  try {
    const decision = engineStartDecision({
      productionMode: isEngineProductionMode(),
      sandbox: isSandboxActive(),
      smoke: process.env.GZT_SMOKE === '1' || !!process.env.GZT_SMOKE_USERDATA,
      securityProfile: engineSecurityProfile(),
    });
    if (decision.start) mlEngineOrchestrator.start();
    else log.info(`[MlEngine] 数据引擎未启动：${decision.reason}`);
  } catch (engineError) { log.warn(`[MlEngine] 数据引擎启动判定失败：${(engineError as Error).message}`); }

  // W4-1 健康探针：启动 2 分钟后生效，每 60 秒检测一次；连续 3 次失败视为僵死进程，强制重启
  const ML_HEALTH_PROBE_START_DELAY_MS = 2 * 60 * 1000;
  const ML_HEALTH_PROBE_INTERVAL_MS = 60 * 1000;
  setTimeout(() => {
    setInterval(async () => {
      if (!mlProcess || mlUserStopped || getIsQuitting() || mlBuildInProgress) return;
      try {
        const healthy = await mlBridgeService.isHealthy();
        if (healthy) {
          mlHealthFailCount = 0;
          return;
        }
        mlHealthFailCount++;
        writeMlLog(`[PROBE] unhealthy (${mlHealthFailCount}/3)`);
        if (mlHealthFailCount < 3) return;
        // 连续 3 次失败 → 僵死进程，触发强制重启（不经 stopMlService，保留 mlUserStopped=false）
        mlHealthFailCount = 0;
        mlLog.error('健康探针连续 3 次失败，强制重启僵死进程');
        writeMlLog('[PROBE] zombie detected, forcing restart');
        const pid = mlProcess?.pid;
        try { mlProcess?.kill('SIGTERM'); } catch { /* 忽略 */ }
        if (process.platform === 'win32' && typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
          spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 });
        }
        // 注意：此处不手动置 mlProcess=null，由 exit 事件处理器负责（保持逻辑单一）
      } catch { /* 探针本身报错不影响主流程 */ }
    }, ML_HEALTH_PROBE_INTERVAL_MS);
  }, ML_HEALTH_PROBE_START_DELAY_MS);

  // P2-T10 冷热分离：启动数据库维护服务（每 4 小时归档 + 空闲门控的 WAL/VACUUM）
  setTimeout(() => {
    archiveMaintenanceService.runMaintenance(); // 启动后延迟 5 分钟首次运行（避免启动抖动）
  }, 5 * 60 * 1000);
  setInterval(() => {
    archiveMaintenanceService.runMaintenance();
  }, MAINTENANCE_INTERVAL_MS);

  // P1：高频空闲扫描——仅跑"重维护"（WAL TRUNCATE / VACUUM，内部按空闲门控）。
  // 使重维护在用户离开后约一个扫描周期（10 分钟）内完成，而非苦等下一个 4h 节拍；
  // 活跃中则各方法内部自动跳过，绝不在会话中途冻结 UI。
  const HEAVY_IDLE_SWEEP_MS = 10 * 60 * 1000;
  setInterval(() => {
    if (isSandboxActive()) return; // 沙箱模式不对生产库做重维护
    archiveMaintenanceService.runHeavyMaintenanceIfIdle();
  }, HEAVY_IDLE_SWEEP_MS);

  // W4-3：每日首启自动备份（事件驱动，替代旧 hourly timer）
  // 条件：auto_backup_hours > 0（已启用）+ 已设置统一密码 + 今日日期与上次备份日期不同
  // 延迟 5 分钟，错开 ML 启动/维护/DB 初始化的抖动期，避免并发写冲突
  setTimeout(async () => {
    try {
      if (isSandboxActive()) return; // H6：沙箱模式禁用
      const hours = parseInt(settingsRepository.get('auto_backup_hours') || '0', 10) || 0;
      if (hours <= 0 || !backupService.hasStoredPassword()) return;
      const today = new Date().toISOString().slice(0, 10);
      const lastDate = settingsRepository.get('auto_backup_daily_date') || '';
      if (lastDate === today) return; // 今日已备份，跳过
      const res = await backupService.createAutoBackup('系统(每日首启备份)');
      if (res.success) {
        settingsRepository.set('auto_backup_daily_date', today);
        backupLog.info(`每日首启备份完成: ${res.filePath}`);
      } else if (!res.skipped) {
        backupLog.warn(`每日首启备份失败: ${res.error}`);
      }
    } catch (e) {
      backupLog.warn(`每日首启备份异常: ${(e as Error).message}`);
    }
  }, 5 * 60 * 1000);
  return true;
}

/**
 * W4-3：退出时最优努力备份。
 * 调用方在 `before-quit` 中先 `event.preventDefault()`，再调用此函数；
 * 备份完成或超时（5s）后，`onDone` 回调执行退出清理（stopMlService / closeDatabase / app.exit）。
 * @returns true 如果已触发备份（调用方应 preventDefault），false 如果跳过（不需要 preventDefault）
 */
export function scheduleQuitBackup(onDone: () => void): boolean {
  try {
    if (isSandboxActive()) return false;
    const hours = parseInt(settingsRepository.get('auto_backup_hours') || '0', 10) || 0;
    if (hours <= 0 || !backupService.hasStoredPassword()) return false;
    const timeout = setTimeout(() => {
      quitLog.warn('超时（5s），强制退出');
      onDone();
    }, 5000);
    backupService.createAutoBackup('系统(退出备份)')
      .then((res) => {
        if (res.success) quitLog.info(`退出备份完成: ${res.filePath}`);
        else if (!res.skipped) quitLog.warn(`失败: ${res.error}`);
      })
      .catch((e) => quitLog.warn(`异常: ${(e as Error).message}`))
      .finally(() => {
        clearTimeout(timeout);
        onDone();
      });
    return true;
  } catch (e) {
    quitLog.warn(`配置读取失败: ${(e as Error).message}`);
    return false;
  }
}
