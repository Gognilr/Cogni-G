import fs from 'fs';
import { app, dialog } from 'electron';
import { getDatabasePath } from './database';
import {
  RUNTIME_MODE_ENV_KEY,
  setFirstRunModeSelection,
  type RuntimeMode,
} from '../services/runtime-mode-service';
import { makeLogger } from './logger';

const log = makeLogger('FirstRunMode');

/**
 * V6.7 J3：**首启第一屏——这台机器怎么用**。
 *
 * 缺陷本体：新库的运行模式此前只能由 `COGNIG_RUNTIME_MODE` 环境变量决定，
 * 而**桌面快捷方式不带环境变量** ⇒ 客户双击启动必然落 `DEVELOPMENT`，
 * 随后被植入演示数据（J2）。机制本身是好的，缺的只是一条用户能走的路。
 *
 * 为什么落在这里而不是安装器、也不是首启向导：
 *   · 安装器：静默安装 `/S` 根本没有交互页，无人值守场景直接失效（可作补充，不能是唯一路径）；
 *   · 首启向导 / 设置页：演示种子在 `initDatabase()` 内植入，**早于任何界面出现**，来不及。
 * 所以它必须早于建库，且必须早于随包演示语料的植入。
 *
 * 为什么是原生对话框而不是一个渲染窗口：这一屏出现时数据库还不存在，
 * 主题、语言、登录态、IPC 通道一概没有——一个依赖渲染层的第一屏，
 * 恰恰在最不该失败的时刻有最多的失败方式。原生对话框与既有启动失败弹窗
 * （`reportStartupFailure`）同一形态，不可能渲染不出来。
 *
 * ⚠ 关掉对话框**不给默认值**。"用户没回答就当他选了开发模式"正是本缺陷的形态，
 *   换个地方重犯一遍没有意义；关掉 = 不建库、不植入、退出应用，下次启动照样问。
 */

/** 首启第一屏给出的三个选项——顺序即按钮顺序。 */
const MODE_CHOICES: Array<{ mode: RuntimeMode; label: string; detail: string }> = [
  {
    mode: 'PRODUCTION',
    label: '正式生产使用',
    detail: '装在真实产线上，用自己的数据。不会写入任何演示数据；分析结论按正式证据门校验。',
  },
  {
    mode: 'DEMO',
    label: '演示 / 售前',
    detail: '用随软件出厂的虚构演示数据走通流程。所有演示数据都带「演示数据」角标，结论只作展示。',
  },
  {
    mode: 'DEVELOPMENT',
    label: '开发调试',
    detail: '允许演示与合成数据并存，用于验证软件本身；结论不作生产证据。',
  },
];

/** 用户关闭对话框 / 选「先退出」时的返回值。 */
export const FIRST_RUN_MODE_DECLINED = null;

/**
 * 这次启动是否该问"这台机器怎么用"。
 *
 * 三个条件同时成立才问，判据全部取**正向证据**：
 *   ① 主库文件不存在 —— 全新安装。⚠ 不用"表数为 0"之类的间接信号反推库的身份：
 *      首启被打断留下的半成品库会被那种判据误判（历史教训：库身份二分判据漏中断态）。
 *      文件不在就是不在，没有中间态。
 *   ② 没有显式给 `COGNIG_RUNTIME_MODE` —— 显式给了就不该再问
 *      （无人值守安装、取证夹具、TC-RUNTIME-001 都靠它）。
 *   ③ 不是冒烟 / 沙箱实例 —— 它们跑的是隔离 userData，没有人坐在屏幕前回答。
 */
export function shouldPromptFirstRunMode(): boolean {
  if (process.env.GZT_SMOKE === '1' || process.env.GZT_SMOKE_USERDATA) return false;
  if ((process.env[RUNTIME_MODE_ENV_KEY] || '').trim()) return false;
  try {
    return !fs.existsSync(getDatabasePath());
  } catch (e) {
    // 连路径都取不到时不拦启动：后续 initDatabase 会给出可诊断的失败。
    log.warn(`[FirstRunMode] 主库路径探测失败，跳过首启询问：${(e as Error).message}`);
    return false;
  }
}

/**
 * 弹出第一屏并记下选择。返回选中的模式；用户选择退出时返回 `null`（调用方应结束启动）。
 * 选择会写进 `runtime-mode-service` 的一次性槽位，由 `ensureRuntimeProfile` 在建库时落库。
 */
export function promptFirstRunMode(): RuntimeMode | null {
  const buttons = [...MODE_CHOICES.map(c => c.label), '先退出，我再想想'];
  const cancelId = buttons.length - 1;
  const detail = MODE_CHOICES.map(c => `${c.label}：${c.detail}`).join('\n\n')
    + '\n\n选定后由管理员在「系统设置」里仍可切换，但**已经写进库里的数据不会自动清除**，'
    + '所以第一次就按这台机器的真实用途选。';

  const picked = dialog.showMessageBoxSync({
    type: 'question',
    title: '工智策 · 首次启动',
    message: '这台机器怎么用？',
    detail,
    buttons,
    defaultId: 0,
    cancelId,
    noLink: true,
  });

  if (picked === cancelId || picked < 0 || picked >= MODE_CHOICES.length) {
    log.warn('[FirstRunMode] 用户未选择运行模式，已放弃本次启动（不建库、不植入演示数据）');
    return FIRST_RUN_MODE_DECLINED;
  }
  const mode = MODE_CHOICES[picked].mode;
  setFirstRunModeSelection(mode);
  log.info(`[FirstRunMode] 首启运行模式由用户选定：${mode}（应用版本 ${app.getVersion()}）`);
  return mode;
}
