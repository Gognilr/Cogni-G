/**
 * 随包演示语料的植入判据与目标机残留清理（V6.6 R65）。
 *
 * 为什么单独成模块：这里全是 fs 纯逻辑，长在 `bootstrap.ts` 里就只能靠 stub `electron`
 * 才跑得起来，而"这台机器该不该重植"这条判据一旦散在调用方各自推断，就会重犯
 * R64 那类"同一个身份判据两处不一致"的错。本模块**不导入 electron**，版本号与目录
 * 全部由调用方显式传入，因此可以被门直接 require 并用临时目录逐分支逼出来。
 */
import fs from 'fs';
import path from 'path';
import { MAIN_DB_FILE_NAME, ARCHIVE_DB_FILE_NAME, SNAPSHOT_DIR_NAME } from './user-data-layout';

/** 语料落款：记录"这台机器上现在这个库，来自哪一份随包语料"。 */
export const SEED_ORIGIN_FILE_NAME = '.seed-db-origin.json';
/** 被重植换下来的旧数据的封存目录前缀。 */
export const SUPERSEDED_DIR_PREFIX = 'superseded-';
/** 只保留最近一份封存目录——再往前的旧库对一次性演示包没有价值，留着只吃磁盘。 */
export const SUPERSEDED_KEEP = 1;
/** 逃生阀：置 1 时保留目标机已有数据、放弃植入（= R65 之前的行为）。 */
export const KEEP_EXISTING_DB_ENV = 'COGNIG_KEEP_EXISTING_DB';

/** 随包语料目录名（相对 `process.resourcesPath`）。 */
export const SEED_DB_DIR_NAME = 'seed-db';

/**
 * V6.8 S2-4（R19）：**干净客户包**——已打包，且包内没有随包语料目录 `resources/seed-db`。
 * 判的是包的身份（与 `planSeedDatabaseAction` 的 `skip_no_corpus` 同一判据），不是目标机的状态：
 * 带语料的是内部功能测试包（V6.7 B7 那类研发 / 正式二元对照要靠首启选择），不带的是交给客户的包。
 * 未打包（开发、测试）一律不算，保持现状。
 */
export function isCleanCustomerPackage(input: {
  isPackaged: boolean;
  resourcesPath?: string | null;
  exists?: (target: string) => boolean;
}): boolean {
  if (!input.isPackaged) return false;
  const resourcesPath = typeof input.resourcesPath === 'string' ? input.resourcesPath.trim() : '';
  if (!resourcesPath) return false; // 连资源目录都不知道时不冒进：按非干净包处理，走原来的首启询问
  const exists = input.exists ?? ((target: string) => fs.existsSync(target));
  return !exists(path.join(resourcesPath, SEED_DB_DIR_NAME));
}

export interface SeedCorpusOrigin {
  appVersion: string;
  mainSize: number;
  mainMtimeMs: number;
  archiveSize: number;
}

/** 一条要清理的残留。`drop` 为真表示直接删（不封存）。 */
export interface ResidueEntry {
  /** 相对数据目录的路径。 */
  rel: string;
  drop: boolean;
  /** 人话原因，直接进日志——现场归因靠的就是这句。 */
  why: string;
}

export type SeedActionKind =
  | 'skip_no_corpus'      // 包里没带语料（干净包 / 正式包）：一个字节都不碰目标机的库
  | 'skip_same_origin'    // 目标机的库已经是本包这份语料
  | 'skip_existing_production' // 已有主库自己声明为 PRODUCTION：绝不拿演示库替换
  | 'skip_opt_out'        // 调用方显式要求保留已有数据
  | 'reseed';             // 清掉残留（如有）后植入

export interface SeedPlan {
  action: SeedActionKind;
  /** `reseed` 时要清理的残留，**按处理顺序**。其它 action 恒为空数组。 */
  residue: ResidueEntry[];
  /** 本包语料的落款；`skip_no_corpus` 时为 null。 */
  origin: SeedCorpusOrigin | null;
  /** 目标机上读到的落款（无或损坏时为 null）。 */
  stampedOrigin: SeedCorpusOrigin | null;
  /** 人话理由，直接进日志。 */
  reason: string;
}

export interface SeedPlanInput {
  /** 随包语料目录（`resources/seed-db`）。不存在即判 `skip_no_corpus`。 */
  srcDir: string;
  /** 目标机数据目录（主库所在目录）。 */
  dataDir: string;
  /** 当前应用版本，落款的一部分。 */
  appVersion: string;
  /** 逃生阀是否打开。 */
  keepExisting: boolean;
  /** 已有主库自己的 active 运行模式；由调用方在打开正式连接前只读探测。 */
  existingRuntimeMode?: 'DEMO' | 'DEVELOPMENT' | 'PRODUCTION' | null;
}

export interface ResidueLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/**
 * 随包语料的身份。三个信号都是**免费**的（不必哈希 200 MB）：
 * - `mainSize`：换一份语料几乎必然换大小。
 * - `mainMtimeMs`：出包时 `COGNIG_FIELD_TEST_EPOCH` 把包内文件 mtime 固定成确定值
 *   （`source_date_epoch` 的本意），所以它是"这份语料来自哪一次出包"的稳定标记，
 *   不是运行期噪声。
 * - `appVersion`：换版本必然重植。
 *
 * **如实登记局限**：三者全同而内容不同的语料会被认成同一份（同一次出包里换掉库文件
 * 且大小分毫不差）。真要杜绝需要每次启动哈希 200 MB，不值得；走既定两步出包命令时
 * 这种组合不会出现。
 */
export function bundledCorpusOrigin(srcDir: string, appVersion: string): SeedCorpusOrigin | null {
  const mainSrc = path.join(srcDir, MAIN_DB_FILE_NAME);
  if (!fs.existsSync(mainSrc)) return null;
  const mainStat = fs.statSync(mainSrc);
  const archiveSrc = path.join(srcDir, ARCHIVE_DB_FILE_NAME);
  return {
    appVersion,
    mainSize: mainStat.size,
    mainMtimeMs: Math.floor(mainStat.mtimeMs),
    archiveSize: fs.existsSync(archiveSrc) ? fs.statSync(archiveSrc).size : 0,
  };
}

export function readSeedOrigin(dataDir: string): SeedCorpusOrigin | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(dataDir, SEED_ORIGIN_FILE_NAME), 'utf-8')
    ) as Partial<SeedCorpusOrigin>;
    if (typeof parsed.mainSize !== 'number' || typeof parsed.mainMtimeMs !== 'number') return null;
    return {
      appVersion: String(parsed.appVersion ?? ''),
      mainSize: parsed.mainSize,
      mainMtimeMs: parsed.mainMtimeMs,
      archiveSize: typeof parsed.archiveSize === 'number' ? parsed.archiveSize : 0,
    };
  } catch {
    return null;   // 缺失或损坏都按"没有落款"处理 → 重植，而不是报错卡住启动
  }
}

export function writeSeedOrigin(dataDir: string, origin: SeedCorpusOrigin): void {
  fs.writeFileSync(path.join(dataDir, SEED_ORIGIN_FILE_NAME), JSON.stringify(origin, null, 2), 'utf-8');
}

export function sameCorpusOrigin(a: SeedCorpusOrigin, b: SeedCorpusOrigin): boolean {
  return a.appVersion === b.appVersion
    && a.mainSize === b.mainSize
    && a.mainMtimeMs === b.mainMtimeMs
    && a.archiveSize === b.archiveSize;
}

/**
 * 重植前要清掉的目标机残留，**按处理顺序**返回。
 *
 * 顺序不是随意的：每个库的 `-wal`/`-shm` 排在 `.db` **之前**。搬走一个库的过程若在中途
 * 断掉，"主库已走、WAL 还留着"会让下一步植入的新主库配上一份陌生 WAL——那是 SQLite
 * 唯一会静默读出错乱状态的组合。伴生文件先走则最坏只留下一个孤儿 `-wal`，下一轮会被
 * 当作残留一并清掉。
 */
export function reseedResidueEntries(dataDir: string): ResidueEntry[] {
  const entries: ResidueEntry[] = [];
  for (const dbName of [MAIN_DB_FILE_NAME, ARCHIVE_DB_FILE_NAME]) {
    for (const suffix of ['-wal', '-shm', '']) {
      const rel = dbName + suffix;
      if (fs.existsSync(path.join(dataDir, rel))) entries.push({ rel, drop: false, why: '旧库' });
    }
  }
  // 快照是**正被换掉那个库**的快照。留着既吃约 1 GB 磁盘，又会让"从快照恢复"把旧库整个
  // 复活（比没用更糟），所以直接删而不封存。
  if (fs.existsSync(path.join(dataDir, SNAPSHOT_DIR_NAME))) {
    entries.push({ rel: SNAPSHOT_DIR_NAME, drop: true, why: '指向旧库的快照池' });
  }
  // 旧安装留下的 ml/models 会让随包模型植入**逐目录跳过**（见 bootstrap.seedBundledMlModels
  // 的 existsSync 判断），现场表现是"ML 起来了、一加载正确模型就被拒"（信任清单白名单
  // fail-closed）。语料换了、模型不换＝证据链对不上，所以一并封存让它重植。
  if (fs.existsSync(path.join(dataDir, 'ml', 'models'))) {
    entries.push({ rel: path.join('ml', 'models'), drop: false, why: '旧安装的 ML 模型' });
  }
  return entries;
}

/**
 * 判据的**唯一入口**：这台机器该不该植入语料、要先清掉什么。
 *
 * 判的是**包的身份**（带不带语料），不是目标机的状态——见 `bootstrap.seedBundledDatabase`
 * 的整段说明。调用方只负责执行，不得另行推断。
 */
export function planSeedDatabaseAction(input: SeedPlanInput): SeedPlan {
  const { srcDir, dataDir, appVersion, keepExisting, existingRuntimeMode = null } = input;

  if (!fs.existsSync(srcDir)) {
    return {
      action: 'skip_no_corpus', residue: [], origin: null, stampedOrigin: null,
      reason: '本包不含随包语料（干净包 / 正式包），不触碰目标机的任何数据',
    };
  }

  const origin = bundledCorpusOrigin(srcDir, appVersion);
  const stampedOrigin = readSeedOrigin(dataDir);
  if (!origin) {
    // 带了 seed-db 目录却没有主库＝出包出错了。交给调用方抛，别静默当成干净包。
    return {
      action: 'reseed', residue: [], origin: null, stampedOrigin,
      reason: `随包语料目录存在但缺少主库：${path.join(srcDir, MAIN_DB_FILE_NAME)}`,
    };
  }

  // 已经是本包这份语料就什么都不做。**必须同时要求主库真的在**：只认落款的话，
  // 人工删掉库、留下落款的机器会被判成"已植入"，然后以空库启动。
  const mainExists = fs.existsSync(path.join(dataDir, MAIN_DB_FILE_NAME));
  if (stampedOrigin && sameCorpusOrigin(stampedOrigin, origin) && mainExists) {
    return {
      action: 'skip_same_origin', residue: [], origin, stampedOrigin,
      reason: '目标机的库已是本包随包语料（落款一致），无需植入',
    };
  }

  // J83：正式库按设计没有演示语料落款。旧判据把“没有落款”误当成“旧演示库”，
  // 第二次启动就会封存正式库并植入 DEVELOPMENT 演示库。运行模式档案是库内权威事实；
  // 一旦已有主库明确声明 PRODUCTION，随包演示语料只能跳过，不能用落款缺失反推身份。
  if (mainExists && existingRuntimeMode === 'PRODUCTION') {
    return {
      action: 'skip_existing_production', residue: [], origin, stampedOrigin,
      reason: '已有主库的运行模式为 PRODUCTION：保留生产数据，跳过随包演示语料植入',
    };
  }

  const residue = reseedResidueEntries(dataDir);

  if (residue.length > 0 && keepExisting) {
    return {
      action: 'skip_opt_out', residue: [], origin, stampedOrigin,
      reason: `${KEEP_EXISTING_DB_ENV}=1：保留目标机已有数据（${residue.map(e => e.rel).join('、')}），跳过随包语料植入。`
        + '演示账号不会存在，登录会报"用户名或密码错误"——这是该开关的预期后果。',
    };
  }

  const why = stampedOrigin ? '落款与本包不符' : (mainExists ? '有库但无落款' : '全新数据目录');
  return {
    action: 'reseed', residue, origin, stampedOrigin,
    reason: residue.length > 0
      ? `检测到与本包语料不一致的残留 ${residue.length} 项（${residue.map(e => `${e.rel}=${e.why}`).join('、')}），${why} → 自动清理后重新植入`
      : `${why} → 植入随包语料`,
  };
}

/**
 * 把残留清走。返回封存目录路径（没有需要封存的则 `null`，仍算成功）；
 * 失败时把已搬的整体退回并抛错——调用方据此放弃植入，绝不在半清理状态上植入新库。
 *
 * **先做全部"搬"、再做全部"删"**：删是不可回滚的，必须等所有可回滚步骤都成功之后才动手。
 * 顺序颠倒的话，搬迁失败时快照池已经没了，退回就成了假的。
 */
export function clearResidueForReseed(
  dataDir: string,
  entries: ResidueEntry[],
  log: ResidueLogger,
  nowIso: string = new Date().toISOString()
): string | null {
  const supersededDir = path.join(dataDir, SUPERSEDED_DIR_PREFIX + nowIso.replace(/[:.]/g, '-'));
  const moved: Array<{ from: string; to: string }> = [];

  try {
    for (const entry of entries.filter(e => !e.drop)) {
      const from = path.join(dataDir, entry.rel);
      // 封存目录内用扁平名，避免 ml/models 这类嵌套路径要额外建父目录。
      const to = path.join(supersededDir, entry.rel.replace(/[\\/]/g, '_'));
      fs.mkdirSync(supersededDir, { recursive: true });
      fs.renameSync(from, to);              // 同卷改名：瞬时、原子
      moved.push({ from, to });
    }
  } catch (err) {
    // 退回顺序与搬迁顺序一致（伴生文件先、主库最后），保住"主库最后到位"这个不变量。
    for (const item of moved) {
      try {
        fs.renameSync(item.to, item.from);
      } catch (rollbackError) {
        // 退不回去才是真正危险的状态：两侧路径都要打出来，否则无从人工恢复。
        log.error(`残留封存回退失败，需人工处理：${item.to} → ${item.from}（${rollbackError}）`);
      }
    }
    try { fs.rmSync(supersededDir, { recursive: true, force: true }); } catch { /* 空目录清不掉可忽略 */ }
    throw new Error(`清理目标机残留失败，已放弃本次植入（原库未被改动）：${err instanceof Error ? err.message : String(err)}`);
  }

  for (const entry of entries.filter(e => e.drop)) {
    fs.rmSync(path.join(dataDir, entry.rel), { recursive: true, force: true });
    log.info(`已删除${entry.why}：${entry.rel}`);
  }

  if (moved.length === 0) return null;
  log.info(`已封存 ${moved.length} 项旧数据到 ${path.basename(supersededDir)}/：${moved.map(m => path.basename(m.to)).join('、')}`);
  return supersededDir;
}

/** 只留最近 `SUPERSEDED_KEEP` 份封存目录，避免反复重装把磁盘吃光。 */
export function pruneSupersededDirs(dataDir: string, log: ResidueLogger): void {
  try {
    const dirs = fs.readdirSync(dataDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && e.name.startsWith(SUPERSEDED_DIR_PREFIX))
      .map(e => e.name)
      .sort()               // 名字里是 ISO 时间戳，字典序 = 时间序
      .reverse();
    for (const stale of dirs.slice(SUPERSEDED_KEEP)) {
      fs.rmSync(path.join(dataDir, stale), { recursive: true, force: true });
      log.info(`已清理更早的封存目录：${stale}`);
    }
  } catch (err) {
    log.warn(`封存目录轮转失败（不影响启动）: ${err}`);
  }
}
