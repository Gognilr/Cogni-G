'use strict';
/**
 * ⚠ 已废弃 —— 不是门，不得作为验证证据（V6.4 P1，2026-08-09）
 *
 * 这个脚本有三个问题，任何一个都足以让它给出假绿：
 *   ①占位符检测失败只打红字，结尾仍无条件 `process.exit(0)`；
 *   ②只测正式渲染路径，预览路径的 `{{similar_cases}}` / `{{few_shot_examples}}`
 *     残留在它眼皮底下活了很久；
 *   ③连的是**真实用户库**（AppData/Roaming/…），不是隔离夹具。
 *
 * 能力已由 `npm run test:v64-p1-prompt-wiring`（TC64-PROMPT-WIRING）完整覆盖并加强：
 * 内存库夹具、占位符双向闭合、正式与预览两条路径各断言一次、真实退出码。
 *
 * 保留原因：本轮删除操作被环境策略拒绝，退役需负责人手动执行 —— 见
 * docs/V6.4/list.md 的 P1 完成记录。在此之前请勿引用本文件的输出。
 *
 * ── 以下为原始内容 ──
 * 验证 Prompt 占位符实际内容
 * 确认 {{similar_cases}} / {{rejection_history}} / {{physical_constraints}} / {{candidate_space}}
 * 在真实任务上被正确替换为有意义的内容
 */
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const ko   = (m,e) => process.stdout.write('  \x1b[31m✗\x1b[0m ' + m + (e?'\n     \x1b[33m↳ '+String(e).slice(0,200)+'\x1b[0m':'')+'\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const head = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
  initializeSeedData();
  const db = dbMod.getDatabase();

  const { processRepository: pr }  = require(path.join(R, 'dist/repositories/process-repository'));
  const { promptRenderingService } = require(path.join(R, 'dist/services/prompt-rendering-service'));

  head('前置：找一个有完整工艺建模的任务');
  // 用最近的验证任务（有炉温/塔压/产品质量数据）
  const task = db.prepare(
    "SELECT id,task_type,task_name FROM analysis_tasks WHERE task_name LIKE '%还原链路验证%' ORDER BY id DESC LIMIT 1"
  ).get() || db.prepare(
    "SELECT id,task_type,task_name FROM analysis_tasks WHERE creator_name='针状焦种子' AND task_status='archived' ORDER BY id DESC LIMIT 1"
  ).get();
  if (!task) { ko('找不到合适任务'); process.exit(1); }
  info(`使用任务 ID=${task.id}，类型=${task.task_type}，名称=${task.task_name}`);

  const detail = pr.getTaskDetail(task.id);
  if (!detail || !detail.task) { ko('getTaskDetail 返回空'); process.exit(1); }
  ok(`TaskDetail 加载成功（${detail.process_metric_values.length} 个工艺参数，${detail.product_result_values.length} 个产品指标）`);

  head('获取活跃 Prompt 模板版本（直接 DB 查询）');
  const tmpl = db.prepare(
    "SELECT * FROM prompt_templates WHERE task_type=? AND enabled=1 ORDER BY is_default DESC LIMIT 1"
  ).get(task.task_type);
  if (!tmpl) { ko('找不到对应模板'); process.exit(1); }
  ok(`活跃模板：${tmpl.template_code} v${tmpl.active_version_no}`);

  const version = db.prepare(
    "SELECT * FROM prompt_template_versions WHERE template_code=? AND version_no=?"
  ).get(tmpl.template_code, tmpl.active_version_no);
  if (!version) { ko('找不到模板版本内容'); process.exit(1); }
  ok(`版本加载成功（data_prompt ${version.data_prompt?.length || 0} 字）`);

  head('调用 renderTemplate 生成渲染后 Prompt');
  let rendered = null;
  try {
    rendered = promptRenderingService.renderTemplate(version, detail);
    ok(`renderTemplate 成功（rendered_text ${rendered.rendered_text.length} 字）`);
  } catch(e) { ko('renderTemplate 失败', e.message); process.exit(1); }

  head('验证 4 个新占位符是否有实质内容');
  const text = rendered.rendered_text;

  // 检测占位符是否被替换（若仍留 {{xxx}} 说明未替换）
  const placeholders = ['{{similar_cases}}','{{rejection_history}}','{{physical_constraints}}','{{candidate_space}}'];
  for (const ph of placeholders) {
    text.includes(ph)
      ? ko(`${ph} 仍在输出中（未被替换！模板渲染逻辑有问题）`)
      : ok(`${ph} 已被替换`);
  }

  // 提取各段实际内容
  const extractSection = (marker1, marker2) => {
    // 找 marker1 后、marker2 前的内容
    const i1 = text.indexOf(marker1);
    if (i1 < 0) return null;
    const start = i1 + marker1.length;
    const i2 = marker2 ? text.indexOf(marker2, start) : text.length;
    return text.slice(start, i2 > 0 ? i2 : text.length).trim();
  };

  head('{{physical_constraints}} 实际内容');
  // 物理安全约束段
  const physContent = extractSection('物理安全约束（强制执行', '相似历史案例参考');
  if (physContent && physContent.length > 30) {
    ok(`物理约束有内容（${physContent.length} 字）`);
    info(physContent.slice(0, 300));
  } else {
    info(`物理约束内容较少（${(physContent||'').length} 字）——可能 industrial_limits 未匹配当前任务字段`);
    // 诊断
    const limitCount = db.prepare("SELECT COUNT(*) c FROM industrial_limits").get().c;
    info(`industrial_limits 总条数: ${limitCount}`);
  }

  head('{{similar_cases}} 实际内容');
  const simContent = extractSection('相似历史案例参考（', '历史驳回教训');
  if (simContent && simContent.length > 30 && !simContent.includes('无相似历史案例')) {
    ok(`相似案例有内容（${simContent.length} 字）`);
    info(simContent.slice(0, 300));
  } else {
    info(`相似案例内容：${(simContent||'无相似历史案例').slice(0,200)}`);
    // 诊断 CBR
    const { taskRepository: tr } = require(path.join(R,'dist/repositories/task-repository'));
    const sim = tr.findSimilarArchivedTasks(task.id, 3);
    info(`CBR 直接调用返回 ${sim.length} 条`);
    if (sim.length === 0) {
      const sameType = db.prepare("SELECT COUNT(*) c FROM analysis_tasks WHERE task_status='archived' AND task_type=? AND id!=?").get(task.task_type, task.id).c;
      info(`同类型归档任务数: ${sameType}（CBR 需有特征向量才能匹配）`);
      const featCount = db.prepare("SELECT COUNT(*) c FROM task_process_metric_values WHERE task_id=?").get(task.id).c;
      info(`当前任务工艺参数数: ${featCount}`);
    }
  }

  head('{{rejection_history}} 实际内容');
  const rejContent = extractSection('历史驳回教训（严禁', '候选调整值安全槽位');
  if (rejContent && rejContent.length > 30 && !rejContent.includes('无历史驳回教训')) {
    ok(`驳回历史有内容（${rejContent.length} 字）`);
    info(rejContent.slice(0, 300));
  } else {
    info(`驳回历史内容：${(rejContent||'无历史驳回教训').slice(0, 200)}`);
    info('（CBR 为空时 Few-shot 也为空，两者强依赖）');
  }

  head('{{candidate_space}} 实际内容');
  const candContent = extractSection('候选调整值安全槽位（推荐', null);
  if (candContent && candContent.length > 30 && !candContent.includes('无')) {
    ok(`候选空间有内容（${candContent.length} 字）`);
    info(candContent.slice(0, 300));
  } else {
    info(`候选空间：${(candContent||'空').slice(0,200)}`);
  }

  head('渲染后 Prompt 完整内容（末尾 600 字，含新段落）');
  info(text.slice(-600).replace(/\n/g, '\n  '));

  head('CBR 缓存状态');
  const cbrCache = db.prepare("SELECT COUNT(*) c FROM task_similarity_cache").get().c;
  info(`task_similarity_cache: ${cbrCache} 条`);
  info('（CBR 有 5 分钟内存缓存，首次调用不走 DB 缓存）');

  db.close();
  process.exit(0);
});
