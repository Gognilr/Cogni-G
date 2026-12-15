/**
 * V6.4 A2：数据目录可配置。
 *
 * 现场诉求不是"安全"，是两件很具体的事：库别占系统盘；库要落在 IT 备份策略覆盖得到的卷上
 * （`%APPDATA%` 通常不在备份范围内，机器一坏数据就没了）。
 *
 * ── 设计约束（三条都是被前面的事故教出来的）────────────────────────────────
 * ① **指针文件必须放在默认 userData**，不能放数据目录里——数据目录在哪正是它要回答的问题。
 *    与 `sandbox-mode.ts` 的 `FLAG_FILE` 同构，那是本仓库已验证过的启动期重定向模式。
 * ② **必须在任何 userData 消费者被 require 之前生效**（database / logger / ml-paths /
 *    database/logger/ml-paths 都在模块顶层解析路径），且要**早于 A1 旧目录搬迁**——搬迁的目标
 *    应当是"实际存数据的地方"。
 * ③ **fail-closed，绝不回落默认目录**。这是本模块最重要的性质：目标盘掉线时若静默回落，
 *    用户看到的是一个全新空库，也就是 A1-F 那场"我的数据全没了"再演一遍——而且这次磁盘上
 *    是真的没有。宁可开不起来并说清楚原因，也不能装作没事。
 *
 * 判据与 A1-F 同源：**看主库文件在不在目标位置**。配置动作本身先搬迁、**搬成功之后才写指针**，
 * 所以"有指针却没有主库"必定是异常态（盘掉线／目录被删），不是合法的中间态。
 */
import { app } from 'electron';
import path from 'path';
import fs from 'fs';
import { IncompleteDataMove, MAIN_DB_FILE_NAME, moveDirectoryContents } from './user-data-layout';

/** 指针文件名（位于**默认** userData 目录内）。 */
export const DATA_LOCATION_FILE_NAME = 'data-location.json';

export interface DataLocationPointer {
  /** 用户配置的数据目录绝对路径。 */
  data_dir: string;
  /** 写入时间，仅供排查。 */
  configured_at?: string;
}

export type DataLocationReason =
  | 'no_pointer'        // 未配置，用默认目录（现状行为）
  | 'redirected';       // 已配置且校验通过

export interface DataLocationResult {
  reason: DataLocationReason;
  /** 实际生效的数据目录。 */
  dataDir: string;
  /** 默认目录（指针文件所在处）。 */
  defaultDir: string;
}

export class DataLocationError extends Error {
  readonly errorCode = 'DATA_LOCATION_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'DataLocationError';
  }
}

/** 指针文件路径。必须在 setPath 之前取，故显式接收默认目录而不是再查一次 userData。 */
export function pointerFilePath(defaultDir: string): string {
  return path.join(defaultDir, DATA_LOCATION_FILE_NAME);
}

/**
 * 读取并校验指针。**任何异常都抛错，不返回"当作没配置"**——指针文件损坏时若静默用默认
 * 目录，同样会新建空库，与目标盘掉线是同一类后果。
 */
export function readPointer(defaultDir: string): DataLocationPointer | null {
  const file = pointerFilePath(defaultDir);
  // pending 是同目录的待提交指针。只有原子替换成功或原位完整回滚才会消失。
  const pending = file + '.pending';
  try {
    fs.lstatSync(pending);
    throw new DataLocationError(`数据搬迁未完成，已停止开库。请核对迁移记录中的原目录与目标目录：${pending}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new DataLocationError(
      `数据目录配置文件无法读取：${file}（${(error as Error).message}）。`
      + '已中止启动——继续启动会落到默认目录并新建一个空库，你会以为数据丢了。'
      + '请修复该文件的访问权限，或删除它以恢复使用默认数据目录。',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DataLocationError(
      `数据目录配置文件内容损坏（不是合法 JSON）：${file}。`
      + '已中止启动——继续启动会落到默认目录并新建一个空库。'
      + '请修正该文件，或删除它以恢复使用默认数据目录（默认目录中的数据不受影响）。',
    );
  }

  const dir = (parsed as DataLocationPointer | null)?.data_dir;
  if (typeof dir !== 'string' || dir.trim() === '') {
    throw new DataLocationError(
      `数据目录配置文件缺少有效的 data_dir：${file}。`
      + '已中止启动，理由同上；删除该文件即可恢复使用默认数据目录。',
    );
  }
  return { data_dir: dir.trim(), configured_at: (parsed as DataLocationPointer).configured_at };
}

/**
 * 启动期解析出的**默认** userData 目录。
 *
 * 重定向生效后 `app.getPath('userData')` 返回的是配置目录，默认目录（指针文件所在处）
 * 就再也问不出来了。重新按 `appData + 产品名` 推一遍会变成第二个事实源，且会被沙箱重定向
 * 带偏；所以在唯一一次能正确取到它的时刻记下来。
 */
let startupDefaultDir: string | null = null;

/**
 * 指针文件所在的默认目录。启动期重定向未跑过时（冒烟／沙箱／测试）回落当前 userData——
 * 那种情形下两者本就相同。
 */
export function defaultUserDataDir(): string {
  return startupDefaultDir || app.getPath('userData');
}

/**
 * A2 启动期重定向。必须在 index.ts 顶部、早于 A1 旧目录搬迁与任何 userData 消费者。
 *
 * 冒烟／沙箱走各自独立的 userData，与本机数据目录配置正交，由调用方跳过。
 */
export function applyConfiguredDataDirAtStartup(): DataLocationResult {
  const defaultDir = app.getPath('userData');
  startupDefaultDir = defaultDir;
  const pointer = readPointer(defaultDir);
  if (!pointer) {
    return { reason: 'no_pointer', dataDir: defaultDir, defaultDir };
  }

  const target = path.resolve(pointer.data_dir);
  if (path.resolve(defaultDir) === target) {
    if (!canReopenDataDir(defaultDir, target)) {
      throw new DataLocationError(`恢复默认目录后没有可用主库，已阻止创建空库：${target}`);
    }
    // 指向默认目录本身：等价于未配置，但保留指针（用户可能只是显式写了一遍）。
    return { reason: 'no_pointer', dataDir: defaultDir, defaultDir };
  }

  if (!fs.existsSync(target)) {
    throw new DataLocationError(
      `已配置的数据目录不存在：${target}。`
      + '常见原因是该盘符未挂载（移动硬盘／网络盘未连接）或目录被移动、删除。'
      + '**已中止启动，绝不改用默认目录**——那样会新建一个空库，让你以为数据丢了，而数据其实在上述路径里。'
      + '请接好该盘或恢复该目录后重试；确实要改回默认目录，请删除默认目录下的 '
      + `${DATA_LOCATION_FILE_NAME}。`,
    );
  }

  // 判据与 A1-F 同源：主库在不在。配置流程保证"先搬完再写指针"，故此态必为异常。
  if (!canReopenDataDir(defaultDir, target)) {
    throw new DataLocationError(
      `已配置的数据目录存在，但其中没有主库文件：${path.join(target, MAIN_DB_FILE_NAME)}。`
      + '配置流程是「先完成搬迁、搬成功后才写配置」，所以这个状态说明数据目录被清空或只搬了一半。'
      + '**已中止启动，绝不改用默认目录并新建空库**。'
      + `请从备份恢复，或删除默认目录下的 ${DATA_LOCATION_FILE_NAME} 以改回默认数据目录。`,
    );
  }

  // 可写性：只读盘上启动会在后续写库时才炸，那时报错离根因很远。
  try {
    const probe = path.join(target, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
  } catch (error) {
    throw new DataLocationError(
      `已配置的数据目录不可写：${target}（${(error as Error).message}）。`
      + '已中止启动——带着只读的数据目录跑下去，会在后续任意一次写库时炸，那时的报错离根因很远。',
    );
  }

  app.setPath('userData', target);
  return { reason: 'redirected', dataDir: target, defaultDir };
}

/** 只允许在指针仍指向原位且原位确有非空库时恢复连接。 */
export function canReopenDataDir(defaultDir: string, currentDir: string): boolean {
  try {
    const configured = readPointer(defaultDir)?.data_dir ?? defaultDir;
    const stat = fs.statSync(path.join(currentDir, MAIN_DB_FILE_NAME));
    return path.resolve(configured) === path.resolve(currentDir) && stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export interface ChangeDataDirResult {
  movedFrom: string;
  movedTo: string;
  /** 目标已存在同名项而跳过的条目（正常应为空或仅 Electron 脚手架）。 */
  skipped: string[];
}

/**
 * 变更数据目录：**先整体搬迁，搬成功之后才写指针**。
 *
 * 顺序不能反。若先写指针再搬，搬到一半失败就会留下"指针指向新目录、数据还在旧目录"的状态，
 * 下次启动直接撞上 `applyConfiguredDataDirAtStartup` 的中止分支，而用户并不知道数据在哪。
 * 先创建未生效的中断标记，最后以同目录 rename 提交；提交失败则按搬迁流水回滚。
 *
 * 调用方负责：管理员鉴权、关闭数据库连接、以及成功后要求重启（进程内已解析的路径不会回溯生效）。
 */
export function changeDataDir(currentDataDir: string, defaultDir: string, rawTarget: string): ChangeDataDirResult {
  const input = rawTarget.trim();
  if (!path.isAbsolute(input)) {
    throw new DataLocationError('数据目录必须是绝对路径。');
  }
  const target = path.resolve(input);
  if (path.resolve(currentDataDir) === target) {
    throw new DataLocationError('新数据目录与当前数据目录相同，无需变更。');
  }
  // 搬到自己的子目录里会在遍历过程中自我吞噬。
  const rel = path.relative(path.resolve(currentDataDir), target);
  if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new DataLocationError(`新数据目录不能位于当前数据目录内部：${target}`);
  }

  // 目标所在盘必须已挂载。盘不在时 mkdir 会失败，但报错信息对现场没有指导性。
  const root = path.parse(target).root;
  if (!path.relative(root, target) || (process.env.USERPROFILE && !path.relative(process.env.USERPROFILE, target))) {
    throw new DataLocationError('不能将磁盘根目录或用户主目录作为数据目录，请选择专用子目录。');
  }
  if (root && !fs.existsSync(root)) {
    throw new DataLocationError(`目标盘不存在或未挂载：${root}。请先接好该盘再配置。`);
  }

  if (fs.existsSync(path.join(target, MAIN_DB_FILE_NAME))) {
    throw new DataLocationError(
      `目标目录里已经有一个主库：${path.join(target, MAIN_DB_FILE_NAME)}。`
      + '合并两个库没有正确答案，不替你做主。请换一个空目录，或先自行处置该目录中的数据。',
    );
  }

  if (!canReopenDataDir(defaultDir, currentDataDir)) {
    throw new DataLocationError('数据目录与当前主库不一致，或存在未完成的搬迁。已停止操作。');
  }
  const file = pointerFilePath(defaultDir);
  const pending = file + '.pending';
  const pointer = { data_dir: target, source_dir: currentDataDir, configured_at: new Date().toISOString() };
  const fd = fs.openSync(pending, 'wx');
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(pointer, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const conflicts = moveDirectoryContents(currentDataDir, target, () => {
      const stat = fs.statSync(path.join(target, MAIN_DB_FILE_NAME));
      if (!stat.isFile() || !stat.size) throw new Error('新目录未找到非空主库');
      fs.renameSync(pending, file);
    });
    if (conflicts.length) {
      throw new Error(`目标存在同名应用数据：${conflicts.map(name => path.join(target, name)).join('、')}`);
    }
  } catch (error) {
    const reason = (error as Error).message;
    if (error instanceof IncompleteDataMove) {
      throw new DataLocationError(`${reason}。回滚未完成，禁止重开。请核对：${pending}`);
    }
    // 无迁移、预检拒绝或已完整退回；既有指针在整个失败路径均未被覆盖。
    try {
      fs.unlinkSync(pending);
    } catch (cleanup) {
      throw new DataLocationError(`${reason}。迁移标记未撤销，禁止重开：${pending}（${(cleanup as Error).message}）`);
    }
    throw new DataLocationError(`数据目录未变更：${reason}`);
  }

  return { movedFrom: currentDataDir, movedTo: target, skipped: [] };
}

/**
 * R66：给卸载器用的「数据目录在哪」提示文件，**纯文本、一行、绝对路径**。
 *
 * 为什么不让 NSIS 直接读 `data-location.json`：NSIS 没有 JSON 解析，只能做字符串查找，
 * 而 JSON 里的 Windows 路径是 `C:\\Users\\…` 这种双反斜杠转义形态，反转义写错一处，
 * 卸载器就会去删一个**不存在的路径**（用户以为清干净了，其实原封不动），或者更糟——
 * 删到别处去。所以这里把「最终生效的数据目录」以卸载器能直接用的形态另写一份。
 *
 * 放在**默认** userData 目录：卸载器只认得出默认位置，数据目录在哪正是它要问的问题。
 * 每次启动都重写（幂等、一行字），避免"配置改过但提示文件还是旧路径"。
 *
 * 失败不抛错：这只是卸载体验，不能因为它写不进去就拦住启动。
 */
export const UNINSTALL_DATA_DIR_HINT_FILE = 'uninstall-data-dir.txt';

export function writeUninstallDataDirHint(defaultDir: string, dataDir: string): void {
  try {
    fs.mkdirSync(defaultDir, { recursive: true });
    fs.writeFileSync(path.join(defaultDir, UNINSTALL_DATA_DIR_HINT_FILE), '\uFEFF' + path.resolve(dataDir), { encoding: 'utf16le' });
  } catch { /* 卸载体验降级为"只删默认目录"，不影响启动 */ }
}

/** 清除配置，改回默认数据目录。数据搬回默认目录由调用方用 `changeDataDir` 完成。 */
export function clearPointer(defaultDir: string): void {
  const file = pointerFilePath(defaultDir);
  try { if (fs.existsSync(file)) fs.rmSync(file, { force: true }); } catch (error) {
    throw new DataLocationError(`数据目录配置文件删除失败：${file}（${(error as Error).message}）`);
  }
}
