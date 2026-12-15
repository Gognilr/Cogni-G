/**
 * audit-pdf-service.ts
 * 将任务的审计日志和外部调用记录导出为 PDF 报告。
 * 使用 pdfkit 生成。中文依赖 resources/fonts 或系统中文字体（见 pdf-font.ts）——
 * pdfkit 内置 Helvetica 不含中文字形且写入时不报错，会静默产出乱码，故字体缺失时
 * 本服务 loud 失败、拒绝导出。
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
import { auditRepository } from '../repositories/audit-repository';
import { taskRepository } from '../repositories/task-repository';
import { economicCalcService } from './economic-calc-service';
import { resolveCjkFont, CJK_FONT_MISSING_ERROR } from './pdf-font';
import { isEconomicsEnabled } from '../shared/economics-flag';

// pdfkit 使用 require 引入（类型通过 @types/pdfkit 获取）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PDFDocument = require('pdfkit') as typeof import('pdfkit');

export interface AuditPdfExportResult {
  success: boolean;
  filePath?: string;
  error?: string;
}

// 三张审计表的 SQLite datetime('now') 是 UTC，其他写入方也可能给出带偏移的 ISO。
// PDF 会被异地核对：每个时刻标出导出机当时的 UTC 偏移，不能套用今天的夏令时。
function auditClock(language: 'zh' | 'en') {
  const local = new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  });
  return (value: string | Date): string => {
    if (value instanceof Date) return local.format(value);
    const parts = typeof value === 'string' &&
      /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3])(:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})?$/i.exec(value.trim());
    if (!parts) return '—';
    const [, day, hour, rest, offset] = parts;
    const wall = day + 'T' + hour + rest;
    const utc = Date.parse(wall + 'Z');
    // Date.parse 会把 2 月 30 日进位到 3 月，不能为不明时间生成新证据。
    if (!Number.isFinite(utc) || !new Date(utc).toISOString().startsWith(day)) return '—';
    const instant = offset ? Date.parse(wall + offset) : utc;
    return Number.isFinite(instant) ? local.format(instant) : '—';
  };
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
    // IPC 已在保存对话框返回后重新授权。只在同步取数阶段持有快照，
    // 避免封面、操作及后续章节各取一个时点；不跨 PDF 排版或文件写入。
    const db = getDatabase();
    const readSnapshot = db.transaction(() => {
      const task = taskRepository.getTaskById(taskId);
      if (!task) return null;
      // 与任务审计列表共用主库/归档分界与去重，反转为从早到晚（同秒按 id）。
      const auditLogs = auditRepository.listAuditLogsByTask(taskId).reverse();

      // 查询外部调用记录
      const callAudits = db.prepare(
        'SELECT * FROM external_call_audits WHERE task_id = ? ORDER BY created_at ASC'
      ).all(taskId) as Array<{ id: number; request_id: string; endpoint_name: string; call_status: string; http_status: number | null; error_message: string | null; duration_ms: number | null; created_at: string }>;

      // 查询建议决策摘要
      const recommendations = db.prepare(
        'SELECT recommendation_code, action_target_name, action_direction, confidence_level, expert_decision_status, created_at FROM recommendations WHERE task_id = ? ORDER BY id'
      ).all(taskId) as Array<{ recommendation_code: string; action_target_name: string; action_direction: string; confidence_level: string; expert_decision_status: string; created_at: string }>;

      // 报告正式性判定（GX-1 修复）：
      //   econ_calc_snapshots 表没有 calc_status 列（原查询必抛 no such column），且语义上
      //   snapshot() 只在 status==='complete' 时才允许落库（economic-calc-service.ts），因此
      //   「存在锁定快照」= 正式经济依据。无快照时用实时核算区分「草稿口径」与「根本无经济配置」。
      let formalStatus: 'formal' | 'draft_incomplete' | 'not_available';
      if (!isEconomicsEnabled()) {
        // 经济模块已下线：不查询 econ_calc_snapshots、不调用 economicCalcService，
        // 报告正式性一律按「无可用快照」处理（诚实降级，不是伪造正式）。
        formalStatus = 'not_available';
      } else {
        const hasFormalSnapshot = !!db.prepare(
          'SELECT id FROM econ_calc_snapshots WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT 1'
        ).get(taskId);
        if (hasFormalSnapshot) {
          formalStatus = 'formal';
        } else {
          try {
            const liveEcon = economicCalcService.calcForTask(taskId);
            const hasAnyEconLine = liveEcon.raw_lines.length + liveEcon.energy_lines.length + liveEcon.product_lines.length > 0;
            formalStatus = hasAnyEconLine ? 'draft_incomplete' : 'not_available';
          } catch {
            formalStatus = 'not_available';
          }
        }
      }

      const ruleChecks = db.prepare(
        'SELECT check_stage, passed, determinate, summary, checked_at FROM rule_check_logs WHERE task_id = ? ORDER BY checked_at ASC, id ASC'
      ).all(taskId) as Array<{ check_stage: string; passed: number; determinate: number; summary: string; checked_at: string }>;

      return { task, auditLogs, callAudits, recommendations, formalStatus, ruleChecks };
    });
    let snapshot: ReturnType<typeof readSnapshot>;
    try {
      snapshot = readSnapshot();
    } catch {
      // 任一节读取失败都不能输出半份报告，也不创建文件。
      return { success: false, error: language === 'en'
        ? 'Could not read the complete task audit report and archive. No PDF was generated.'
        : '无法完整读取任务审计报告及归档记录，未生成 PDF。' };
    }
    if (!snapshot) return { success: false, error: `任务 ${taskId} 不存在` };
    const { task, auditLogs, callAudits, recommendations, formalStatus, ruleChecks } = snapshot;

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
        // 中文字体必须先解析：pdfkit 内置 Helvetica 不含中文字形，写入不报错但产出乱码。
        // 解析不到 → 立即失败，不生成任何文件（审计 PDF 是对外交付物，乱码比缺失更糟）。
        const cjk = resolveCjkFont();
        if (!cjk) {
          resolve({ success: false, error: CJK_FONT_MISSING_ERROR });
          return;
        }
        const doc = new PDFDocument({ margin: 50, size: 'A4' });
        doc.registerFont('CJK', cjk.regular);
        doc.registerFont('CJK-Bold', cjk.bold);
        // ⚠ 必须立刻把默认字体切成 CJK：pdfkit 的默认字体是 Helvetica，
        // 水印与封面在下方若干行就开始写中文，此时若未切换仍会走 Helvetica 出乱码
        // （只替换后文那 6 处 doc.font() 是不够的——水印/封面正是最显眼的地方）。
        doc.font('CJK');
        const stream = fs.createWriteStream(filePath);
        doc.pipe(stream);

        // ── 水印辅助：在当前页对角线方向绘制半透明文字 ──
        const en = language === 'en';
        const clock = auditClock(language);
        const formalLabel = formalStatus === 'formal'
          ? (en ? 'FORMAL' : '正式')
          : (en ? 'DRAFT / NOT FORMAL' : '草稿 / 非正式');
        const watermarkText = `${formalLabel} · ${en ? 'Confidential' : '机密'} · ${task.task_code} · ${operatorName}`;
        const drawWatermark = (): void => {
          // PDFKit 的 save/restore 只保护绘图状态，不能替我们复原文字起点。
          const { x, y } = doc;
          const { width, height } = doc.page;
          doc.save();
          doc.fillOpacity(0.07);
          doc.fontSize(36).fill('#555555');
          doc.rotate(-45, { origin: [width / 2, height / 2] });
          doc.text(watermarkText, -60, height / 2 - 18, { align: 'center', width: width + 120 });
          doc.restore();
          doc.x = x;
          doc.y = y;
          // 重置字体设置，防止水印状态泄漏到后续内容
          doc.fillOpacity(1).fill('#000000').fontSize(9);
        };

        // 监听 pageAdded 事件，在每个新页上自动绘制水印
        doc.on('pageAdded', drawWatermark);

        // ── 辅助函数：安全截断长字符串 ──
        const truncate = (s: string | null | undefined, max = 80): string => {
          if (!s) return '-';
          if (s.length <= max) return s;
          // 不扩大原摘要范围，也不在 UTF-16 代理对中间断开。
          const prefix = s.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
          return prefix + (en ? '… [truncated]' : '…〔已截断〕');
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
          .text(`${en ? 'Report status' : '报告正式性'}: ${formalLabel}`, { align: 'center' });
        if (isEconomicsEnabled()) {
          doc.text(`${en ? 'Economic basis' : '经济依据'}: ${formalStatus === 'formal' ? (en ? 'Complete' : '完整') : formalStatus === 'draft_incomplete' ? (en ? 'Incomplete draft' : '不完整草稿') : (en ? 'Not available' : '无可用快照')}`, { align: 'center' });
        }
        doc
          .text(`${en ? 'Created by' : '创建人'}: ${task.creator_name}`, { align: 'center' })
          .text(`${en ? 'Generated at' : '报告生成时间'}: ${clock(new Date())}`, { align: 'center' })
          .text(`${en ? 'Generated by' : '报告生成人'}: ${operatorName}`, { align: 'center' });

        doc.addPage();

        // ── 第1节：操作审计日志 ──
        doc.fontSize(14).text(en ? 'Section 1  Operation audit logs' : '第一节  操作审计日志', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(9);

        doc.text(en
          ? 'Scope: analysis_task entries only (current and archived). Other audit categories, including task, are not included.'
          : '范围：仅列分析任务（analysis_task）的主库和归档记录，不含任务（task）等其他类别的审计。');
        doc.moveDown(0.4);
        if (auditLogs.length === 0) {
          doc.text(en ? 'No entries in this scope.' : '上述范围内暂无记录。');
        } else {
          // 按记录自然换行，避免把列宽当横坐标相减、长代码覆盖后列。
          for (let i = 0; i < auditLogs.length; i++) {
            const log = auditLogs[i];
            let detail = '';
            if (log.detail_json) {
              try { detail = truncate(JSON.stringify(JSON.parse(log.detail_json)), 60); } catch { detail = truncate(log.detail_json, 60); }
            }
            if (doc.y > doc.page.height - 100) doc.addPage();
            doc.font('CJK-Bold').text(`#${i + 1}  ${en ? 'Action' : '操作代码'}: ${log.action_code}`);
            doc.font('CJK').text(`${en ? 'Operator' : '操作人'}: ${log.operator_name}    ${en ? 'Time' : '时间'}: ${clock(log.created_at)}`);
            if (detail) doc.text(`${en ? 'Summary' : '摘要'}: ${detail}`);
            doc.moveDown(0.45);
          }
        }

        doc.addPage();

        // ── 第2节：外部模型调用记录 ──
        doc.fontSize(14).text(en ? 'Section 2  External model calls' : '第二节  外部模型调用记录', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(9);

        if (callAudits.length === 0) {
          doc.text(en ? 'No model call records.' : '暂无模型调用记录。');
        } else {
          for (const call of callAudits) {
            doc.font('CJK-Bold').text(`${en ? 'Request ID' : '请求 ID'}: ${call.request_id}`);
            doc.font('CJK')
              .text(`  ${en ? 'Endpoint' : '端点'}: ${truncate(call.endpoint_name, 60)}`)
              .text(`  ${en ? 'Status' : '状态'}: ${call.call_status}  HTTP: ${call.http_status ?? '-'}  ${en ? 'Duration' : '耗时'}: ${call.duration_ms != null ? call.duration_ms + 'ms' : '-'}`)
              .text(`  ${en ? 'Time' : '时间'}: ${clock(call.created_at)}`);
            if (call.error_message) {
              doc.text(`  ${en ? 'Error' : '错误'}: ${truncate(call.error_message, 100)}`);
            }
            doc.moveDown(0.3);
            if (doc.y > 750) doc.addPage();
          }
        }

        doc.addPage();

        // ── 第3节：建议决策摘要 ──
        doc.fontSize(14).text(en ? 'Section 3  Recommendation decisions' : '第三节  建议决策摘要', { underline: true });
        doc.moveDown(0.3);
        doc.fontSize(9);

        if (recommendations.length === 0) {
          doc.text(en ? 'No recommendation records.' : '暂无建议记录。');
        } else {
          doc.font('CJK-Bold')
            .text(en ? 'Code' : '编号', 30, doc.y, { continued: true, width: 130 })
            .text(en ? 'Target' : '对象', { continued: true, width: 100 })
            .text(en ? 'Direction' : '方向', { continued: true, width: 80 })
            .text(en ? 'Confidence' : '置信度', { continued: true, width: 70 })
            .text(en ? 'Decision' : '决策状态');
          doc.moveTo(30, doc.y).lineTo(560, doc.y).stroke();
          doc.font('CJK');

          for (const rec of recommendations) {
            doc.text(rec.recommendation_code, 30, doc.y, { continued: true, width: 130 })
              .text(truncate(rec.action_target_name, 18), { continued: true, width: 100 })
              .text(rec.action_direction, { continued: true, width: 80 })
              .text(rec.confidence_level, { continued: true, width: 70 })
              .text(rec.expert_decision_status);
            if (doc.y > 750) doc.addPage();
          }
        }

        // ── 第4节：规则检查（必须显式区分未评估与通过） ──
        doc.addPage();
        doc.fontSize(14).text(en ? 'Section 4  Rule evaluation' : '第四节  规则评估', { underline: true });
        doc.moveDown(0.3).fontSize(9);
        if (ruleChecks.length === 0) {
          doc.text(en ? 'No rule evaluation records; no pass conclusion can be made.' : '暂无规则评估记录，不能形成通过结论。');
        } else {
          for (const check of ruleChecks) {
            const status = check.determinate !== 1 ? (en ? 'INDETERMINATE' : '未形成结论')
              : check.passed === 1 ? (en ? 'PASSED' : '通过') : (en ? 'FAILED' : '未通过');
            doc.text(`${en ? 'Stage' : '阶段'}: ${check.check_stage}  ${en ? 'Status' : '状态'}: ${status}`)
              .text(`${en ? 'Reason' : '说明'}: ${check.summary || '-'}`)
              .text(`${en ? 'Time' : '时间'}: ${clock(check.checked_at)}`)
              .moveDown(0.3);
          }
        }

        // ── 页脚统计 ──
        doc.addPage();
        doc.fontSize(11).text(en ? 'Report statistics' : '报告统计', { underline: true });
        doc.fontSize(10)
          .text(`${en ? 'Audit entries shown (analysis_task)' : '本报告列出的分析任务审计条数'}: ${auditLogs.length}`)
          .text(`${en ? 'Model calls' : '模型调用次数'}: ${callAudits.length}`)
          .text(`${en ? 'Recommendations' : '建议总数'}: ${recommendations.length}`)
          .text(`${en ? 'Accepted (including partial)' : '已采纳建议（含部分采纳）'}: ${recommendations.filter(r => r.expert_decision_status === 'accepted' || r.expert_decision_status === 'partially_accepted').length}`)
          .text(`${en ? 'Rejected' : '已驳回建议'}: ${recommendations.filter(r => r.expert_decision_status === 'rejected').length}`);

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
