import { taskRepository } from '../repositories/task-repository';
import crypto from 'crypto';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import fs from 'fs';
import path from 'path';

const CDP_MAGIC = Buffer.from('CDP1');
const CDP_VERSION = 1;

export class CdpExportService {
  private buildPayload(taskId: number, task: any, options: { includeMetrics?: boolean; includeStageResults?: boolean; includeProductResults?: boolean; includeStrategyJson?: boolean }): Buffer {
    const payload: Record<string, unknown> = {
      header: {
        magic: 'CDP1',
        version: CDP_VERSION,
        exported_at: new Date().toISOString(),
        exported_by: 'chemical-decision-system',
        // CDP 是带完整性校验的可携文件，不是加密容器；调用方必须如实提示。
        confidentiality: 'integrity_checked_not_encrypted',
      },
      task: {
        task_code: task.task_code,
        task_type: task.task_type,
        process_code: task.process_code,
        target_summary: task.target_summary,
        constraint_summary: task.constraint_summary,
        confidentiality_level: task.confidentiality_level,
      },
    };

    if (options.includeStrategyJson) {
      const { processRepository } = require('../repositories/process-repository');
      const detail = processRepository.getTaskDetail(taskId);
      payload.device_areas = detail.device_areas || [];
      payload.process_stages = detail.process_stages || [];
      payload.process_units = detail.process_units || [];
      // 网关只能使用本任务已登记的字段码生成可回写建议；不发送字段中文名或任何原始值。
      // 这既避免网关猜测字段，也避免为了回写而泄露敏感测量数据。
      const targets = [
        ...(detail.process_metric_values || []),
        ...(detail.raw_material_metrics || []),
        ...(detail.product_result_values || []),
      ] as Array<{ field_code?: string; unit?: string | null }>;
      payload.allowed_action_targets = [...new Map(targets
        .filter(item => typeof item.field_code === 'string' && item.field_code.length > 0)
        .map(item => [item.field_code!, { field_code: item.field_code, unit: item.unit || null }]))
        .values()];
      // process_metric_values / stage_result_values / product_result_values 含未脱敏的真实测量值，
      // 不随 CDP 包导出，防止敏感数据外发。CDP 是最小化外发包而非“完整数据包”。
    }

    // 附加 ML 预测摘要（最新一条，数据已在本机脱敏后生成，可随 CDP 包外发）
    try {
      const { getDatabase } = require('../main/database') as typeof import('../main/database');
      const db = getDatabase();
      const mlRow = db.prepare(`
        SELECT prediction_json, shap_json, anomaly_flags_json, model_version, created_at
        FROM ml_prediction_results
        WHERE task_id = ?
        ORDER BY computed_at DESC
        LIMIT 1
      `).get(taskId) as {
        prediction_json: string;
        shap_json: string | null;
        anomaly_flags_json: string | null;
        model_version: string | null;
        computed_at: string;
      } | undefined;

      if (mlRow) {
        // 只包含摘要性数据，避免 CDP 包过大
        const predObj = mlRow.prediction_json
          ? (JSON.parse(mlRow.prediction_json) as Record<string, unknown>)
          : null;
        const shapObj = mlRow.shap_json
          ? (JSON.parse(mlRow.shap_json) as Record<string, unknown>)
          : null;
        const anomalyArr = mlRow.anomaly_flags_json
          ? (JSON.parse(mlRow.anomaly_flags_json) as unknown[])
          : null;

        payload.ml_prediction_summary = {
          model_version: mlRow.model_version,
          predicted_at: mlRow.computed_at,
          // 完整预测列表（用于网关还原分析）
          predictions: predObj?.predictions ?? null,
          // SHAP Top-10 特征重要性
          top_shap_features: Array.isArray(shapObj?.top_features)
            ? (shapObj.top_features as unknown[]).slice(0, 10)
            : null,
          // 所有异常标记
          anomaly_flags: anomalyArr,
        };
      }
    } catch { /* ML 数据可选，查询失败不影响导出 */ }

    const utf8 = Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
    const checksum = crypto.createHash('sha256').update(utf8).digest();
    return Buffer.concat([CDP_MAGIC, checksum, utf8]);
  }

  /** 导出到指定完整路径（含文件名），供 showSaveDialog 使用 */
  exportTaskToPath(taskId: number, filePath: string, options: { includeMetrics?: boolean; includeStageResults?: boolean; includeProductResults?: boolean; includeStrategyJson?: boolean }): { filePath: string; fileHash: string } {
    if (!filePath || !path.isAbsolute(filePath)) throw new Error('导出路径必须是绝对路径');
    const normalized = path.normalize(filePath);
    if (path.normalize(filePath).split(path.sep).includes('..')) throw new Error('导出路径包含非法字符');
    const task = taskRepository.getTaskById(taskId);
    if (!task) throw new Error('任务不存在');
    const combined = this.buildPayload(taskId, task, options);
    const checksum = combined.subarray(4, 36);
    const fileHash = checksum.toString('hex').substring(0, 16);
    fs.writeFileSync(normalized, combined);
    taskRepository.saveExportLog(taskId, normalized, fileHash);
    return { filePath: normalized, fileHash };
  }

  /** 兼容旧调用：导出到目录（自动生成文件名） */
  exportTask(taskId: number, exportDir: string, options: { includeMetrics?: boolean; includeStageResults?: boolean; includeProductResults?: boolean; includeStrategyJson?: boolean }): { filePath: string; fileHash: string } {
    const task = taskRepository.getTaskById(taskId);
    if (!task) throw new Error('任务不存在');
    const combined = this.buildPayload(taskId, task, options);
    const checksum = combined.subarray(4, 36);
    const fileHash = checksum.toString('hex').substring(0, 16);
    const safeName = task.task_code.replace(/[^A-Za-z0-9_-]/g, '_');
    const fileName = `${safeName}_${fileHash}.cdp`;
    const filePath = path.join(exportDir, fileName);
    fs.writeFileSync(filePath, combined);
    taskRepository.saveExportLog(taskId, filePath, fileHash);
    return { filePath, fileHash };
  }

  /**
   * parseAndVerify — 解析并校验 CDP 文件，返回 payload 供调用方使用。
   *
   * 安全修复（审计报告 #10）：
   *   原方法名 importTask + 返回 {taskId: 0} 会误导调用方认为已"导入"任务（taskId=0 ≠ 已创建）。
   *   现在明确语义：此方法只做"解析+校验"，不写入 DB，不创建任务。
   *   返回字段 status='parsed' 表明这是预览/验证步骤，不是导入完成步骤。
   *   真正的任务创建由调用方（IPC task:receiveOfflineResult）决定是否进行。
   */
  importTask(filePath: string): {
    taskId: 0;
    payload: Record<string, unknown>;
    status: 'parsed';
    warning: string;
  } {
    const buffer = fs.readFileSync(filePath);

    if (buffer.length < 36) throw new Error('文件损坏：长度不足');
    const magic = buffer.subarray(0, 4);
    if (!magic.equals(CDP_MAGIC)) throw new Error('文件格式不正确：不是有效的 .cdp 文件');

    const storedChecksum = buffer.subarray(4, 36);
    const payloadBuffer = buffer.subarray(36);
    const computedChecksum = crypto.createHash('sha256').update(payloadBuffer).digest();
    if (!storedChecksum.equals(computedChecksum)) throw new Error('校验失败：文件可能已损坏或篡改');

    const payload = JSON.parse(payloadBuffer.toString('utf-8')) as Record<string, unknown>;
    const header = payload.header as Record<string, unknown> | undefined;
    if (!header || header.magic !== 'CDP1') throw new Error('文件头不正确');

    return {
      taskId: 0,                      // 0 表示"尚未写入 DB"，不是真实任务 ID
      payload,
      status: 'parsed',               // 语义明确：仅解析/校验，未导入
      warning: 'CDP 文件已通过校验，但尚未写入数据库。请调用 task:receiveOfflineResult 完成实际导入。',
    };
  }

  verifyFile(filePath: string): { valid: boolean; header?: Record<string, unknown>; hash?: string } {
    try {
      const result = this.importTask(filePath);
      return {
        valid: true,
        header: result.payload.header as Record<string, unknown>,
        // 仅供界面展示的短指纹，**不是**完整性凭据——文件完整性已由第 154 行的字节级
        // checksum 判定，那一步不通过时 importTask 早就抛错了，走不到这里。
        hash: semanticSha256Hex('cdp.verify-display-fingerprint', result.payload).substring(0, 16),
      };
    } catch {
      return { valid: false };
    }
  }
}

export const cdpExportService = new CdpExportService();
