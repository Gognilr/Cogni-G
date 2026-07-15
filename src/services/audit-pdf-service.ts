/**
 * audit-pdf-service.ts
 * 将任务的审计日志和外部调用记录导出为 PDF 报告。
 * 使用 pdfkit 生成，支持中文内容（纯 ASCII/Unicode 文本路径）。
 *
 * 报告结构：
 *   封面：任务基本信息
 *   第1节：操作审计日志（按时间排序）
 *   第2节：外部模型调用记录（含状态、耗时）
 *   第3节：建议决策摘要
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { getDatabase } from '../main/database';
import { taskRepository } from '../repositories/task-repository';

// pdfkit 使用 require 引入（类型通过 @types/pdfkit 获取）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFDocument = require('pdfkit') as typeof import('pdfkit');

export interface AuditPdfExportResult {
  success: boolean;
  filePath?: string;
  error?: string;
}

export class AuditPdfService {
  /**
   * 为指定任务导出审计 PDF 报告。
   * @param taskId      任务 ID
   * @param outputDir   输出目录（默认桌面）
   * @param operatorName 操作人姓名（写入报告封面）
   */
  async exportTaskAuditPdf(
    taskId: number,
    outputDir?: string,
    operatorName: string = '系统',
    explicitFilePath?: string,
    language: 'zh' | 'en' = 'zh'
  ): Promise<AuditPdfExportResult> {
    const task = taskRepository.getTaskById(taskId);
    if (!task) {
      return { success: false, error: `任务 ${taskId} 不存在` };
    }

    const db = getDatabase();

    // 查询审计日志
    const auditLogs = db.prepare(
      "SELECT * FROM audit_logs WHERE action_target_type = 'analysis_task' AND action_target_id = ? ORDER BY created_at ASC"
    ).all(taskId) as Array<{ id: number; action_code: string; operator_name: string; detail_json: string | null; created_at: string }>;

    // 查询外部调用记录
    const callAudits = db.prepare(
      'SELECT * FROM external_call_audits WHERE task_id = ? ORDER BY created_at ASC'
    ).all(taskId) as Array<{ id: number; request_id: string; endpoint_name: string; call_status: string; http_status: number | null; error_message: string | null; duration_ms: number | null; created_at: string }>;

    // 查询建议决策摘要
    const recommendations = db.prepare(
      'SELECT recommendation_code, action_target_name, action_direction, confidence_level, expert_decision_status, created_at FROM recommendations WHERE task_id = ? ORDER BY id'
    ).all(taskId) as Array<{ recommendation_code: string; action_target_name: string; action_direction: string; confidence_level: string; expert_decision_status: string; created_at: string }>;

    // 安全修复：默认输出到用户"文档"目录而非桌面（审计报告 #9）
    // 共享主机/漫游桌面环境下，桌面文件容易被其他人看到；文档目录更私密
    let defaultDir: string;
    try {
      const { app: _app } = require('electron') as typeof import('electron');
      defaultDir = _app.getPath('documents');
    } catch {
      defaultDir = path.join(os.homedir(), 'Documents');
    }
    const dir = outputDir || defaultDir;
    if (!fs.existsSync(dir)) {
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
        return { success: false, error: `输出目录创建失败: ${(e as Error).message}` };
      }
    }

    const safeCode = task.task_code.replace(/[^a-zA-Z0-9\-_]/g, '_');
    const timestamp = new Date().toISOString().slice(0, 10);
    const fileName = `AuditReport_${safeCode}_${timestamp}.pdf`;
    // 用户经保存对话框选定的完整路径优先；否则落到目录 + 自动文件名
    const filePath = explicitFilePath || path.join(dir, fileName);

    return new Promise((resolve) => {
      try {
        const doc = new PDFDocument({ margin: 50, size: 'A4' });
        const stream = fs.createWriteStream(filePath);
        doc.pipe(stream);

        // ── 水印辅助：在当前页对角线方向绘制半透明文字 ──
        const en = language === 'en';
        const watermarkText = `${en ? 'Confidential' : '机密'} · ${task.task_code} · ${operatorName}`;
        const drawWatermark = (): void => {
          const { width, height } = doc.page;
          doc.save();
          doc.fillOpacity(0.07);
          doc.fontSize(36).fill('#555555');
          doc.rotate(-45, { origin: [width / 2, height / 2] });
          doc.text(watermarkText, -60, height / 2 - 18, { align: 'center', width: width + 120 });
          doc.restore();
          // 重置字体设置，防止水印状态泄漏到后续内容
          doc.fillOpacity(1).fill('#000000').fontSize(9);
        };

        // 监听 pageAdded 事件，在每个新页上自动绘制水印
        doc.on('pageAdded', drawWatermark);

        // ── 辅助函数：安全截断长字符串 ──
        const truncate = (s: string | null | undefined, max = 80): string => {
          if (!s) return '-';
          return s.length > max ? s.slice(0, max) + '...' : s;
        };

        // 首页也绘制水印（pageAdded 只在 addPage 后触发）
        drawWatermark();

        // ── 封面 ──
        doc.fontSize(20).text(en ? 'Chemical Process Decision System' : '化工工艺智能决策系统', { align: 'center' });
        doc.fontSize(16).text(en ? 'Task Audit Report' : '任务审计报告', { align: 'center' });
        doc.moveDown(0.5);
        doc.fontSize(11)
          .text(`${en ? 'Task code' : '任务编号'}: ${task.task_code}`, { align: 'center' })
          .text(`${en ? 'Task name' : '任务名称'}: ${task.task_name}`, { align: 'center' })
          .text(`${en ? 'Task type' : '任务类型'}: ${task.task_type}`, { align: 'center' })
          .text(`${en ? 'Task status' : '任务状态'}: ${task.task_status}`, { align: 'center' })
          .text(`${en ? 'Created by' : '创建人'}: ${task.creator_name}`, { align: 'center' })
          .text(`${en ? 'Generated at' : '报告生成时间'}: ${new Date().toLocaleString(en ? 'en-US' : 'zh-CN')}`, { align: 'center' })
          .text(`${en ? 'Generated by' : '报告生成人'}: ${operatorName}`, { align: 'center' });

        doc.addPage();

        // ── 第1节：操作审计日志 ──
        doc.fontSize(14).text(en ? 'Section 1  Operation audit logs' : '第一节  操作审计日志', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(9);

        if (auditLogs.length === 0) {
          doc.text('暂无审计日志记录。');
        } else {
          // 表头
          const col = [30, 160, 100, 90, 140];
          doc.font('Helvetica-Bold')
            .text('#', col[0], doc.y, { continued: true, width: col[1] - col[0] })
            .text('操作代码', { continued: true, width: col[2] - col[1] })
            .text('操作人', { continued: true, width: col[3] - col[2] })
            .text('时间', { continued: true, width: col[4] - col[3] })
            .text('摘要');
          doc.moveTo(30, doc.y).lineTo(560, doc.y).stroke();
          doc.font('Helvetica');

          for (let i = 0; i < auditLogs.length; i++) {
            const log = auditLogs[i];
            let detail = '';
            if (log.detail_json) {
              try { detail = truncate(JSON.stringify(JSON.parse(log.detail_json)), 60); } catch { detail = truncate(log.detail_json, 60); }
            }
            doc.text(`${i + 1}`, col[0], doc.y, { continued: true, width: col[1] - col[0] })
              .text(log.action_code, { continued: true, width: col[2] - col[1] })
              .text(log.operator_name, { continued: true, width: col[3] - col[2] })
              .text(log.created_at.slice(0, 16), { continued: true, width: col[4] - col[3] })
              .text(detail);

            if (doc.y > 750) doc.addPage();
          }
        }

        doc.addPage();

        // ── 第2节：外部模型调用记录 ──
        doc.fontSize(14).text('第二节  外部模型调用记录', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(9);

        if (callAudits.length === 0) {
          doc.text('暂无模型调用记录。');
        } else {
          for (const call of callAudits) {
            doc.font('Helvetica-Bold').text(`请求 ID: ${call.request_id}`);
            doc.font('Helvetica')
              .text(`  端点: ${truncate(call.endpoint_name, 60)}`)
              .text(`  状态: ${call.call_status}  HTTP: ${call.http_status ?? '-'}  耗时: ${call.duration_ms != null ? call.duration_ms + 'ms' : '-'}`)
              .text(`  时间: ${call.created_at.slice(0, 19)}`);
            if (call.error_message) {
              doc.text(`  错误: ${truncate(call.error_message, 100)}`);
            }
            doc.moveDown(0.3);
            if (doc.y > 750) doc.addPage();
          }
        }

        doc.addPage();

        // ── 第3节：建议决策摘要 ──
        doc.fontSize(14).text('第三节  建议决策摘要', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(9);

        if (recommendations.length === 0) {
          doc.text('暂无建议记录。');
        } else {
          doc.font('Helvetica-Bold')
            .text('编号', 30, doc.y, { continued: true, width: 130 })
            .text('对象', { continued: true, width: 100 })
            .text('方向', { continued: true, width: 80 })
            .text('置信度', { continued: true, width: 70 })
            .text('决策状态');
          doc.moveTo(30, doc.y).lineTo(560, doc.y).stroke();
          doc.font('Helvetica');

          for (const rec of recommendations) {
            doc.text(rec.recommendation_code, 30, doc.y, { continued: true, width: 130 })
              .text(truncate(rec.action_target_name, 18), { continued: true, width: 100 })
              .text(rec.action_direction, { continued: true, width: 80 })
              .text(rec.confidence_level, { continued: true, width: 70 })
              .text(rec.expert_decision_status);
            if (doc.y > 750) doc.addPage();
          }
        }

        // ── 页脚统计 ──
        doc.addPage();
        doc.fontSize(11).text('报告统计', { underline: true });
        doc.fontSize(10)
          .text(`审计日志条数：${auditLogs.length}`)
          .text(`模型调用次数：${callAudits.length}`)
          .text(`建议总数：${recommendations.length}`)
          .text(`已采纳建议：${recommendations.filter(r => r.expert_decision_status === 'accepted' || r.expert_decision_status === 'partially_accepted').length}`)
          .text(`已驳回建议：${recommendations.filter(r => r.expert_decision_status === 'rejected').length}`);

        doc.end();

        stream.on('finish', () => resolve({ success: true, filePath }));
        stream.on('error', (err) => resolve({ success: false, error: err.message }));
      } catch (err) {
        resolve({ success: false, error: (err as Error).message });
      }
    });
  }
}

export const auditPdfService = new AuditPdfService();
