/**
 * Batch 1（P0）：无大模型本地确定性 6 章报告引擎。
 *
 * 铁律：
 * - 纯本地计算、零 LLM 调用、零网络外发；
 * - mode 固定为 'local_deterministic'，llmUsed 固定为 false；
 * - 所有可选表读取均容错降级，确保在最小任务或离线库环境下稳定产出 6 章报告。
 */
import type Database from 'better-sqlite3';
import type {
  LocalEngineReport,
  LocalEngineReportChapter,
  LocalEngineReportChart,
  LocalEngineReportSkippedChart,
  LocalEngineReportStatus,
} from '../shared/types/local-engine-report';
import {
  buildSafetyRangeBulletSvg,
  buildTargetVsActualSvg,
  formatQuantityByPrecisionAbs,
  parseStrictFiniteNumber,
  type SafetyBulletChartItem,
  type TargetVsActualChartItem,
} from './report-svg-charts';

const ENGINE_VERSION = 'local-engine-v1.0';

interface TaskRow {
  id: number;
  task_code?: string | null;
  task_name?: string | null;
  title?: string | null;
  task_status?: string | null;
  task_type?: string | null;
  process_code?: string | null;
  objective?: string | null;
  created_at?: string | null;
}

function tableExists(db: Database.Database, tableName: string): boolean {
  try {
    const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(tableName);
    return Boolean(row);
  } catch {
    return false;
  }
}

function safeCount(db: Database.Database, tableName: string, whereSql: string, params: unknown[]): number {
  if (!tableExists(db, tableName)) return 0;
  try {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName} WHERE ${whereSql}`).get(...params) as { cnt?: number } | undefined;
    return Number.isFinite(row?.cnt) ? Number(row!.cnt) : 0;
  } catch {
    return 0;
  }
}

function safeQuery<T>(db: Database.Database, tableName: string, sql: string, params: unknown[]): T[] {
  if (!tableExists(db, tableName)) return [];
  try {
    return db.prepare(sql).all(...params) as T[];
  } catch {
    return [];
  }
}

function readTask(db: Database.Database, taskId: number): TaskRow {
  if (!tableExists(db, 'analysis_tasks')) {
    throw new Error('任务表不存在，无法生成本地报告');
  }
  const row = db.prepare('SELECT * FROM analysis_tasks WHERE id = ? LIMIT 1').get(taskId) as TaskRow | undefined;
  if (!row) {
    throw new Error(`未找到任务 #${taskId}`);
  }
  return row;
}

function worseStatus(a: LocalEngineReportStatus, b: LocalEngineReportStatus): LocalEngineReportStatus {
  const rank: Record<LocalEngineReportStatus, number> = {
    ok: 0,
    missing: 1,
    warning: 2,
    blocked: 3,
  };
  return rank[b] > rank[a] ? b : a;
}

function loadDefaultDb(): Database.Database {
  // 延迟加载，避免纯 Node 单测注入 db 时静态触发 Electron app 初始化。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../main/database') as { getDatabase: () => Database.Database };
  return mod.getDatabase();
}

export function generateLocalEngineReport(
  taskId: number,
  options?: { language?: 'zh' | 'en'; db?: Database.Database },
): LocalEngineReport {
  if (!Number.isInteger(taskId) || taskId <= 0) {
    throw new Error('任务 ID 不合法');
  }
  const lang = options?.language === 'en' ? 'en' : 'zh';
  const db = options?.db ?? loadDefaultDb();
  const task = readTask(db, taskId);

  const taskTitle = String(task.task_name || task.title || task.task_code || `#${task.id}`);
  const taskStatus = String(task.task_status || 'draft');
  const processCode = task.process_code ? String(task.process_code) : null;
  const objective = task.objective ? String(task.objective).trim() : '';

  // 本地确定性证据采集（严格对齐真实 DDL 表与列名）
  const rawMaterialCount = safeCount(db, 'task_raw_materials', 'task_id = ?', [taskId]);
  const metricCount =
    safeCount(db, 'task_process_metric_values', 'task_id = ?', [taskId]) +
    safeCount(db, 'task_raw_material_metric_values', 'task_id = ?', [taskId]) +
    safeCount(db, 'task_product_result_values', 'task_id = ?', [taskId]);
  const dqFlagCount = safeCount(db, 'task_data_quality_flags', 'task_id = ?', [taskId]);
  const recCount = safeCount(db, 'recommendations', 'task_id = ?', [taskId]);
  const snapshotCount = safeCount(db, 'decision_snapshots', 'task_id = ?', [taskId]);
  const auditCount = safeCount(db, 'audit_logs', "action_target_type = 'task' AND action_target_id = ?", [taskId]);
  const summaryBatchCount = safeCount(db, 'summary_table_imports', processCode ? 'process_code = ? OR process_code IS NULL' : '1 = 1', processCode ? [processCode] : []);

  const ruleCount = safeCount(db, 'constraint_rules', 'enabled = 1', []);
  const limitCount = safeCount(db, 'industrial_limits', 'enabled = 1', []);

  const peerTasks = safeQuery<{ id: number; task_code?: string; task_name?: string; task_status?: string }>(
    db,
    'analysis_tasks',
    processCode
      ? 'SELECT id, task_code, task_name, task_status FROM analysis_tasks WHERE id != ? AND process_code = ? ORDER BY id DESC LIMIT 5'
      : 'SELECT id, task_code, task_name, task_status FROM analysis_tasks WHERE id != ? ORDER BY id DESC LIMIT 5',
    processCode ? [taskId, processCode] : [taskId],
  );

  // B2-6（OPT-18）：基于本地可信结构化数据生成受限纯静态 SVG 图表（目标 vs 实测对照图、安全区间子弹图）；
  // 缺数据时显式跳过并记录原因，绝不伪造安全区间、置信带或 SHAP 瀑布图。
  const fieldMetaMap = new Map<string, {
    field_name?: string | null;
    precision_abs: number | null;
    safe_range_min: number | null;
    safe_range_max: number | null;
  }>();
  const dictRows = safeQuery<{
    field_code?: string | null;
    field_name?: string | null;
    process_code?: string | null;
    precision_abs?: unknown;
    safe_range_min?: unknown;
    safe_range_max?: unknown;
  }>(
    db,
    'field_dictionary',
    processCode
      ? 'SELECT field_code, field_name, process_code, precision_abs, safe_range_min, safe_range_max FROM field_dictionary WHERE process_code = ? OR process_code IS NULL ORDER BY process_code IS NULL'
      : 'SELECT field_code, field_name, process_code, precision_abs, safe_range_min, safe_range_max FROM field_dictionary',
    processCode ? [processCode] : [],
  );
  for (const d of dictRows) {
    if (typeof d.field_code !== 'string' || !d.field_code || fieldMetaMap.has(d.field_code)) continue;
    fieldMetaMap.set(d.field_code, {
      field_name: d.field_name ?? null,
      precision_abs: parseStrictFiniteNumber(d.precision_abs),
      safe_range_min: parseStrictFiniteNumber(d.safe_range_min),
      safe_range_max: parseStrictFiniteNumber(d.safe_range_max),
    });
  }
  const formatLocalQuantity = (code: unknown, value: number): string => {
    const prec = typeof code === 'string' ? fieldMetaMap.get(code)?.precision_abs : null;
    return formatQuantityByPrecisionAbs(value, prec);
  };
  const resolveFieldName = (code: unknown, fallback: unknown): string => {
    const dictName = typeof code === 'string' ? fieldMetaMap.get(code)?.field_name : null;
    return String(dictName || fallback || code || '');
  };

  const processMetricRows = safeQuery<{
    field_code?: string | null;
    field_name?: string | null;
    setpoint_value?: unknown;
    actual_value?: unknown;
    unit?: string | null;
  }>(
    db,
    'task_process_metric_values',
    'SELECT field_code, field_name, setpoint_value, actual_value, unit FROM task_process_metric_values WHERE task_id = ? ORDER BY id',
    [taskId],
  );
  const productResultRows = safeQuery<{
    field_code?: string | null;
    field_name?: string | null;
    current_value_number?: unknown;
    target_value_number?: unknown;
    actual_value_number?: unknown;
    unit?: string | null;
  }>(
    db,
    'task_product_result_values',
    'SELECT field_code, field_name, current_value_number, target_value_number, actual_value_number, unit FROM task_product_result_values WHERE task_id = ? ORDER BY id',
    [taskId],
  );
  const stageResultRows = safeQuery<{
    result_code?: string | null;
    result_name?: string | null;
    current_value_number?: unknown;
    target_value_number?: unknown;
    unit?: string | null;
  }>(
    db,
    'task_stage_result_values',
    'SELECT result_code, result_name, current_value_number, target_value_number, unit FROM task_stage_result_values WHERE task_id = ? ORDER BY id',
    [taskId],
  );

  const safetyBulletItems: SafetyBulletChartItem[] = [];
  for (const row of processMetricRows) {
    if (typeof row.field_code !== 'string' || !row.field_code) continue;
    const meta = fieldMetaMap.get(row.field_code);
    if (!meta || meta.safe_range_min == null || meta.safe_range_max == null || meta.safe_range_min >= meta.safe_range_max) {
      continue;
    }
    const actualVal = parseStrictFiniteNumber(row.actual_value);
    const setpointVal = parseStrictFiniteNumber(row.setpoint_value);
    if (actualVal == null && setpointVal == null) continue;
    safetyBulletItems.push({
      label: resolveFieldName(row.field_code, row.field_name),
      safeMin: meta.safe_range_min,
      safeMax: meta.safe_range_max,
      safeMinDisplay: formatLocalQuantity(row.field_code, meta.safe_range_min),
      safeMaxDisplay: formatLocalQuantity(row.field_code, meta.safe_range_max),
      actual: actualVal,
      actualDisplay: actualVal != null ? formatLocalQuantity(row.field_code, actualVal) : null,
      setpoint: setpointVal,
      setpointDisplay: setpointVal != null ? formatLocalQuantity(row.field_code, setpointVal) : null,
      unit: typeof row.unit === 'string' ? row.unit : null,
    });
  }

  const targetActualItems: TargetVsActualChartItem[] = [];
  for (const row of productResultRows) {
    const targetVal = parseStrictFiniteNumber(row.target_value_number);
    const actualNum = parseStrictFiniteNumber(row.actual_value_number);
    const currentNum = parseStrictFiniteNumber(row.current_value_number);
    const measuredVal = actualNum != null ? actualNum : currentNum;
    if (targetVal == null || measuredVal == null) continue;
    targetActualItems.push({
      label: resolveFieldName(row.field_code, row.field_name),
      target: targetVal,
      actual: measuredVal,
      targetDisplay: formatLocalQuantity(row.field_code, targetVal),
      actualDisplay: formatLocalQuantity(row.field_code, measuredVal),
      actualKind: actualNum != null ? 'actual' : 'current',
      unit: typeof row.unit === 'string' ? row.unit : null,
    });
  }
  for (const row of stageResultRows) {
    const targetVal = parseStrictFiniteNumber(row.target_value_number);
    const currentNum = parseStrictFiniteNumber(row.current_value_number);
    if (targetVal == null || currentNum == null) continue;
    targetActualItems.push({
      label: resolveFieldName(row.result_code, row.result_name),
      target: targetVal,
      actual: currentNum,
      targetDisplay: formatLocalQuantity(row.result_code, targetVal),
      actualDisplay: formatLocalQuantity(row.result_code, currentNum),
      actualKind: 'current',
      unit: typeof row.unit === 'string' ? row.unit : null,
    });
  }

  const charts: LocalEngineReportChart[] = [];
  const skippedCharts: LocalEngineReportSkippedChart[] = [];

  const targetActualSvg = buildTargetVsActualSvg(targetActualItems, lang);
  if (targetActualSvg) {
    charts.push({
      kind: 'target_vs_actual',
      title: lang === 'en' ? 'Target vs. Actual Comparison' : '目标值与实测值对照图',
      svg: targetActualSvg,
      itemCount: Math.min(targetActualItems.length, 12),
    });
  } else {
    skippedCharts.push({
      kind: 'target_vs_actual',
      reason: lang === 'en'
        ? 'Skipped: no product or stage results contain both finite target and actual/current values.'
        : '已跳过：暂无同时具备有限目标值与实测/当前值的产品或阶段结果。',
    });
  }

  const safetyBulletSvg = buildSafetyRangeBulletSvg(safetyBulletItems, lang);
  if (safetyBulletSvg) {
    charts.push({
      kind: 'safety_range_bullet',
      title: lang === 'en' ? 'Process Parameters vs. Safety Range' : '工艺参数安全区间子弹图',
      svg: safetyBulletSvg,
      itemCount: Math.min(safetyBulletItems.length, 12),
    });
  } else {
    skippedCharts.push({
      kind: 'safety_range_bullet',
      reason: lang === 'en'
        ? 'Skipped: no process parameters have valid finite safety limits (safe_range_min < safe_range_max) paired with actual or setpoint values.'
        : '已跳过：暂无同时配置有效安全上下限（safe_range_min < safe_range_max）及实测/设定值的工艺参数。',
    });
  }

  // 诚实降级声明：本地确定性引擎无逐样本可正可负贡献分解及基准值时不画 SHAP 瀑布图，无校准区间模型时不造置信带
  skippedCharts.push({
    kind: 'shap_waterfall',
    reason: lang === 'en'
      ? 'Skipped: per-sample signed contribution decomposition and baseline value are unavailable.'
      : '已跳过：缺少逐样本可正可负贡献分解与基准值，不绘制 SHAP 瀑布图。',
  });
  skippedCharts.push({
    kind: 'confidence_band',
    reason: lang === 'en'
      ? 'Skipped: no calibrated interval model is available to construct a confidence band.'
      : '已跳过：缺少经校准的区间模型，不伪造置信带。',
  });

  // 1. 任务概况
  const ch1: LocalEngineReportChapter = lang === 'en'
    ? {
        index: 1,
        key: 'overview',
        title: 'Task Overview & Operating Snapshot',
        status: processCode ? 'ok' : 'warning',
        summary: `Task "${taskTitle}" is currently in status "${taskStatus}"${processCode ? ` under process ${processCode}` : ' without an assigned process code'}.`,
        bullets: [
          objective ? `Objective: ${objective}` : 'No explicit task objective recorded yet.',
          `Task Code: ${task.task_code || 'Unassigned'} · Type: ${task.task_type || 'standard'}.`,
          `Created At: ${task.created_at || 'Unknown'}.`,
        ],
        metrics: [
          { label: 'Task ID', value: String(task.id), status: 'ok' },
          { label: 'Status', value: taskStatus, status: 'ok' },
          { label: 'Process', value: processCode || 'Unset', status: processCode ? 'ok' : 'warning' },
        ],
      }
    : {
        index: 1,
        key: 'overview',
        title: '任务概况与工况快照',
        status: processCode ? 'ok' : 'warning',
        summary: `任务「${taskTitle}」当前处于「${taskStatus}」阶段${processCode ? `，归属工艺 ${processCode}` : '，尚未绑定所属工艺'}。`,
        bullets: [
          objective ? `任务目标：${objective}` : '尚未填写明确的分析目标，建议补充期望指标或问题现象。',
          `任务编码：${task.task_code || '未分配'} · 任务类型：${task.task_type || '常规分析'}。`,
          `创建时间：${task.created_at || '未知'}。`,
        ],
        metrics: [
          { label: '任务 ID', value: String(task.id), status: 'ok' },
          { label: '当前状态', value: taskStatus, status: 'ok' },
          { label: '所属工艺', value: processCode || '未设置', status: processCode ? 'ok' : 'warning' },
        ],
      };

  // 2. 数据完备度
  const hasInputs = rawMaterialCount > 0 || metricCount > 0 || summaryBatchCount > 0;
  const ch2Status: LocalEngineReportStatus = dqFlagCount > 0
    ? 'warning'
    : (hasInputs ? 'ok' : 'missing');
  const ch2: LocalEngineReportChapter = lang === 'en'
    ? {
        index: 2,
        key: 'data_readiness',
        title: 'Data Readiness & Gap Diagnosis',
        status: ch2Status,
        summary: hasInputs
          ? `Detected ${rawMaterialCount} raw material record(s), ${metricCount} metric value(s), and ${summaryBatchCount} local summary import batch(es).`
          : 'No structured process parameters or summary-table batches are linked to this task yet.',
        bullets: [
          rawMaterialCount > 0 ? `Raw materials recorded: ${rawMaterialCount}.` : 'Missing raw material composition records (optional if using summary tables).',
          metricCount > 0 ? `Process metric values recorded: ${metricCount}.` : 'Missing structured process metric entries for this task.',
          dqFlagCount > 0 ? `Active data quality flags: ${dqFlagCount} — review before acting.` : 'No active data quality warning flags detected.',
        ],
        metrics: [
          { label: 'Raw Materials', value: String(rawMaterialCount), status: rawMaterialCount > 0 ? 'ok' : 'missing' },
          { label: 'Metric Values', value: String(metricCount), status: metricCount > 0 ? 'ok' : 'missing' },
          { label: 'DQ Flags', value: String(dqFlagCount), status: dqFlagCount > 0 ? 'warning' : 'ok' },
        ],
      }
    : {
        index: 2,
        key: 'data_readiness',
        title: '数据完备度与缺失项诊断',
        status: ch2Status,
        summary: hasInputs
          ? `本地已采集原料记录 ${rawMaterialCount} 条、工艺指标 ${metricCount} 条、可用自由汇总表批次 ${summaryBatchCount} 个。`
          : '当前任务尚未录入结构化工艺参数，也未发现关联的本地汇总表数据。',
        bullets: [
          rawMaterialCount > 0 ? `原料记录已录入 ${rawMaterialCount} 条。` : '暂缺原料配比记录（若直接依赖历史汇总表可忽略）。',
          metricCount > 0 ? `工艺参数指标已录入 ${metricCount} 条。` : '暂缺任务级工艺指标，建议先完成快速填数或一拖即喂。',
          dqFlagCount > 0 ? `检测到 ${dqFlagCount} 条数据质量标记，执行前请先核实异常值。` : '未发现阻塞性数据质量标记。',
        ],
        metrics: [
          { label: '原料记录', value: String(rawMaterialCount), status: rawMaterialCount > 0 ? 'ok' : 'missing' },
          { label: '工艺指标', value: String(metricCount), status: metricCount > 0 ? 'ok' : 'missing' },
          { label: '质量标记', value: String(dqFlagCount), status: dqFlagCount > 0 ? 'warning' : 'ok' },
        ],
      };

  // 3. 工艺红线与安全约束
  const ch3Status: LocalEngineReportStatus = (ruleCount > 0 || limitCount > 0) ? 'ok' : 'warning';
  const ch3: LocalEngineReportChapter = lang === 'en'
    ? {
        index: 3,
        key: 'boundary_safety',
        title: 'Process Boundaries & Safety Checks',
        status: ch3Status,
        summary: (ruleCount > 0 || limitCount > 0)
          ? `Loaded ${ruleCount} enabled constraint rule(s) and ${limitCount} industrial limit(s) locally.`
          : 'No enabled constraint rules or industrial limits were found for this process scope.',
        bullets: [
          ruleCount > 0
            ? `${ruleCount} rule(s) are available for local safety screening.`
            : 'Recommend configuring safety red-line rules before applying operating adjustments.',
          limitCount > 0
            ? `${limitCount} industrial boundary limit(s) are active locally.`
            : 'No quantitative industrial limits configured yet.',
          'Deterministic rule checks do not replace on-site DCS interlocks or safety officer approval.',
        ],
        metrics: [
          { label: 'Active Rules', value: String(ruleCount), status: ruleCount > 0 ? 'ok' : 'warning' },
          { label: 'Active Limits', value: String(limitCount), status: limitCount > 0 ? 'ok' : 'warning' },
        ],
      }
    : {
        index: 3,
        key: 'boundary_safety',
        title: '工艺红线与安全约束核查',
        status: ch3Status,
        summary: (ruleCount > 0 || limitCount > 0)
          ? `本地已加载启用约束规则 ${ruleCount} 条、工业极值边界 ${limitCount} 条。`
          : '当前工艺范围尚未检测到启用的约束规则或工业极值边界。',
        bullets: [
          ruleCount > 0
            ? `已启用 ${ruleCount} 条约束规则，可参与本地安全初筛。`
            : '建议先在「规则与边界」中补充核心安全红线，再执行参数微调。',
          limitCount > 0
            ? `已启用 ${limitCount} 条工业极值边界。`
            : '尚未配置量化上下限，请以现场 SOP 工艺卡片为准。',
          '本地确定性核查不能替代现场 DCS 联锁与安全主管审批。',
        ],
        metrics: [
          { label: '启用规则', value: String(ruleCount), status: ruleCount > 0 ? 'ok' : 'warning' },
          { label: '启用极值', value: String(limitCount), status: limitCount > 0 ? 'ok' : 'warning' },
        ],
      };

  // 4. 历史批次对比
  const hasPeers = peerTasks.length > 0 || summaryBatchCount > 0;
  const ch4: LocalEngineReportChapter = lang === 'en'
    ? {
        index: 4,
        key: 'historical_comparison',
        title: 'Historical Batches & Peer Reference',
        status: hasPeers ? 'ok' : 'missing',
        summary: hasPeers
          ? `Found ${peerTasks.length} peer task(s) and ${summaryBatchCount} local summary batch(es) for reference.`
          : 'No historical peer tasks or summary batches are available locally yet.',
        bullets: hasPeers
          ? [
              ...peerTasks.slice(0, 3).map(p => `Peer #${p.id} ${p.task_code || ''} (${p.task_name || 'Untitled'}) — status: ${p.task_status || 'unknown'}.`),
              summaryBatchCount > 0 ? `${summaryBatchCount} free-format summary table batch(es) available for baseline comparison.` : 'No summary-table batches imported for this process yet.',
            ]
          : ['Import historical summary tables via Smart Drop to unlock baseline comparison.'],
        metrics: [
          { label: 'Peer Tasks', value: String(peerTasks.length), status: peerTasks.length > 0 ? 'ok' : 'missing' },
          { label: 'Summary Batches', value: String(summaryBatchCount), status: summaryBatchCount > 0 ? 'ok' : 'missing' },
        ],
      }
    : {
        index: 4,
        key: 'historical_comparison',
        title: '历史批次与相似工况参考',
        status: hasPeers ? 'ok' : 'missing',
        summary: hasPeers
          ? `检索到同范围参考任务 ${peerTasks.length} 个、本地自由汇总表批次 ${summaryBatchCount} 个。`
          : '本地暂无可对比的历史同类任务或汇总表批次。',
        bullets: hasPeers
          ? [
              ...peerTasks.slice(0, 3).map(p => `参考任务 #${p.id} ${p.task_code || ''}（${p.task_name || '未命名'}）· 状态：${p.task_status || '未知'}。`),
              summaryBatchCount > 0 ? `已沉淀 ${summaryBatchCount} 批自由汇总表，可用于基线对照。` : '当前工艺尚未导入自由历史汇总表。',
            ]
          : ['可通过「一拖即喂」拖入历史汇总表，快速建立基线对照样本。'],
        metrics: [
          { label: '参考任务', value: String(peerTasks.length), status: peerTasks.length > 0 ? 'ok' : 'missing' },
          { label: '汇总批次', value: String(summaryBatchCount), status: summaryBatchCount > 0 ? 'ok' : 'missing' },
        ],
      };

  // 5. 现场动作清单
  const actionsZh: string[] = [];
  const actionsEn: string[] = [];
  if (!processCode) {
    actionsZh.push('为当前任务补充所属工艺编码，以便自动匹配规则与历史基线。');
    actionsEn.push('Assign a process code so rules and historical baselines match automatically.');
  }
  if (!hasInputs) {
    actionsZh.push('在「一拖即喂」导入历史汇总表，或在任务面板补录关键输入工况。');
    actionsEn.push('Import a historical summary table via Smart Drop or enter key operating inputs.');
  }
  if (dqFlagCount > 0) {
    actionsZh.push(`逐项核销 ${dqFlagCount} 条数据质量标记，确认传感器漂移或手工录入误差。`);
    actionsEn.push(`Review and clear the ${dqFlagCount} active data quality flag(s).`);
  }
  if (ruleCount === 0 && limitCount === 0) {
    actionsZh.push('在执行现场调整前，核对纸质/电子 SOP 工艺卡片中的温度、压力安全边界。');
    actionsEn.push('Verify temperature and pressure red lines against your active SOP before any adjustment.');
  }
  actionsZh.push(recCount > 0
    ? `复核已有 ${recCount} 条建议条目，并记录现场执行备注完成闭环。`
    : '记录本次巡检/分析的本地备注，完成无大模型最小闭环留痕。');
  actionsEn.push(recCount > 0
    ? `Review the ${recCount} existing recommendation(s) and save on-site execution notes.`
    : 'Record on-site verification notes to close this offline local loop.');

  const ch5: LocalEngineReportChapter = {
    index: 5,
    key: 'action_checklist',
    title: lang === 'en' ? 'Immediate On-Site Action Checklist' : '可立即执行的现场动作清单',
    status: dqFlagCount > 0 ? 'warning' : 'ok',
    summary: lang === 'en'
      ? `${actionsEn.length} concrete next step(s) prioritized deterministically from current local evidence.`
      : `基于当前本地事实确定性生成 ${actionsZh.length} 项立即可执行的下一步动作。`,
    bullets: lang === 'en' ? actionsEn : actionsZh,
  };

  // 6. 依据来源与局限说明
  const ch6: LocalEngineReportChapter = lang === 'en'
    ? {
        index: 6,
        key: 'provenance_limits',
        title: 'Provenance, Limits & Human Review',
        status: 'ok',
        summary: 'Generated entirely offline by the deterministic local engine. Zero LLM calls and zero outbound network requests were made.',
        bullets: [
          `Local engine version: ${ENGINE_VERSION} · mode: local_deterministic · llmUsed: false.`,
          `Evidence records scanned: ${recCount} recommendation(s), ${snapshotCount} decision snapshot(s), ${auditCount} task audit log(s).`,
          'This report summarizes verified local state only and does not extrapolate causal effects beyond recorded evidence.',
        ],
        metrics: [
          { label: 'LLM Used', value: 'No (Offline)', status: 'ok' },
          { label: 'Snapshots', value: String(snapshotCount), status: 'ok' },
          { label: 'Audit Logs', value: String(auditCount), status: 'ok' },
        ],
      }
    : {
        index: 6,
        key: 'provenance_limits',
        title: '依据来源、计算局限与人工复核提示',
        status: 'ok',
        summary: '本报告完全由本地确定性引擎离线生成，未调用任何大模型，也未发生任何数据外发。',
        bullets: [
          `引擎版本：${ENGINE_VERSION} · 运行模式：local_deterministic · llmUsed：false。`,
          `已扫描本地证据：建议条目 ${recCount} 条、决策快照 ${snapshotCount} 条、任务审计记录 ${auditCount} 条。`,
          '本报告仅陈述本地可核实事实与规则缺口，不对未观测工况做外推因果断言，最终决策须经人工复核。',
        ],
        metrics: [
          { label: '调用大模型', value: '否（离线）', status: 'ok' },
          { label: '决策快照', value: String(snapshotCount), status: 'ok' },
          { label: '审计记录', value: String(auditCount), status: 'ok' },
        ],
      };

  const chapters: LocalEngineReportChapter[] = [ch1, ch2, ch3, ch4, ch5, ch6];
  const overallStatus = chapters.reduce<LocalEngineReportStatus>((acc, ch) => worseStatus(acc, ch.status), 'ok');

  const headline = lang === 'en'
    ? (overallStatus === 'ok'
        ? `Offline report ready for "${taskTitle}" — local data and safety rules are baseline-complete.`
        : `Offline report ready for "${taskTitle}" — review highlighted gaps before field adjustment.`)
    : (overallStatus === 'ok'
        ? `「${taskTitle}」离线本地报告已就绪：基础数据与红线配置满足最小闭环核查。`
        : `「${taskTitle}」离线本地报告已就绪：请先处理标黄/缺失项再执行现场调整。`);

  const disclaimer = lang === 'en'
    ? 'Deterministic offline report (llmUsed: false). Does not replace engineering judgment, SOP limits, or safety interlocks.'
    : '本报告为离线本地确定性输出（llmUsed: false），仅作工程辅助与留痕，不替代现场 SOP、工艺负责人复核与安全联锁。';

  return {
    taskId,
    taskTitle,
    taskStatus,
    processCode,
    generatedAt: new Date().toISOString(),
    engineVersion: ENGINE_VERSION,
    mode: 'local_deterministic',
    llmUsed: false,
    headline,
    overallStatus,
    chapters,
    charts,
    skippedCharts,
    disclaimer,
  };
}
