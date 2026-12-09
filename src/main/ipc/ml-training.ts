/**
 * G3：ML 训练域 IPC。
 *
 * 训练数据导入、schema、版本和训练池管理与预测/推演 IPC 分离；调用方仍通过原有
 * `registerMlHandlers(ctx)` 注册，且所有 `ml:*` 通道名完全不变。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron';
import type { IpcContext } from '../ipc-context';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { getDatabase } from '../database';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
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

export function registerMlTrainingHandlers(ctx: IpcContext): void {
  ipcMain.handle('ml:trainFromExcel', async (_event, filePath: string) => {
    ctx.assertSafeFilePath(filePath);
    // V6.1 M6：外部 Excel 数据集没有经过 H1 质量评估（等级恒为"未评估"），按准入规则
    // 不得用于正式训练。这里**明确按研发/实验训练开跑并如实告知**——而不是伪装成正式
    // 训练，也不是直接拒绝把功能砍掉。研发收据永远停在 candidate 状态，
    // model-registry-service 的 `status='validated'` 前置因此不成立，产不出可晋级模型。
    const db = getDatabase();
    const actor = ctx.actor();
    const fileSha = (() => {
      try { return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'); }
      catch { return `unreadable:${path.basename(filePath)}`; }
    })();
    let gate;
    try {
      gate = openGatedTrainingRun(db, {
        processCode: 'needle_coke',
        sourceKind: 'excel_dataset',
        sourceReference: `excel:${fileSha}`,
        // Excel 列在 TS 侧不可知（解析在 Python），实体清单如实为空 → 等级"未评估"。
        entities: [],
        facts: { file_sha256: fileSha, file_name: path.basename(filePath) },
        createdBy: actor.name,
        // Excel 是明确的外部导入来源；质量等级仍由空实体清单判为未评估，
        // 这里仅修正来源血缘，不把它冒充成可晋级的真实生产证据。
        dataOrigin: 'IMPORTED',
        actorUserId: actor.userId ?? null,
        purpose: 'RESEARCH',
        trainingConfig: { entry: 'ml:trainFromExcel' },
      });
    } catch (error) {
      const message = isTrainingAdmissionBlocked(error)
        ? `训练准入未通过：${(error as Error).message}`
        : `训练准入检查失败：${error instanceof Error ? error.message : String(error)}`;
      return { ok: false, error: message };
    }
    const result = await mlBridgeService.trainFromExcel(filePath);
    const ok = !!(result && result.ok !== false);
    try {
      finishTrainingRun(db, {
        runId: gate.run.runId, ok, actorName: actor.name,
        failureReason: ok ? null : (result?.error || 'Excel 训练失败'),
      });
    } catch { /* 收据写回失败不改变训练结果 */ }
    return {
      ...result,
      training_run_id: gate.run.trainingRunId,
      purpose: 'RESEARCH',
      admission_note: 'Excel 外部数据集未经数据质量评估，本次为研发训练，不产出可晋级模型',
    };
  });

  ipcMain.handle('ml:validateExcel', async (_event, filePath: string) => {
    ctx.assertSafeFilePath(filePath);
    return mlBridgeService.validateExcel(filePath);
  });

  ipcMain.handle('ml:pickExcelFile', async () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return { ok: false, error: '无法获取活动窗口' };
    const result = await dialog.showOpenDialog(win, {
      title: '选择训练数据 Excel 文件',
      filters: [{ name: 'Excel 文件', extensions: ['xlsx'] }],
      properties: ['openFile'],
    });
    return result.canceled || result.filePaths.length === 0
      ? { ok: false, error: '用户取消选择' }
      : { ok: true, file_path: result.filePaths[0] };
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
