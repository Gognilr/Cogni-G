/**
 * G3：ML 训练域 IPC。
 *
 * 训练数据导入、schema、版本和训练池管理与预测/推演 IPC 分离；调用方仍通过原有
 * `registerMlHandlers(ctx)` 注册，且所有 `ml:*` 通道名完全不变。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron';
import type { IpcContext } from '../ipc-context';
import { mlBridgeService, type ExcelTrainingConfig } from '../../services/ml-bridge-service';
import { getDatabase } from '../database';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import path from 'path';
import { randomUUID } from 'crypto';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { licenseService } from '../../services/license-service';
import { safeXlsxIngestionService } from '../../services/safe-xlsx-ingestion-service';
import { makeLogger } from '../logger';
import { openGatedTrainingRun, finishTrainingRun, isTrainingAdmissionBlocked } from '../../services/formal-training-run-service';
import { assessFactoryModel, applyFactoryModelDisclosure } from '../../services/bundled-model-provenance';
import { getMlModelsDir } from '../ml-paths';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { DEFAULT_ML_VALIDATION, ML_VALIDATION_MODES, TrainingConfigError, type MlValidationConfig,
  readTrainingConfig, requireMlProcessCode, saveTrainingConfig, scopedTrainingColumns,
} from '../../services/ml-training-config';
export { DEFAULT_ML_VALIDATION, type MlValidationConfig } from '../../services/ml-training-config';

export function getConfiguredMlValidation(processCode?: string): MlValidationConfig {
  return processCode
    ? readTrainingConfig(getDatabase(), processCode)?.validation ?? { ...DEFAULT_ML_VALIDATION }
    : { ...DEFAULT_ML_VALIDATION };
}

const columnCode = z.string().min(1).max(200);
const trainingConfigInput = z.object({
  featureCols: z.array(columnCode).min(1).max(1000),
  labelCols: z.array(columnCode).min(1).max(1000),
  modelType: z.string().max(32).optional(),
  baselines: z.record(columnCode, z.object({ type: z.literal('linear'), features: z.array(columnCode).min(1).max(1000) }).strict()).optional(),
  chainedTargets: z.boolean().optional(),
  validation: z.object({
    mode: z.enum(ML_VALIDATION_MODES).optional(),
    groupField: z.string().max(200).optional(),
    timeField: z.string().max(200).optional(),
    folds: z.number().int().min(2).max(10).optional(),
  }).strict().optional(),
}).strict();

/** 将字段后缀映射为真实来源/变换，供 schema 变更写入 feature_lineage。 */
export function classifyFeatureLineage(code: string): { transformation: string; source_table: string } {
  if (code.endsWith('__rate')) return { transformation: 'derivative_rate', source_table: 'task_process_metric_values' };
  if (code.endsWith('__accel')) return { transformation: 'derivative_accel', source_table: 'task_process_metric_values' };
  if (code.endsWith('__dev')) return { transformation: 'setpoint_deviation', source_table: 'task_process_metric_values' };
  if (code.endsWith('__std')) return { transformation: 'steady_std', source_table: 'historian_field_readings' };
  if (code.endsWith('__cyc_max') || code.endsWith('__cyc_min') || code.endsWith('__cyc_mean')
      || code.endsWith('__cyc_rise_rate') || code.endsWith('__cyc_integral')) {
    return { transformation: 'cycle_trajectory', source_table: 'cycle_features' };
  }
  if (code === 'cycle_phase_hours' || code === 'run_length_days') return { transformation: 'cycle_phase', source_table: 'operation_cycles' };
  if (code === 'dq_flag_count') return { transformation: 'data_quality', source_table: 'task_data_quality_flags' };
  return { transformation: 'raw', source_table: 'schema_feature' };
}

/** 从字段字典装配本次 schema 可用的单调约束。供 archive 训练和手动 schema 共用。 */
export function buildMonotonicMap(featureCols: string[], labelCols: string[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  try {
    const db = getDatabase();
    const labelSet = new Set(labelCols);
    const stmt = db.prepare('SELECT monotonic_json FROM field_dictionary WHERE field_code = ?');
    for (const fc of featureCols) {
      const row = stmt.get(fc) as { monotonic_json: string | null } | undefined;
      if (!row?.monotonic_json) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(row.monotonic_json); } catch { continue; }
      if (!parsed || typeof parsed !== 'object') continue;
      const dirs: Record<string, number> = {};
      for (const [target, rawDir] of Object.entries(parsed as Record<string, unknown>)) {
        if (!labelSet.has(target)) continue;
        const direction = Number(rawDir);
        if (direction === 1 || direction === -1) dirs[target] = direction;
      }
      if (Object.keys(dirs).length > 0) out[fc] = dirs;
    }
  } catch { /* 字典读取失败退化为无约束，不阻断训练。 */ }
  return out;
}

const log = makeLogger('IPC/ML-Training');
const EXCEL_PREFLIGHT_TTL = 10 * 60_000;
function trainingTemplateColumns(db: ReturnType<typeof getDatabase>, processCode: string) {
  const rows = db.prepare(
    'SELECT field_code, field_name, unit FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) ORDER BY field_code'
  ).all(processCode) as Array<{ field_code: string; field_name: string | null; unit: string | null }>;
  const saved = readTrainingConfig(db, processCode);
  return { rows, saved, ...(saved ?? scopedTrainingColumns(db, processCode, rows.map(row => row.field_code))) };
}

function excelTrainingConfig(db: ReturnType<typeof getDatabase>, processCode: string): ExcelTrainingConfig {
  const { featureCols, labelCols, saved } = trainingTemplateColumns(db, processCode);
  if (!featureCols.length || !labelCols.length) {
    throw new TrainingConfigError('EXCEL_TRAINING_COLUMNS_MISSING', '当前工艺缺少输入特征或产品目标，请先配置工艺字段。');
  }
  // 研发工作簿不具备可信采样时间或生产批次；不继承正式验证方式、不保存/覆盖正式配置。
  return { feature_cols: featureCols, label_cols: labelCols, config_revision: saved?.revision ?? 0,
    model_type: saved?.modelType ?? 'xgboost' };
}

function excelError(error: unknown) {
  return {
    ok: false as const,
    code: error instanceof TrainingConfigError ? error.code : 'EXCEL_TRAINING_ERROR',
    error: error instanceof Error ? error.message : String(error),
  };
}

// A worker can outlive the selected database or another terminal write. Never close a
// different row merely because a local integer ID was reused.
function finishExcelOnce(db: ReturnType<typeof getDatabase>, runId: number, trainingRunId: string,
  processCode: string, actorName: string, metrics?: Record<string, unknown>) {
  if (getDatabase() !== db) throw new Error('研发训练收据所属库已变更。');
  db.transaction(() => {
    const row = db.prepare(
      "SELECT training_config_json FROM model_training_runs WHERE id=? AND training_run_id=? " +
      "AND process_code=? AND finished_at IS NULL AND status='candidate'"
    ).get(runId, trainingRunId, processCode) as { training_config_json: string } | undefined;
    const config = row && JSON.parse(row.training_config_json);
    if (config?.purpose !== 'RESEARCH' || config.entry !== 'ml:trainFromExcel') {
      throw new Error('研发训练收据不匹配或已结束。');
    }
    finishTrainingRun(db, { runId, actorName, ok: !!metrics, metrics,
      failureReason: metrics ? null : '本次 Excel 研发训练失败' });
  }).immediate();
}

async function settleExcelTraining(db: ReturnType<typeof getDatabase>, runId: number, trainingRunId: string, processCode: string,
  actorName: string, labels: string[]) {
  try {
    const terminal = await mlBridgeService.awaitExcelTrainingOutcome(processCode, trainingRunId);
    const metrics = terminal.metrics;
    const complete = terminal.status === 'done' && metrics && Object.keys(metrics).length === labels.length &&
      labels.every(label => Object.prototype.hasOwnProperty.call(metrics, label) &&
        metrics[label] && typeof metrics[label] === 'object' && !Array.isArray(metrics[label]) &&
        Object.keys(metrics[label] as object).length > 0);
    if (terminal.process_code !== processCode || terminal.training_run_id !== trainingRunId ||
        (terminal.status !== 'failed' && !complete)) {
      // 失联、错配或缺目标是未知，不能以任意最近一次模型或提交回执写成完成。
      log.warn('Excel 研发训练终态未确认：' + trainingRunId);
      return;
    }
    finishExcelOnce(db, runId, trainingRunId, processCode, actorName, complete ? metrics : undefined);
  } catch {
    log.warn('Excel 研发训练收据未能收尾：' + trainingRunId);
  }
}

export function registerMlTrainingHandlers(ctx: IpcContext): void {
  type Session = ReturnType<IpcContext['currentUser']>;
  type Selected = { session: Session; path: string; process: string; sender: number; expires: number };
  type Checked = Selected & { token: string; digest: string; checkedPath: string; config: ExcelTrainingConfig };
  let selected: Selected | undefined;
  let checked: Checked | undefined;
  let revision = 0;
  function authorize(sender: number, processCode: string) {
    ctx.requireAuth();
    const user = ctx.currentUser();
    if (ctx.mainWindowId !== sender ||
        !getDatabase().prepare("SELECT 1 FROM users WHERE id=? AND username=? AND role=? AND is_active=1 AND account_kind='human'")
          .get(user.id, user.username, user.role)) throw new Error('操作员或窗口已失效。');
    licenseService.requireFeature('ml.train');
    productionBatchAccessService.assertProcessScope(user, processCode);
    return user;
  }
  function matches(record: Selected | undefined, user: Session, sender: number, process: string, path: string): record is Selected {
    return !!record && record.session === user && record.sender === sender && record.process === process &&
      record.path === path && record.expires > Date.now();
  }
  const retry = () => ipcErr('EXCEL_PREFLIGHT_REQUIRED', '文件、工艺或配置已变化，请重新选择并预检后再训练。');

  ipcMain.handle('ml:pickExcelFile', async (event, rawCode: unknown) => {
    try {
      const sender = event.sender.id;
      const process = requireMlProcessCode(rawCode);
      const session = authorize(sender, process);
      const ticket = ++revision;
      selected = checked = undefined;
      const win = ctx.getMainWindow();
      if (!win || win.webContents.id !== sender) return retry();
      const result = await dialog.showOpenDialog(win, {
        title: '选择研发训练数据 Excel 文件', filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
        properties: ['openFile'],
      });
      if (result.canceled) return { ok: false, error: '用户取消选择' };
      if (ticket !== revision || session !== authorize(sender, process) || result.filePaths.length !== 1) return retry();
      const filePath = result.filePaths[0];
      ctx.assertSafeFilePath(filePath);
      if (path.extname(filePath).toLowerCase() !== '.xlsx') return retry();
      selected = { session, process, sender, path: filePath, expires: Date.now() + EXCEL_PREFLIGHT_TTL };
      const expires = selected.expires;
      setTimeout(() => {
        if (selected?.expires === expires) selected = undefined;
        if (checked?.expires === expires) checked = undefined;
      }, EXCEL_PREFLIGHT_TTL).unref();
      return { ok: true, file_path: filePath };
    } catch (e) { return excelError(e); }
  });

  ipcMain.handle('ml:validateExcel', async (event, filePath: unknown, rawCode: unknown) => {
    try {
      const process = requireMlProcessCode(rawCode);
      const sender = event.sender.id;
      const session = authorize(sender, process);
      ctx.assertSafeFilePath(filePath);
      const ticket = ++revision;
      const selection = selected;
      selected = checked = undefined;
      if (!matches(selection, session, sender, process, filePath)) return retry();
      const config = excelTrainingConfig(getDatabase(), process);
      const current = () => ticket === revision && matches(selection, authorize(sender, process), sender, process, filePath) &&
        JSON.stringify(config) === JSON.stringify(excelTrainingConfig(getDatabase(), process));
      const safe = await safeXlsxIngestionService.parseFile(filePath);
      if (!current() || !/^[a-f0-9]{64}$/.test(safe.sha256) || !safe.sheets.length || safe.sheets.some(sheet => sheet.truncated)) return retry();
      const result = await mlBridgeService.validateExcel(safe.filePath, process, safe.sha256, config);
      if (!current() || result.ok !== true || result.process_code !== process || result.file_sha256 !== safe.sha256) return retry();
      if (result.enough !== true || !Number.isSafeInteger(result.trainable) || (result.trainable ?? 0) < 5 ||
          JSON.stringify(result.feat_cols) !== JSON.stringify(config.feature_cols) ||
          JSON.stringify(result.label_cols) !== JSON.stringify(config.label_cols) ||
          result.missing_features?.length || result.missing_labels?.length) {
        return { ...result, enough: false, preflight_token: undefined };
      }
      checked = { ...selection, token: randomUUID(), digest: safe.sha256, checkedPath: safe.filePath, config };
      return { ...result, preflight_token: checked.token };
    } catch (e) { return excelError(e); }
  });

  ipcMain.handle('ml:trainFromExcel', async (event, filePath: unknown, rawCode: unknown,
    preflightToken?: string, capabilityToken?: string) => {
    const preflight = checked;
    checked = undefined;
    try {
      const processCode = requireMlProcessCode(rawCode);
      const actor = authorize(event.sender.id, processCode);
      ctx.assertSafeFilePath(filePath);
      if (!preflight || !matches(preflight, actor, event.sender.id, processCode, filePath) || preflight.token !== preflightToken ||
          JSON.stringify(preflight.config) !== JSON.stringify(excelTrainingConfig(getDatabase(), processCode))) return retry();
      const actorInfo = ctx.actor();
      const capErr = consumeCapabilityOrErr(capabilityToken, 'ml:trainFromExcel',
        { targetType: 'system', operatorName: actorInfo.name });
      if (capErr) return capErr;
      const db = getDatabase();
      // Excel 不可作为生产质量证据；收尾后仍为 RESEARCH candidate，不会成为 validated。
      const gate = openGatedTrainingRun(db, {
        processCode, sourceKind: 'excel_dataset', sourceReference: `excel:${preflight.digest}`, entities: [],
        facts: { file_sha256: preflight.digest,
          config_revision: preflight.config.config_revision, feature_field_codes: preflight.config.feature_cols,
          target_field_codes: preflight.config.label_cols },
        createdBy: actorInfo.name, dataOrigin: 'IMPORTED', actorUserId: actor.id, purpose: 'RESEARCH',
        trainingConfig: { entry: 'ml:trainFromExcel', config_revision: preflight.config.config_revision },
      });
      const { runId, trainingRunId } = gate.run;
      let result;
      try {
        result = await mlBridgeService.trainFromExcel(preflight.checkedPath, processCode, preflight.digest,
          preflight.config, trainingRunId);
      } catch (error) {
        // 请求丢应答不等于未开跑：继续查此 ID，避免把真实训练或旧模型猜成结论。
        void settleExcelTraining(db, runId, trainingRunId, processCode, actorInfo.name, preflight.config.label_cols);
        return { ...excelError(error), training_run_id: trainingRunId };
      }
      if (result?.ok !== true || result.training_run_id !== trainingRunId || result.process_code !== processCode) {
        if (result?.ok !== false) void settleExcelTraining(db, runId, trainingRunId, processCode, actorInfo.name, preflight.config.label_cols);
        else finishExcelOnce(db, runId, trainingRunId, processCode, actorInfo.name);
        return { ok: false, error: result?.error || '侧车未确认本次 Excel 训练。', training_run_id: trainingRunId };
      }
      void settleExcelTraining(db, runId, trainingRunId, processCode, actorInfo.name, preflight.config.label_cols);
      return { ...result, purpose: 'RESEARCH', admission_note: 'Excel 外部数据集未经过生产数据质量评估，不产出可晋级模型。' };
    } catch (error) {
      if (isTrainingAdmissionBlocked(error)) return { ...excelError(error), code: 'TRAINING_ADMISSION_BLOCKED' };
      return excelError(error);
    }
  });

  ipcMain.handle('ml:exportTemplate', async (_event, rawProcessCode?: unknown) => {
    try {
      const processCode = requireMlProcessCode(rawProcessCode);
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), processCode);
      const win = BrowserWindow.getFocusedWindow();
      if (!win) return { ok: false, error: '无法获取活动窗口' };
      const db = getDatabase();
      const rows = db.prepare(
        'SELECT field_code, field_name, unit FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) ORDER BY field_code'
      ).all(processCode) as Array<{ field_code: string; field_name: string | null; unit: string | null }>;
      const { featureCols, labelCols } = readTrainingConfig(db, processCode)
        ?? scopedTrainingColumns(db, processCode, rows.map(row => row.field_code));
      if (featureCols.length === 0 || labelCols.length === 0) {
        return { ok: false, error: '当前工艺缺少输入特征或产品目标，请先完成工艺字段配置。' };
      }
      const colMeta = Object.fromEntries(rows.map(row => [row.field_code, {
        cn: row.field_name || row.field_code, unit: row.unit || '',
      }]));
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const result = await dialog.showSaveDialog(win, {
        title: '保存训练样本模板', defaultPath: `gongzhice-training-template-${timestamp}.xlsx`,
        filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }, { name: '所有文件', extensions: ['*'] }],
      });
      return result.canceled || !result.filePath ? { ok: false, error: '用户取消保存' }
        : mlBridgeService.exportTemplate(result.filePath, { processCode, featureCols, labelCols, colMeta });
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });

  ipcMain.handle('ml:clearData', async (_event, rawProcessCode?: unknown) => {
    ctx.requireAdmin();
    const processCode = requireMlProcessCode(rawProcessCode);
    productionBatchAccessService.assertProcessScope(ctx.currentUser(), processCode);
    const db = getDatabase();
    if (!db.prepare('SELECT 1 FROM field_dictionary WHERE process_code=? LIMIT 1').get(processCode)
      && !readTrainingConfig(db, processCode)) {
      return { ok: false, code: 'ML_PROCESS_UNKNOWN', error: '当前工艺未登记，未清空任何数据。' };
    }
    return mlBridgeService.clearMLData(processCode);
  });
  // V6.7 J81：**对外声明可用性之前，先问血缘**。
  // 侧车只知道"目录里有没有模型文件"，随包出厂模型一样会被它加载并报成 `ML_READY`；
  // 在一台客户从没训练过、工艺还没装的正式机上，界面据此显示"已训练好的模型 + 9523 条样本 + R² 优秀"。
  // 裁定按②「不算可用」：无本机训练记录、也没走完注册链的出厂模型，一律按"尚未训练"呈现。
  // ⚠ 叠加只在这条 IPC 边界做——`awaitTrainingOutcome` 等内部链路直接调服务层，
  //   要的是侧车原始事实；在服务层压制会让刚训练完还没写库的模型被自己判成出厂模型。
  ipcMain.handle('ml:trainStatus', async (_event, processCode?: string) => {
    const status = await mlBridgeService.getTrainStatus(processCode);
    const verdict = assessFactoryModel(processCode, getDatabase(), getMlModelsDir());
    return applyFactoryModelDisclosure(status, verdict);
  });
  ipcMain.handle('ml:modelCardEvidence', async (_event, processCode?: unknown) => {
    const parsed = parseIpcInput(z.string().trim().min(1).max(64).optional(), processCode); if (!parsed.ok) return parsed.result;
    try { return ipcOk(await mlBridgeService.getModelCardEvidence(parsed.data)); }
    catch (error) { return ipcErr('ML_MODEL_CARD_EVIDENCE_FAILED', (error as Error).message); }
  });

  ipcMain.handle('ml:setSchema', async (_event, featureCols: unknown, labelCols: unknown, modelType?: unknown,
    baselines?: unknown, chainedTargets?: unknown, rawProcessCode?: unknown, validation?: unknown) => {
    ctx.requireAdmin();
    const processCode = requireMlProcessCode(rawProcessCode);
    productionBatchAccessService.assertProcessScope(ctx.currentUser(), processCode);
    const parsed = trainingConfigInput.safeParse({ featureCols, labelCols, modelType, baselines, chainedTargets, validation });
    if (!parsed.success) return { ok: false, code: 'TRAINING_CONFIG_INVALID', error: '特征、目标或验证参数不合法。' };
    const db = getDatabase();
    const previous = readTrainingConfig(db, processCode);
    let config;
    try {
      config = saveTrainingConfig(db, processCode, parsed.data, ctx.actor());
    } catch (error) {
      return { ok: false, code: error instanceof TrainingConfigError ? error.code : 'TRAINING_CONFIG_SAVE_FAILED', error: (error as Error).message };
    }
    // 先提交主库，侧车只是缓存。失败明示 pending，不回滚已经持久化的配置。
    let sidecarSynced = true;
    let syncError: string | undefined;
    try { await mlBridgeService.publishTrainingConfig(config); }
    catch (error) { sidecarSynced = false; syncError = (error as Error).message; }

    try {
      const now = new Date().toISOString();
      const upsert = db.prepare(`INSERT INTO feature_lineage (feature_code, feature_name, source_table, transformation, added_at, model_version_range)
        VALUES (?, ?, ?, ?, ?, '{"from":"current","to":null}')
        ON CONFLICT(feature_code) DO UPDATE SET deprecated_at=NULL, source_table=excluded.source_table,
          transformation=excluded.transformation, model_version_range='{"from":"current","to":null}', added_at=excluded.added_at`);
      const active = new Set([...config.featureCols, ...config.labelCols]);
      // 谱系表按字段键全局共用；这里只更新活动列，不用某工艺的删列覆盖其他工艺。
      db.transaction(() => {
        const deprecateOwned = db.prepare('UPDATE feature_lineage SET deprecated_at=? WHERE feature_code=? AND EXISTS '
          + '(SELECT 1 FROM field_dictionary d WHERE d.field_code=feature_lineage.feature_code AND d.process_code=?)');
        for (const col of [...(previous?.featureCols ?? []), ...(previous?.labelCols ?? [])]) {
          if (!active.has(col)) deprecateOwned.run(now, col, processCode);
        }
        for (const col of config.featureCols) { const cls = classifyFeatureLineage(col); upsert.run(col, col, cls.source_table, cls.transformation, now); }
        for (const col of config.labelCols) upsert.run(col, col, 'schema_label', 'raw', now);
      })();
    } catch { /* 配置是事实源，辅助索引失败不回滚。 */ }
    return { ok: true, saved: true, sidecar_synced: sidecarSynced, error: syncError,
      process_code: processCode, config_revision: config.revision,
      feature_count: config.featureCols.length, label_count: config.labelCols.length };
  });

  ipcMain.handle('ml:trainingVersions', async (_event, processCode?: string) => mlBridgeService.trainingVersions(processCode));
  ipcMain.handle('ml:getVersionSnapshot', async (_event, versionId: number, processCode?: string) => mlBridgeService.getVersionSnapshot(versionId, processCode));
}
