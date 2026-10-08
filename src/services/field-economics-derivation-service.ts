/**
 * V5.1 G3 · 边际经济系数自动推导（拆掉 A4/A6/A7 最大数据门槛）
 *
 * 目标：把「手填 field_economics 系数」这道最高数据门槛，改为 ML 敏感度 × 价格自动推导。
 *   取该工艺最近任务的六层包，对每个可扰动输入字段做 ±5% 扰动 → predictEphemeral 预测产品目标
 *   → 用「激活账套产品单价」把产品产出变化折成金额 → Δ金额/Δ字段 = 边际系数估计，落 field_economics。
 *
 * ML 契约（§0-E，不可违反，见记忆「ML 特征命名必须匹配字段字典」）：
 *   - 扰动只改嵌套 layer3...metrics[].actual_value（复用 scaleup makePredictMeans 同款覆盖范式），
 *     绝不改扁平数组（那会「静默空转」）；键 = 真实 field_code（小写蛇形）。
 *   - predictEphemeral 不落库；ML 离线 → 优雅降级 available:false，绝不崩、绝不臆造系数。
 *
 * 安全红线：
 *   - 产品单价属 C 级机密，仅本地读取参与金额折算（复用 economicCalcService.calcWithOverrides，
 *     它已内建单位换算/缺价降级），绝不进外发链路。
 *   - **绝不覆盖 note 非 'auto:' 前缀的人工/专家行**——专家修正优先级最高。仅新增行或改写既有
 *     'auto:ml@…' 自动行。全部写入包在单事务内。
 *   - 限流：可扰动字段 ≤ MAX_FIELDS(20)，总 ML 调用 ≤ MAX_CALLS(80)（1 基线 + 每字段 2 次 ±5%）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { processRepository } from '../repositories/process-repository';
import { taskContextBuilder } from './task-context-builder';
import { economicCalcService } from './economic-calc-service';

const MAX_FIELDS = 20;      // 可扰动字段上限
const MAX_CALLS = 80;       // 总 ML 调用上限（硬闸）
const PERTURB = 0.05;       // ±5% 相对扰动

export interface DerivedCoefficient {
  field_code: string;
  field_name: string | null;
  coefficient: number;      // 元/单位变化，写入 field_economics.value
  currency: string;
  written: boolean;         // 是否实际落库
  note: string;             // 'auto:ml@YYYY-MM-DD'
  skip_reason?: string;     // 未落库原因：manual_protected / non_finite / zero_base / no_effect
}

export interface DeriveFieldEconomicsResult {
  available: boolean;               // ML 在线且推导成功（false = ML 离线/无任务/无产品定价，非崩溃）
  process_code: string;
  task_id: number | null;           // 用于推导的任务
  book_id: number | null;           // 激活账套
  currency: string;
  product_fields: string[];         // 参与定价的产品目标字段（既是模型输出又有账套价）
  model_calls: number;              // 实际 ML 调用数
  derived: DerivedCoefficient[];
  skipped_manual: string[];         // 因人工/专家行被保护而跳过的 field_code
  warnings: string[];
}

interface EconRow { field_code: string; value: number }

export class FieldEconomicsDerivationService {

  /**
   * 人工/专家行保护判定（安全不变量，单测锁定）：
   *   既有行存在且 note 不以 'auto:' 前缀开头（含 null / 空串 / 任意人工备注）→ 受保护，
   *   自动推导**绝不覆盖**；仅无行或既有为 'auto:ml@…' 自动行才可改写。
   * @param existingNote 库中既有行的 note（无行传 null）
   */
  static isManualProtected(existingNote: string | null): boolean {
    if (existingNote === null) return false;      // 无既有行 → 可新增，不算人工
    return !existingNote.startsWith('auto:');      // 非 auto 前缀 = 人工/专家 → 保护
  }

  /**
   * 对某工艺自动推导字段边际经济系数并落 field_economics。
   * 任一前置缺失（工艺空/无任务/无产品定价/ML 离线）→ 返回 available:false + warnings，不抛错。
   */
  async deriveFieldEconomics(processCode: string): Promise<DeriveFieldEconomicsResult> {
    const warnings: string[] = [];
    const code = (processCode || '').trim();
    const empty = (): DeriveFieldEconomicsResult => ({
      available: false, process_code: code, task_id: null, book_id: null,
      currency: 'CNY', product_fields: [], model_calls: 0, derived: [], skipped_manual: [], warnings,
    });

    // P1 安全门：process_code 为空绝不调 ML、绝不落默认工艺
    if (!code) { warnings.push('未指定工艺，系数推导已阻断（不调用 ML）'); return empty(); }

    const db = getDatabase();

    // 1. 激活账套（无账套无从定价 → 降级）
    const book = db.prepare('SELECT id, currency FROM econ_price_books WHERE is_active = 1 LIMIT 1')
      .get() as { id: number; currency: string } | undefined;
    if (!book) { warnings.push('未激活价格账套，无法折算金额，系数推导已跳过'); return empty(); }
    const currency = book.currency || 'CNY';

    // 2. 产品目标字段（link_role='output'）——既要有账套价才谈得上定价
    const productFields = (db.prepare(`
      SELECT DISTINCT l.field_code
        FROM econ_field_links l
        JOIN econ_prices p ON p.item_code = l.item_code AND p.book_id = ?
       WHERE l.link_role = 'output'
    `).all(book.id) as Array<{ field_code: string }>).map(r => r.field_code);
    if (productFields.length === 0) {
      warnings.push('激活账套无已定价的产品条目（link_role=output），无法折算收益，系数推导已跳过');
      return { ...empty(), book_id: book.id, currency };
    }

    // 3. 该工艺最近「已归档且数据完整」任务 → 六层包（H5 口径修正）。
    //    严格对齐 ML 训练取样口径（ml.ts 训练用 task_status='archived' AND is_archived=0）：
    //    模型是在这批任务上训练的，扰动基线必须取自同一分布，绝不从 draft/未完成任务推导
    //    （草稿六层多为空/零点，扰动会落空并产出垃圾系数）。is_archived=0 保证明细仍在主库可读。
    const taskRow = db.prepare(
      `SELECT id FROM analysis_tasks
        WHERE process_code = ?
          AND task_status = 'archived'
          AND (is_archived IS NULL OR is_archived = 0)
          AND task_type <> 'scale_up_deduction'
        ORDER BY id DESC LIMIT 1`
    ).get(code) as { id: number } | undefined;
    if (!taskRow) {
      warnings.push(`工艺 ${code} 无「已归档且数据完整」的任务，无法推导（仅从归档任务取扰动基线，与模型训练口径一致）`);
      return { ...empty(), book_id: book.id, currency };
    }
    const taskDetail = processRepository.getTaskDetail(taskRow.id);
    if (!taskDetail) { warnings.push(`任务 #${taskRow.id} 详情读取失败`); return { ...empty(), book_id: book.id, currency }; }
    const baseCtx = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;

    // 4. 可扰动输入字段 = 六层包 layer3 内的数值字段（模型消费的工况点），排除产品目标本身
    const productSet = new Set(productFields);
    let inputFields = this.collectLayer3NumericFields(baseCtx)
      .filter(({ field_code }) => !productSet.has(field_code));
    if (inputFields.length === 0) {
      warnings.push('六层包内无可扰动的数值输入字段，系数推导已跳过');
      return { ...empty(), book_id: book.id, currency };
    }
    // 4b. 与模型可消费 feature 集对齐（H5）：只扰动 model_meta.feature_cols 里真实存在的字段。
    //     非 feature 字段扰动必得 no_effect（模型根本不看它），白白吃掉 ≤80 调用预算，且是历史
    //     「特征命名错位」事故的复发面。model_meta 不可读（未训练/打包差异）→ 不裁剪、优雅降级。
    const modelFeatures = FieldEconomicsDerivationService.readModelFeatureCols(code);
    if (modelFeatures && modelFeatures.size > 0) {
      const aligned = inputFields.filter(({ field_code }) => modelFeatures.has(field_code));
      if (aligned.length === 0) {
        warnings.push('六层包字段与模型可消费 feature 集无交集（疑似特征命名错位/未按真实 field_code 训练），系数推导已跳过');
        return { ...empty(), book_id: book.id, currency, product_fields: productFields };
      }
      if (aligned.length < inputFields.length) {
        warnings.push(`已按模型 feature 集对齐：${inputFields.length} 个候选字段中 ${aligned.length} 个为模型可消费特征，其余跳过（避免无效扰动占用 ML 预算）`);
      }
      inputFields = aligned;
    }
    let fields = inputFields;
    if (fields.length > MAX_FIELDS) {
      warnings.push(`可扰动字段 ${fields.length} 个，超上限 ${MAX_FIELDS}，仅推导前 ${MAX_FIELDS} 个`);
      fields = fields.slice(0, MAX_FIELDS);
    }

    // 5. 基线预测（1 次调用）——ML 离线在此优雅降级
    let calls = 0;
    // GX-9：折收益用的经济核算若存在缺价/单位无法换算的产品条目，收入只反映"已定价部分"，
    //   派生系数系统性低估。此前 calcWithOverrides 的 warnings/missing_inputs 被整包丢弃、note
    //   只写 auto:ml@日期 无任何缺口痕迹。此处捕获部分定价信号，上抛 warning 且给系数 note 加后缀。
    let partialPricingDetected = false;
    const predictRevenue = async (overrides: Record<string, number>): Promise<number | null> => {
      const ctx = JSON.parse(JSON.stringify(baseCtx)) as Record<string, unknown>;
      this.applyContextOverrides(ctx, overrides);
      const out = await mlBridgeService.predictEphemeral({ task_id: taskRow.id, context_json: ctx });
      calls++;
      const predicted = this.parsePredictedProducts(out.prediction_json, productSet);
      if (Object.keys(predicted).length === 0) return null;
      // 复用经济核算的定价+单位换算：把预测的产品产出作为 override 折成产品收入（C 级仅本地）
      const calc = economicCalcService.calcWithOverrides(taskRow.id, predicted, book.id);
      if (calc.missing_inputs.some((mi) => /^(price:|unit:)/.test(mi.code))) partialPricingDetected = true;
      return calc.product_revenue;
    };

    try {
      const baseRev = await predictRevenue({});   // 基线（不覆盖）
      if (baseRev === null) {
        warnings.push('基线预测未返回任何产品目标（模型未训练/目标不含产品字段），系数推导已跳过');
        return { ...empty(), book_id: book.id, currency, product_fields: productFields, model_calls: calls };
      }
    } catch (e) {
      warnings.push(`ML 服务不可用：${(e as Error).message}`);
      return { ...empty(), book_id: book.id, currency, product_fields: productFields, model_calls: calls };
    }

    if (partialPricingDetected) {
      warnings.push('部分产品条目缺价或单位无法换算：折算收入仅覆盖已定价部分，派生系数可能系统性低估（系数 note 已标 partial-pricing，建议补齐定价后重推）');
    }

    // 6. 逐字段 ±5% 中心差分 → 系数 = Δ产品收入 / Δ字段
    const derived: DerivedCoefficient[] = [];
    const today = new Date().toISOString().slice(0, 10);
    const note = partialPricingDetected ? `auto:ml@${today} partial-pricing` : `auto:ml@${today}`;
    const nameStmt = db.prepare('SELECT field_name FROM field_dictionary WHERE field_code = ?');

    for (const { field_code, value } of fields) {
      if (calls + 2 > MAX_CALLS) { warnings.push(`已达 ML 调用上限 ${MAX_CALLS}，其余字段未推导`); break; }
      const nameRow = nameStmt.get(field_code) as { field_name: string | null } | undefined;
      const fieldName = nameRow ? (nameRow.field_name || null) : null;
      const base: DerivedCoefficient = {
        field_code, field_name: fieldName, coefficient: 0, currency, written: false, note,
      };
      if (!isFinite(value) || value === 0) { base.skip_reason = 'zero_base'; derived.push(base); continue; }

      const hi = value * (1 + PERTURB);
      const lo = value * (1 - PERTURB);
      let revHi: number | null, revLo: number | null;
      try {
        revHi = await predictRevenue({ [field_code]: hi });
        revLo = await predictRevenue({ [field_code]: lo });
      } catch (e) {
        warnings.push(`字段 ${field_code} 扰动预测失败：${(e as Error).message}`);
        base.skip_reason = 'non_finite'; derived.push(base); break; // ML 中途失活 → 停止后续
      }
      if (revHi === null || revLo === null) { base.skip_reason = 'non_finite'; derived.push(base); continue; }

      const coeff = Math.round(((revHi - revLo) / (hi - lo)) * 1e6) / 1e6;
      base.coefficient = coeff;
      if (!isFinite(coeff)) { base.skip_reason = 'non_finite'; derived.push(base); continue; }
      if (coeff === 0) { base.skip_reason = 'no_effect'; derived.push(base); continue; }
      derived.push(base);
    }

    // 7. 落库（单事务）——绝不覆盖 note 非 'auto:' 前缀的人工/专家行
    const skippedManual: string[] = [];
    const existNoteStmt = db.prepare('SELECT note FROM field_economics WHERE field_code = ?');
    const upsertStmt = db.prepare(`
      INSERT INTO field_economics (field_code, coeff_type, value, currency, note, updated_at)
           VALUES (?, 'per_unit_change', ?, ?, ?, datetime('now'))
      ON CONFLICT(field_code) DO UPDATE SET
           coeff_type = 'per_unit_change', value = excluded.value,
           currency = excluded.currency, note = excluded.note, updated_at = excluded.updated_at
    `);
    const writable = derived.filter(d => !d.skip_reason);
    const tx = db.transaction(() => {
      for (const d of writable) {
        const exist = existNoteStmt.get(d.field_code) as { note: string | null } | undefined;
        // 无行 → null；有行但 note 为 null/'' → 视为空串（人工留白，仍受保护）
        const existingNote = exist ? (exist.note ?? '') : null;
        if (FieldEconomicsDerivationService.isManualProtected(existingNote)) {
          d.written = false; d.skip_reason = 'manual_protected'; skippedManual.push(d.field_code); continue;
        }
        upsertStmt.run(d.field_code, d.coefficient, currency, note);
        d.written = true;
      }
    });
    tx();

    return {
      available: true,
      process_code: code,
      task_id: taskRow.id,
      book_id: book.id,
      currency,
      product_fields: productFields,
      model_calls: calls,
      derived,
      skipped_manual: skippedManual,
      warnings,
    };
  }

  /**
   * 读取某工艺已训练模型的可消费 feature 集（model_meta.json 的 feature_cols）。
   * 数据源 = ml/models/<process_code>/model_meta.json（与 health.ts 模型对齐体检同源）。
   * 不引 electron/bootstrap（避免把主进程依赖图拉进服务、且测试为纯 node）：
   *   首选 process.env.ML_MODEL_DIR —— 由 bootstrap 在启动时按 getMlModelsDir() 落定
   *   （打包态 = userData/ml/models）。这是打包态唯一正确的来源。
   * ⚠ 历史坑：此处曾只有 resourcesPath/ml/models 与 dist 上两级两个候选，打包后**都不存在**
   *   （前者从未被投放，后者落在 asar 内），readModelFeatureCols 恒返回 null → 特征裁剪
   *   被静默跳过。降级路径不报错，所以线上无从察觉，必须保留 env 首选项。
   * 任何读取失败（无目录/无文件/JSON 损坏）→ 返回 null，调用方降级为不裁剪。
   */
  static readModelFeatureCols(processCode: string): Set<string> | null {
    try {
      const candidates: string[] = [];
      const envDir = (process.env.ML_MODEL_DIR || '').trim();
      if (envDir) candidates.push(envDir);
      // 仅保留开发/纯 node 兜底（= ml-paths 的开发态分支）。原先还有一条
      // process.resourcesPath/ml/models —— 打包后从不存在，已删除：留着只会让人
      // 误以为打包态被覆盖了，真正的打包态来源是上面的 ML_MODEL_DIR。
      candidates.push(path.join(__dirname, '..', '..', 'ml', 'models'));
      for (const dir of candidates) {
        const metaPath = path.join(dir, processCode, 'model_meta.json');
        if (!fs.existsSync(metaPath)) continue;
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { feature_cols?: unknown };
        const cols = Array.isArray(meta.feature_cols)
          ? meta.feature_cols.filter((c): c is string => typeof c === 'string')
          : [];
        return cols.length > 0 ? new Set(cols) : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * 收集六层包 layer3 内的数值字段（field_code → actual_value/current_value）。
   * 与 scaleup applyOverrides 同一路径（layer3_process_dynamic[].stages[].units[].metrics[]），
   * 保证「能收集到 = 能扰动到 = 模型能消费到」三者一致，避免扰动落空。
   */
  private collectLayer3NumericFields(ctx: Record<string, unknown>): EconRow[] {
    const out: EconRow[] = [];
    const seen = new Set<string>();
    const layer3 = ctx['layer3_process_dynamic'];
    if (!Array.isArray(layer3)) return out;
    for (const area of layer3 as Array<Record<string, unknown>>) {
      const stages = Array.isArray(area['stages']) ? (area['stages'] as Array<Record<string, unknown>>) : [];
      for (const stage of stages) {
        const units = Array.isArray(stage['units']) ? (stage['units'] as Array<Record<string, unknown>>) : [];
        for (const unit of units) {
          const metrics = Array.isArray(unit['metrics']) ? (unit['metrics'] as Array<Record<string, unknown>>) : [];
          for (const metric of metrics) {
            const fc = metric['field_code'] as string | undefined;
            if (!fc || seen.has(fc)) continue;
            const raw = metric['actual_value'] ?? metric['current_value'];
            const v = parseFloat(String(raw));
            if (isFinite(v)) { out.push({ field_code: fc, value: v }); seen.add(fc); }
          }
        }
      }
    }
    return out;
  }

  /** 嵌套覆盖：只改 layer3...metrics[].actual_value/current_value（§0-E，不碰扁平数组）。 */
  private applyContextOverrides(ctx: Record<string, unknown>, overrides: Record<string, number>): void {
    const layer3 = ctx['layer3_process_dynamic'];
    if (!Array.isArray(layer3)) return;
    for (const area of layer3 as Array<Record<string, unknown>>) {
      const stages = Array.isArray(area['stages']) ? (area['stages'] as Array<Record<string, unknown>>) : [];
      for (const stage of stages) {
        const units = Array.isArray(stage['units']) ? (stage['units'] as Array<Record<string, unknown>>) : [];
        for (const unit of units) {
          const metrics = Array.isArray(unit['metrics']) ? (unit['metrics'] as Array<Record<string, unknown>>) : [];
          for (const metric of metrics) {
            const fc = metric['field_code'] as string | undefined;
            if (fc && Object.prototype.hasOwnProperty.call(overrides, fc)) {
              const v = parseFloat(String(overrides[fc]));
              if (isFinite(v)) { metric['actual_value'] = v; metric['current_value'] = v; }
            }
          }
        }
      }
    }
  }

  /** 解析 predictEphemeral 返回的 predictions[]，只取产品目标字段的 predicted_value。 */
  private parsePredictedProducts(json: string | null, productSet: Set<string>): Record<string, number> {
    const out: Record<string, number> = {};
    if (!json) return out;
    let root: Record<string, unknown>;
    try { root = JSON.parse(json) as Record<string, unknown>; } catch { return out; }
    const list = Array.isArray(root['predictions']) ? (root['predictions'] as Array<Record<string, unknown>>) : [];
    for (const p of list) {
      const fc = p['field_code'] as string | undefined;
      const mean = typeof p['predicted_value'] === 'number' ? (p['predicted_value'] as number) : NaN;
      if (fc && productSet.has(fc) && isFinite(mean)) out[fc] = mean;
    }
    return out;
  }
}

export const fieldEconomicsDerivationService = new FieldEconomicsDerivationService();
