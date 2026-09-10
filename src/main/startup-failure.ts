/**
 * V6.6 R61：启动期致命失败的**可诊断化**唯一出口。
 *
 * 起因是一次真实现场故障：全新安装的现场包弹出「数据库初始化或迁移失败，应用未启动」，
 * 弹窗里**没有错误原文、没有失败阶段、没有日志路径**，实施人员唯一能做的事是把这句话
 * 转述回来。更糟的是日志目录名跟着 `app.getName()` 走，老版本是英文包名
 * `chemical-process-decision-client`、改名后才是「工智策」，于是按产品名去找日志的人
 * 一无所获（`logger.ts` 又把写日志的异常整个吞掉，找不到不等于没写）。一次本可自助
 * 定位的故障，因此耗掉了数轮往返。
 *
 * 所以这里守的不是"文案好看"，是**故障现场的可取证性**：弹窗必须同时给出
 * ①失败阶段 ②错误原文 ③日志文件绝对路径 ④数据目录绝对路径，并且提供一个不用打字
 * 就能打开日志目录的按钮——现场机上没有开发环境，让人手打中文路径就是这次踩的坑。
 *
 * `describeStartupFailure()` 是纯函数（不碰 electron），因此可以被门直接断言；
 * `reportStartupFailure()` 负责真正弹窗，并按 `app.isReady()` 二选一：ready 之前只有
 * `showErrorBox` 可用（A2/A1 的数据目录失败就发生在那一段），ready 之后用带按钮的
 * `showMessageBoxSync`。两个调用点共用同一段文本，不再各写各的。
 */
import { app, dialog, shell, clipboard } from 'electron';
import path from 'path';

/** 启动阶段标识。出现在弹窗与日志里，用来把"哪一步炸的"一次说清。 */
export type StartupStage =
  | 'data_location'            // A2/A1：数据目录解析与旧目录搬迁
  | 'recover_restores'         // 上次恢复中断的 quarantine/rollback 收尾
  | 'seed_bundled_db'          // 随包语料植入
  | 'init_database'            // 打开数据库 + schema 迁移
  | 'integrity_check'          // 参照完整性体检
  | 'seed_data'                // 平台种子数据
  | 'auto_config'              // 首次自动配置
  | 'seed_ml_models'           // 随包 ML 模型植入
  | 'watchdog';                // 僵死任务扫描

export interface StartupFailure {
  stage: StartupStage;
  /** 错误原文（`String(err)`，不裁剪——被裁掉的往往正是原因码）。 */
  message: string;
}

/** 阶段的人话名称。现场看到的是这一列，不是枚举值。 */
export const STAGE_LABEL: Record<StartupStage, string> = {
  data_location:    '定位数据目录',
  recover_restores: '收尾上次中断的恢复',
  seed_bundled_db:  '植入随包语料库',
  init_database:    '打开数据库并执行迁移',
  integrity_check:  '参照完整性体检',
  seed_data:        '写入平台种子数据',
  auto_config:      '首次自动配置',
  seed_ml_models:   '植入随包 ML 模型',
  watchdog:         '启动时任务体检',
};

export interface StartupPaths {
  /** userData 绝对路径。 */
  userDataDir: string;
  /** 日志文件绝对路径。 */
  logFile: string;
  /** 主库绝对路径。 */
  dbPath: string;
}

/**
 * 组装弹窗正文。**纯函数**，门直接断言它的产物。
 *
 * 四项缺一不可：缺阶段就只知道"数据库有问题"，缺原文就无法归因，缺日志路径就找不到
 * 后续证据，缺数据目录就无法判断是不是打开了另一份库（这次现场故障恰好就是这一类）。
 */
export function describeStartupFailure(failure: StartupFailure, paths: StartupPaths): string {
  const label = STAGE_LABEL[failure.stage] || failure.stage;
  return [
    `失败阶段：${label}（${failure.stage}）`,
    '',
    `错误原文：${failure.message}`,
    '',
    `数据目录：${paths.userDataDir}`,
    `数据库：${paths.dbPath}`,
    `日志文件：${paths.logFile}`,
    '',
    '请把上面的日志文件发给实施人员。日志目录名随产品版本变化（老版本为英文包名），'
      + '以本框显示的路径为准，不要按产品名自行拼路径。',
    '',
    '现场自助判据：带 --user-data-dir=<另一个空目录> 启动一次。能起来说明问题出在原数据目录'
      + '（原目录一字不动，数据仍在）；仍失败则与数据目录无关，请按上面的错误原文排查。',
  ].join('\n');
}

/**
 * 弹出失败详情。ready 之前退化为 `showErrorBox`（那时没有带按钮的对话框），
 * ready 之后给「打开日志所在目录 / 复制详情 / 退出」三个按钮——现场机上没有开发
 * 环境，能点开目录比让人手打路径可靠得多。任何一步失败都不能再抛，否则用户连
 * 这句话都看不到。
 */
export function reportStartupFailure(title: string, failure: StartupFailure, paths: StartupPaths): void {
  const detail = describeStartupFailure(failure, paths);
  try {
    if (!app.isReady()) {
      dialog.showErrorBox(title, detail);
      return;
    }
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title,
      message: title,
      detail,
      buttons: ['打开日志所在目录', '复制详情', '退出'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 0) {
      // 目录可能因为这次失败根本没建出来，openPath 失败就退回打开 userData。
      void shell.openPath(path.dirname(paths.logFile)).then((err) => {
        if (err) void shell.openPath(paths.userDataDir);
      });
    } else if (choice === 1) {
      clipboard.writeText(detail);
    }
  } catch {
    // 无 GUI（冒烟 / CI）时退化为控制台，仍要把四项信息留下。
    console.error(`${title}\n${detail}`);
  }
}
