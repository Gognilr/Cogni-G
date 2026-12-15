/**
 * 大模型后台任务队列管理器
 * 独立模块，避免被 Trae IDE 编译时覆盖 index.ts 时丢失。
 * index.ts 只需：import + mqInit(mainWindow) + 两个 IPC handler。
 */
import { BrowserWindow } from 'electron';
import { captureTaskReferenceOrigin, type TaskReferenceOrigin } from '../services/outbound/task-local-reference';
import { externalModelCallService } from '../services/external-model-call-service';
import { modelConfigService } from '../services/model-config-service';
import { analysisEnrichmentService } from '../services/analysis-enrichment-service';
import { taskRepository } from '../repositories/task-repository';
import { TaskStatus } from '../shared/enums/task';
import { taskStateMachine } from '../services/task-state-machine';

/**
 * 安全网：主进程在开始处理前把入队任务推进到 calling_model。若本次调用
 * 未成功（金丝雀阻断/DP 预算/外发未确认/端点缺失等早退，或服务抛异常），而任务仍停在
 * calling_model，则任务会永久卡在「调用中」无法再操作。此处统一兜底回退到可恢复态
 * ANALYSIS_FAILED（与服务内失败兜底同口径）。正常失败路径已在服务内置为 ANALYSIS_FAILED，
 * 届时此处判断 task_status!==calling_model 自然跳过，不重复写。
 */
function _ensureNotStuckCalling(taskId: number | undefined, cancelled = false): void {
  if (taskId == null) return;
  try {
    const t = taskRepository.getTaskById(taskId);
    if (t && t.task_status === TaskStatus.CALLING_MODEL) {
      taskStateMachine.finalizeModelCall(taskId, cancelled ? 'cancelled' : 'failed', _processing?.operatorName || '模型队列');
    }
  } catch { /* 兜底不抛 */ }
}

export interface ModelCallQueueItem {
  taskId: number;
  operatorName: string;
  addedAt: string;
  /** F 多模型：勾选 ≥2 个 provider 时的 id 列表；缺省/单个 → 走现有单发主链路 */
  providerIds?: string[];
  requestOutboundReview?: boolean;
}

export interface ModelQueueStatus {
  processing: ModelCallQueueItem | null;
  waiting: ModelCallQueueItem[];
}

let _win: BrowserWindow | null = null;
let _queue: ModelCallQueueItem[] = [];
let _processing: ModelCallQueueItem | null = null;
let _busy = false;
// 队列状态会推送到页面；登录信号、模型绑定和回调只留在主进程。
const referenceOrigins = new WeakMap<ModelCallQueueItem, TaskReferenceOrigin | null>();

/** 传入 mainWindow 引用，在 createWindow() 之后调用一次 */
export function mqInit(win: BrowserWindow): void {
  _win = win;
}

/** 返回当前队列快照 */
export function mqGetStatus(): ModelQueueStatus {
  return { processing: _processing, waiting: [..._queue] };
}

/**
 * 加入队列，立即返回排队结果。
 * position=0 表示立即开始处理，position>=1 表示在等待队列中的位次。
 */
export function mqEnqueue(
  taskId: number,
  operatorName: string,
  providerIds?: string[],
  requestOutboundReview = false,
): { success: boolean; position?: number; error?: string } {
  if (_processing?.taskId === taskId || _queue.some(q => q.taskId === taskId)) {
    return { success: false, error: '该任务已在队列中，请勿重复提交' };
  }
  // 在任何同步早退或异步调用开始之前，统一由主进程拥有入队状态。
  try {
    const task = taskRepository.getTaskById(taskId);
    if (!task) return { success: false, error: '任务不存在' };
    if (task.task_status !== TaskStatus.CALLING_MODEL) {
      const moved = taskStateMachine.transition(taskId, TaskStatus.CALLING_MODEL, operatorName);
      if (!moved) return { success: false, error: '任务无法开始分析' };
    }
  } catch (error) { return { success: false, error: String(error) }; }
  const item = { taskId, operatorName, addedAt: new Date().toISOString(), providerIds, requestOutboundReview };
  referenceOrigins.set(item, captureTaskReferenceOrigin(taskId, providerIds));
  _queue.push(item);
  const position = _busy ? _queue.length : 0;
  _win?.webContents.send('model:queueUpdate', mqGetStatus());
  void _processNext();
  return { success: true, position };
}

async function _processNext(): Promise<void> {
  if (_busy || _queue.length === 0) return;
  _busy = true;
  _processing = _queue.shift()!;
  _win?.webContents.send('model:queueUpdate', mqGetStatus());

  try {
    const activeConfig = modelConfigService.getActiveProviderConfig();
    if (activeConfig) externalModelCallService.setConfig(activeConfig);

    // V7.0 W3-4 底座：model:enqueue 入口——分发前先把后台增强证据落库（幂等、绝不抛错），
    // 多模型并行分发时各路 callExternalModel 再调 ensure 只命中同一行，不会重复调侧车。
    await analysisEnrichmentService.ensure(_processing.taskId);

    // F 多模型：勾选 ≥2 个 provider → 并行分发编排（各走完整安全链路）；否则现有单发
    const _pids = _processing.providerIds;
    // 原会话失效时不可用出队时的新会话重新取得笔记。
    const referenceOrigin = referenceOrigins.get(_processing) ?? null;
    const result = (_pids && _pids.length >= 2)
      ? await externalModelCallService.callMultiModel(
          _processing.taskId,
          _processing.operatorName,
          _pids,
          _processing.requestOutboundReview,
          referenceOrigin,
        )
      : await externalModelCallService.callExternalModel(
          _processing.taskId,
          _processing.operatorName,
          {
            forceProviderId: _pids && _pids.length === 1 ? _pids[0] : undefined,
            requestOutboundReview: _processing.requestOutboundReview,
          },
          referenceOrigin,
        );

    // #17：非成功结果（含金丝雀 CANCELLED 等早退）若任务仍卡在 calling_model，统一回退
    if (!result.success) _ensureNotStuckCalling(_processing.taskId, result.call_status === 'cancelled');

    _win?.webContents.send('model:callComplete', {
      taskId: _processing.taskId,
      success: result.success,
      call_status: result.call_status,
      error_message: result.error_message || null,
    });
  } catch (err) {
    // #17：服务抛异常时不会有任何状态写回，必须兜底回退，否则永久卡死
    _ensureNotStuckCalling(_processing?.taskId);
    _win?.webContents.send('model:callComplete', {
      taskId: _processing?.taskId,
      success: false,
      call_status: 'failed',
      error_message: String(err),
    });
  } finally {
    _busy = false;
    _processing = null;
    _win?.webContents.send('model:queueUpdate', mqGetStatus());
    void _processNext();
  }
}
