import fs from 'fs';
import { app, dialog } from 'electron';
import { getDatabasePath } from './database';
import {
  RUNTIME_MODE_ENV_KEY,
  getFirstRunModeSelection,
  setFirstRunModeSelection,
  type RuntimeMode,
} from '../services/runtime-mode-service';
import { isCleanCustomerPackage } from './seed-db-residue';
import { isSandboxActive } from './sandbox-mode';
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

/** 首启运行模式的决定：不管（skip）/ 问（prompt）/ 不问直接定（auto）。 */
export type FirstRunModeDecision =
  | { action: 'skip'; reason: string }
  | { action: 'prompt'; reason: string }
  | { action: 'auto'; mode: RuntimeMode; reason: string };

/**
 * V6.8 S2-4（R19）：**客户只有正式模式**——判据全是纯输入，便于逐分支逼出来。
 *
 * 次序即优先级，前面命中就不再往下：
 *   ① 冒烟 / 测试实例（GZT_SMOKE…）→ skip：跑的是隔离 userData，没有人坐在屏幕前回答；
 *   ② 显式给了 `COGNIG_RUNTIME_MODE` → skip：显式给了就不该再问（无人值守安装 / 取证夹具 / TC-RUNTIME-001）；
 *   ③ 主库已存在 → skip：运行模式已经是库里的事实，不是启动时再定一遍的事；
 *   ④ 沙盘里的**新库** → auto DEMO：售前 / 培训在沙盘里装演示数据，生产库永远拿不到（A-01 ① 不变）；
 *      沙盘复制了生产库的（③ 已 skip），沿用库里已有的模式；
 *   ⑤ **干净客户包**（已打包且包内无随包语料）→ auto PRODUCTION：客户不该被问「这台机器怎么用」，
 *      更不该有机会选到开发模式后被植入演示数据；
 *   ⑥ 其余（未打包的开发 / 测试，带语料的内部功能测试包）→ prompt：保持原来的首启选择，
 *      否则研发 / 正式二元对照测试无法进行。
 */
export function decideFirstRunMode(input: {
  smoke: boolean;
  envMode: string;
  dbExists: boolean;
  sandboxActive: boolean;
  cleanCustomerPackage: boolean;
}): FirstRunModeDecision {
  if (input.smoke) return { action: 'skip', reason: '冒烟 / 测试实例，隔离 userData，无人应答' };
  if ((input.envMode || '').trim()) return { action: 'skip', reason: '已显式给出 COGNIG_RUNTIME_MODE' };
  if (input.dbExists) return { action: 'skip', reason: '主库已存在，运行模式以库内档案为准' };
  if (input.sandboxActive) return { action: 'auto', mode: 'DEMO', reason: '沙盘新库固定 DEMO（售前 / 培训用，生产库不受影响）' };
  if (input.cleanCustomerPackage) return { action: 'auto', mode: 'PRODUCTION', reason: '干净客户包首启固定 PRODUCTION，不询问' };
  return { action: 'prompt', reason: '未打包 / 内部功能测试包：保持首启选择' };
}

/** 读取当前进程的实际输入，交给 `decideFirstRunMode`。 */
export function currentFirstRunModeDecision(): FirstRunModeDecision {
  const smoke = process.env.GZT_SMOKE === '1' || !!process.env.GZT_SMOKE_USERDATA;
  const envMode = process.env[RUNTIME_MODE_ENV_KEY] || '';
  let dbExists = false;
  try {
    dbExists = fs.existsSync(getDatabasePath());
  } catch (e) {
    // 连路径都取不到时不拦启动：后续 initDatabase 会给出可诊断的失败。
    log.warn(`[FirstRunMode] 主库路径探测失败，跳过首启询问：${(e as Error).message}`);
    return { action: 'skip', reason: '主库路径探测失败' };
  }
  return decideFirstRunMode({
    smoke, envMode, dbExists,
    sandboxActive: isSandboxActive(),
    cleanCustomerPackage: isCleanCustomerPackage({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath }),
  });
}

/**
 * 这次启动是否该问"这台机器怎么用"——只在 `decideFirstRunMode` 判为 prompt 时问。
 * ⚠ 判据全部取**正向证据**：不用"表数为 0"之类的间接信号反推库的身份（首启被打断留下的半成品库会被误判）；
 *   文件不在就是不在，没有中间态。
 */
export function shouldPromptFirstRunMode(): boolean {
  if (getFirstRunModeSelection()) return false; // 已经由自动决定定下来了
  return currentFirstRunModeDecision().action === 'prompt';
}

/**
 * 不问直接定：干净客户包 → PRODUCTION，沙盘新库 → DEMO。写进一次性槽位，由 `ensureRuntimeProfile` 在建库时落库。
 * 返回定下的模式；没有自动决定时返回 null（调用方再看要不要问）。必须早于建库、早于随包语料植入。
 */
export function applyAutomaticFirstRunMode(): RuntimeMode | null {
  const decision = currentFirstRunModeDecision();
  if (decision.action !== 'auto') return null;
  setFirstRunModeSelection(decision.mode);
  log.info(`[FirstRunMode] ${decision.reason}：${decision.mode}（应用版本 ${app.getVersion()}）`);
  return decision.mode;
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
