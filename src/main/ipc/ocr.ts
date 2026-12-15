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
import { ipcMain, dialog } from 'electron';
import * as fs from 'fs';
import path from 'path';
import type { IpcContext } from '../ipc-context';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { matchOcrBlocks } from '../../services/ocr-match-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';
import { isSupportedImageSignature, OcrFileApprovalRegistry } from '../ocr-file-policy';

const approvedOcrFiles = new OcrFileApprovalRegistry();

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerOcrHandlers(ctx: IpcContext): void {
  // R2：路径只能由主进程文件选择器签发；renderer 不再提供任意本机路径。
  ipcMain.handle('ocr:selectImage', async (event) => {
    const win = ctx.getMainWindow();
    const options: Electron.OpenDialogOptions = {
      title: '选择待识别图片', properties: ['openFile'],
      filters: [{ name: '图像', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'tif', 'tiff'] }],
    };
    const selected = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const imagePath = selected.canceled ? null : (selected.filePaths[0] || null);
    if (imagePath) approvedOcrFiles.approve(event.sender.id, imagePath);
    return ipcOk({ canceled: selected.canceled, imagePath });
  });

  /**
   * ocr:extractFromImage
   * 读取图像文件 → base64 → ML OCR → 字段名匹配 → 候选列表
   * 调用方：任务数据编辑器「📷 拍照识别」按钮
   */
  ipcMain.handle('ocr:extractFromImage', async (event, imagePath: string, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    if (!Number.isSafeInteger(taskId)) return ipcErr('INVALID_TASK_ID', 'taskId 无效');
    const requestUser = ctx.currentUser();
    ctx.assertEntityAccess('task', taskId, 'read');
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) return ipcErr('IPC_RATE_LIMIT_EXCEEDED', 'OCR 请求过于频繁，请稍后重试');
    if (!imagePath || typeof imagePath !== 'string') {
      return ipcErr('INVALID_PATH', '图像路径无效');
    }
    if (!approvedOcrFiles.consume(event.sender.id, imagePath)) {
      return ipcErr('FILE_NOT_APPROVED', '图像文件未由当前窗口选择或授权已过期');
    }
    const allowedExt = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.tif', '.tiff']);
    if (!allowedExt.has(path.extname(imagePath).toLowerCase())) {
      return ipcErr('INVALID_PATH', '仅支持 PNG、JPG、BMP、WEBP 或 TIFF 图像');
    }
    try { ctx.assertSafeFilePath(imagePath); } catch (e) { return ipcErr('INVALID_PATH', (e as Error).message); }
    if (!fs.existsSync(imagePath)) {
      return ipcErr('FILE_NOT_FOUND', '图像文件不存在');
    }

    let imageBase64: string;
    try {
      const stat = fs.lstatSync(imagePath);
      if (!stat.isFile() || stat.isSymbolicLink()) return ipcErr('INVALID_PATH', '图像路径必须是普通文件');
      if (stat.size <= 0 || stat.size > 20 * 1024 * 1024) return ipcErr('INVALID_PATH', '图像文件大小必须在 1B 到 20MB 之间');
      const buf = fs.readFileSync(imagePath);
      if (!isSupportedImageSignature(buf, path.extname(imagePath))) return ipcErr('INVALID_IMAGE_CONTENT', '文件内容与受支持的图像格式不匹配');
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

    if (ctx.currentUser() !== requestUser) return ipcErr('UNAUTHORIZED', '会话已切换，请重新选择图片');
    ctx.assertEntityAccess('task', taskId, 'read');
    if (!ocrResult.available) {
      return ipcOk({ available: false, reason: ocrResult.error === 'ML 服务离线' ? 'SIDE_CAR_OFFLINE' : 'OCR_UNAVAILABLE', candidates: [] });
    }

    // 匹配只读当前任务的实际字段；失败区别于没有结果，不记录识别正文。
    const blocks = ocrResult.results ?? [];
    let candidates: ReturnType<typeof matchOcrBlocks>;
    try {
      candidates = matchOcrBlocks(blocks, taskId);
    } catch (_error) {
      log.warn('[OCR] 未能构建当前任务的识别预览');
      return ipcErr('OCR_MATCH_FAILED', '无法核对当前任务的识别结果，请重新打开任务后重试');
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
      candidates,
    });
  });
}
