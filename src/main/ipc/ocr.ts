import { makeLogger } from '../logger';
const log = makeLogger('IPC/Ocr');
/**
 * P0-B2 OCR 录入 IPC（ocr:* 命名空间）
 *
 * 鉴权：ocr:extractFromImage 为只读预览操作（仅返回候选，不写 DB），免 Capability Token。
 *
 * 安全约束：
 *   - 图像数据从文件读 → base64 → ML 服务；ML 侧临时落磁盘后立即删除
 *   - 审计日志（OCR_EXTRACT）不含图像内容本身，仅记录操作元数据
 */
import { ipcMain } from 'electron';
import * as fs from 'fs';
import type { IpcContext } from '../ipc-context';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { matchOcrBlocks } from '../../services/ocr-match-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerOcrHandlers(_ctx: IpcContext): void {

  /**
   * ocr:extractFromImage
   * 读取图像文件 → base64 → ML OCR → 字段名匹配 → 候选列表
   * 调用方：任务数据编辑器「📷 拍照识别」按钮
   */
  ipcMain.handle('ocr:extractFromImage', async (_event, imagePath: string) => {
    if (!imagePath || typeof imagePath !== 'string') {
      return ipcErr('INVALID_PATH', '图像路径无效');
    }
    if (!fs.existsSync(imagePath)) {
      return ipcErr('FILE_NOT_FOUND', '图像文件不存在');
    }

    let imageBase64: string;
    try {
      const buf = fs.readFileSync(imagePath);
      imageBase64 = buf.toString('base64');
    } catch (e) {
      return ipcErr('READ_ERROR', `读取图像文件失败: ${(e as Error).message}`);
    }

    // 调用 ML OCR（PaddleOCR 可选，未安装时优雅返回 available:false）
    let ocrResult: { available: boolean; results?: Array<{ text: string; box: number[][]; confidence: number }>; error?: string };
    try {
      ocrResult = await mlBridgeService.ocrExtract(imageBase64);
    } catch (e) {
      return ipcErr('ML_ERROR', `ML 服务调用失败: ${(e as Error).message}`);
    }

    if (!ocrResult.available) {
      return ipcOk({ available: false, error: ocrResult.error, candidates: [] });
    }

    // 字段名模糊匹配
    const blocks = ocrResult.results ?? [];
    let candidates: ReturnType<typeof matchOcrBlocks> = [];
    try {
      candidates = matchOcrBlocks(blocks);
    } catch (e) {
      // 匹配失败不阻断——返回空候选，不丢弃已识别的原始文本
      log.warn(`[OCR] matchOcrBlocks error:: ${e}`);
    }

    // 审计：仅记录操作元数据，不含图像内容
    try {
      auditRepository.writeAuditLog({
        action_code: 'OCR_EXTRACT',
        action_target_type: 'image_file',
        operator_name: 'system',
        detail_json: JSON.stringify({
          block_count: blocks.length,
          candidate_count: candidates.length,
          image_size_bytes: Math.round((imageBase64.length * 3) / 4),
        }),
      });
    } catch { /* 审计失败不阻断主流程 */ }

    return ipcOk({
      available: true,
      raw_blocks: blocks,
      candidates,
    });
  });
}
