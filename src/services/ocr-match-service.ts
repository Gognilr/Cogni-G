/**
 * P0-B2 OCR 录入匹配服务
 *
 * 把 PaddleOCR 返回的原始文本块，按 field_dictionary 的字段名/别名进行模糊匹配，
 * 输出"候选填充项"供用户确认。
 *
 * 匹配策略：
 *   1. 文本块按正则提取"名称 : 数值 单位"三元组
 *   2. 名称字段与 field_name / aliases_json 做 Levenshtein 编辑距离 ≤ 1 匹配
 *   3. 置信度 < 0.85 的识别结果标记为 low_confidence，前端默认不勾选
 */

import { getDatabase } from '../main/database';

export interface OcrBlock {
  text: string;
  box: number[][];
  confidence: number;
}

export interface OcrCandidate {
  field_code: string;
  field_name: string;
  extracted_value: number;
  raw_text: string;
  confidence: number;   // OCR 原始置信度
  low_confidence: boolean;  // true = confidence < 0.85，前端默认不勾选
}

// 匹配"名称 : 数值 单位"结构的正则（容忍中英文冒号/等号/空格变体）
// 例："入口温度: 382.5 ℃" / "出口压力=0.12MPa" / "密度：1.08g/cm³"
const VALUE_PATTERN = /(.+?)[\s:：=]+(-?\d+\.?\d*(?:[eE][+-]?\d+)?)\s*[a-zA-Z℃°%㎏\/²-³μ]*/u;

/**
 * 计算两个字符串的 Levenshtein 编辑距离（仅用于短字段名，性能可接受）
 */
function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

interface FieldEntry {
  field_code: string;
  field_name: string;
  aliases: string[];
}

/**
 * 加载 field_dictionary 中的字段名/别名（不含 data_source 数据，仅元数据）
 */
function loadFieldEntries(): FieldEntry[] {
  const db = getDatabase();
  const rows = db.prepare(
    `SELECT field_code, field_name, aliases_json FROM field_dictionary WHERE field_name IS NOT NULL`
  ).all() as Array<{ field_code: string; field_name: string; aliases_json: string | null }>;
  return rows.map(r => ({
    field_code: r.field_code,
    field_name: r.field_name,
    aliases: r.aliases_json ? (JSON.parse(r.aliases_json) as string[]) : [],
  }));
}

/**
 * 匹配一个"名称"字符串到最近的字段（编辑距离 ≤ 1）
 * 返回 null 表示未找到合适字段
 */
function matchFieldName(
  extracted: string,
  fields: FieldEntry[]
): FieldEntry | null {
  const query = extracted.trim();
  let best: FieldEntry | null = null;
  let bestDist = 2;  // 门限：距离 > 1 不采纳
  for (const f of fields) {
    const candidates = [f.field_name, ...f.aliases];
    for (const cand of candidates) {
      const dist = levenshtein(query, cand);
      if (dist < bestDist) {
        bestDist = dist;
        best = f;
      }
      if (bestDist === 0) break;  // 完全匹配，提前退出
    }
    if (bestDist === 0) break;
  }
  return best;
}

/**
 * 主入口：把 OCR 文本块列表匹配为候选填充项
 * @param blocks PaddleOCR 返回的文本块（{text, box, confidence}[]）
 * @returns 候选填充项列表（去重，一个 field_code 只保留置信度最高的）
 */
export function matchOcrBlocks(blocks: OcrBlock[]): OcrCandidate[] {
  const fields = loadFieldEntries();
  const seen = new Map<string, OcrCandidate>();  // field_code → best candidate

  for (const block of blocks) {
    const m = VALUE_PATTERN.exec(block.text);
    if (!m) continue;
    const extractedName = m[1].trim();
    const extractedValue = parseFloat(m[2]);
    if (!isFinite(extractedValue)) continue;

    const field = matchFieldName(extractedName, fields);
    if (!field) continue;

    const existing = seen.get(field.field_code);
    if (existing && existing.confidence >= block.confidence) continue;  // 保留更高置信度

    seen.set(field.field_code, {
      field_code: field.field_code,
      field_name: field.field_name,
      extracted_value: extractedValue,
      raw_text: block.text.trim(),
      confidence: block.confidence,
      low_confidence: block.confidence < 0.85,
    });
  }

  return Array.from(seen.values()).sort((a, b) => b.confidence - a.confidence);
}
