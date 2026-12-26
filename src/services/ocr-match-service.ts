/**
 * OCR preview: only exact task-bound observations with an explicit, verified same unit may be applied.
 * Confidence is recognition quality, not proof of the mapped field.
 *
 * B2-4 (OPT-10)：在保持单框直匹完全兼容的前提下，基于 OcrBlock 的空间坐标（box/bbox 与行高容差），
 * 按行聚类并将同一表格行内分散在多个独立框中的「字段名/位号框 + 数值框 + 单位框」按从左到右顺序重组候选，
 * 保留全部参与组合的源框坐标与文本证据，且始终保持需人工核准语义（绝不越权自动写库）。
 */
import {
  evidenceForReading,
  findMatchingScopeFields,
  isPlausibleUnitToken,
  labelKey,
  loadTaskRecognitionScope,
  markConflictingReadings,
  parseExplicitRecognitionReading,
  parseRecognitionValueToken,
  type ParsedValueToken,
  type RecognitionReceipt,
  type RecognitionTarget,
  type TaskRecognitionScope,
} from './task-recognition-evidence';

export type OcrBoundingBox =
  | [number, number, number, number]
  | { x: number; y: number; width: number; height: number };

export interface OcrBlock {
  text: string;
  box?: number[][];
  bbox?: OcrBoundingBox;
  confidence: number;
}

export type OcrSourceBoxRole =
  | 'reading'
  | 'label'
  | 'value'
  | 'unit'
  | 'value_unit'
  | 'label_value';

export interface OcrSourceBoxEvidence {
  block_index: number;
  text: string;
  box: number[][];
  bbox: [number, number, number, number] | null;
  confidence: number | null;
  role: OcrSourceBoxRole;
}

export interface OcrCandidate extends RecognitionReceipt {
  confidence: number | null;
  match_mode: 'single_block' | 'row_cluster';
  requires_manual_approval: true;
  row_index: number | null;
  source_boxes: OcrSourceBoxEvidence[];
}

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

interface NormalizedBlock {
  blockIndex: number;
  text: string;
  confidence: number | null;
  box: number[][];
  rect: Rect | null;
}

interface RowCluster {
  rowIndex: number;
  items: NormalizedBlock[];
  avgMinY: number;
  avgMaxY: number;
  avgCenterY: number;
  avgHeight: number;
}

function normalizeConfidence(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : null;
}

function extractRectAndBox(block: OcrBlock): { rect: Rect | null; box: number[][] } {
  // 1. 优先读取显式 bbox（兼容 [x1, y1, x2, y2] 或 { x, y, width, height }）
  if (block.bbox) {
    if (Array.isArray(block.bbox) && block.bbox.length === 4) {
      const [x1, y1, x2, y2] = block.bbox;
      if ([x1, y1, x2, y2].every(n => typeof n === 'number' && Number.isFinite(n))) {
        const minX = Math.min(x1, x2);
        const maxX = Math.max(x1, x2);
        const minY = Math.min(y1, y2);
        const maxY = Math.max(y1, y2);
        const box = Array.isArray(block.box) && block.box.length >= 2
          ? block.box
          : [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
        return {
          rect: {
            minX, minY, maxX, maxY,
            width: Math.max(0, maxX - minX),
            height: Math.max(1, maxY - minY),
            centerX: (minX + maxX) / 2,
            centerY: (minY + maxY) / 2,
          },
          box,
        };
      }
    } else if (typeof block.bbox === 'object') {
      const { x, y, width, height } = block.bbox as { x: number; y: number; width: number; height: number };
      if ([x, y, width, height].every(n => typeof n === 'number' && Number.isFinite(n)) && width >= 0 && height >= 0) {
        const minX = x;
        const maxX = x + width;
        const minY = y;
        const maxY = y + height;
        const box = Array.isArray(block.box) && block.box.length >= 2
          ? block.box
          : [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
        return {
          rect: {
            minX, minY, maxX, maxY,
            width: Math.max(0, maxX - minX),
            height: Math.max(1, maxY - minY),
            centerX: (minX + maxX) / 2,
            centerY: (minY + maxY) / 2,
          },
          box,
        };
      }
    }
  }

  // 2. 常规 PaddleOCR 四点多边形 box: [[x0,y0], [x1,y1], [x2,y2], [x3,y3]]
  if (Array.isArray(block.box) && block.box.length >= 2) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const pt of block.box) {
      if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        xs.push(pt[0]);
        ys.push(pt[1]);
      }
    }
    if (xs.length >= 2 && ys.length >= 2) {
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      return {
        rect: {
          minX, minY, maxX, maxY,
          width: Math.max(0, maxX - minX),
          height: Math.max(1, maxY - minY),
          centerX: (minX + maxX) / 2,
          centerY: (minY + maxY) / 2,
        },
        box: block.box,
      };
    }
  }

  return { rect: null, box: Array.isArray(block.box) ? block.box : [] };
}

function toSourceBoxEvidence(item: NormalizedBlock, role: OcrSourceBoxRole): OcrSourceBoxEvidence {
  return {
    block_index: item.blockIndex,
    text: item.text,
    box: item.box,
    bbox: item.rect ? [item.rect.minX, item.rect.minY, item.rect.maxX, item.rect.maxY] : null,
    confidence: item.confidence,
    role,
  };
}

function combinedConfidence(items: NormalizedBlock[]): number | null {
  let minConf = 1;
  for (const item of items) {
    if (item.confidence === null) return null;
    if (item.confidence < minConf) minConf = item.confidence;
  }
  return minConf;
}

function cleanLabelText(raw: string): string {
  return raw.trim().replace(/\s*[:：=]\s*$/, '').trim();
}

function resolveSingleTarget(scope: TaskRecognitionScope, rawLabel: string): RecognitionTarget | null {
  if (!scope.processCode) return null;
  const matched = findMatchingScopeFields(scope, rawLabel);
  if (matched.length !== 1) return null;
  const { kind, row_id, field_code, field_name, unit } = matched[0];
  return { kind, row_id, field_code, field_name, unit };
}

const RE_SINGLE_BLOCK_SPLIT = /^(.{1,160}?)(?:\s*[:：=]\s*|\s+)([^\r\n]{1,64})$/;

function parseSingleBlockSpecial(raw: string, scope: TaskRecognitionScope): { label: string; token: ParsedValueToken } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240 || /[\r\n]/.test(trimmed)) return null;
  const match = RE_SINGLE_BLOCK_SPLIT.exec(trimmed);
  if (!match) return null;
  const label = cleanLabelText(match[1]);
  if (!label || /[=：:]/.test(label)) return null;
  const token = parseRecognitionValueToken(match[2], scope);
  if (!token || token.kind !== 'non_exact') return null;
  return { label, token };
}

function clusterRows(positioned: NormalizedBlock[]): RowCluster[] {
  const sorted = [...positioned].sort((a, b) => {
    const dy = (a.rect as Rect).centerY - (b.rect as Rect).centerY;
    if (Math.abs(dy) > 1e-6) return dy;
    return (a.rect as Rect).minX - (b.rect as Rect).minX;
  });

  const rows: RowCluster[] = [];
  for (const item of sorted) {
    const rect = item.rect as Rect;
    let bestRow: RowCluster | null = null;
    let bestDist = Infinity;

    for (const row of rows) {
      const overlapY = Math.max(0, Math.min(row.avgMaxY, rect.maxY) - Math.max(row.avgMinY, rect.minY));
      const minH = Math.max(1, Math.min(row.avgHeight, rect.height));
      const maxH = Math.max(1, Math.max(row.avgHeight, rect.height));
      const centerDiff = Math.abs(rect.centerY - row.avgCenterY);
      const sameRow = (overlapY / minH >= 0.4 && centerDiff <= maxH * 0.55) || centerDiff <= minH * 0.42;
      if (sameRow && centerDiff < bestDist) {
        bestRow = row;
        bestDist = centerDiff;
      }
    }

    if (bestRow) {
      const prevCount = bestRow.items.length;
      bestRow.items.push(item);
      const nextCount = bestRow.items.length;
      bestRow.avgMinY = (bestRow.avgMinY * prevCount + rect.minY) / nextCount;
      bestRow.avgMaxY = (bestRow.avgMaxY * prevCount + rect.maxY) / nextCount;
      bestRow.avgCenterY = (bestRow.avgCenterY * prevCount + rect.centerY) / nextCount;
      bestRow.avgHeight = (bestRow.avgHeight * prevCount + rect.height) / nextCount;
    } else {
      rows.push({
        rowIndex: rows.length,
        items: [item],
        avgMinY: rect.minY,
        avgMaxY: rect.maxY,
        avgCenterY: rect.centerY,
        avgHeight: rect.height,
      });
    }
  }

  rows.sort((a, b) => a.avgCenterY - b.avgCenterY);
  rows.forEach((row, idx) => {
    row.rowIndex = idx;
    row.items.sort((a, b) => {
      const dx = (a.rect as Rect).minX - (b.rect as Rect).minX;
      if (Math.abs(dx) > 1e-6) return dx;
      return (a.rect as Rect).centerX - (b.rect as Rect).centerX;
    });
  });

  return rows;
}

/**
 * 跨行列表边界护栏：若其他表格行在 left.maxX 与 right.minX 之间存在严格落入该间隙的独立列单元格，
 * 则说明 left 与 right 并非相邻列（中间存在空白列/另一参数列），禁止跨列错配。
 */
function hasInterveningColumn(
  rowIndex: number,
  left: NormalizedBlock,
  right: NormalizedBlock,
  allRows: RowCluster[],
): boolean {
  if (!left.rect || !right.rect) return false;
  const gapLeft = left.rect.maxX;
  const gapRight = right.rect.minX;
  if (gapRight <= gapLeft) return false;

  for (const row of allRows) {
    if (row.rowIndex === rowIndex) continue;
    for (const other of row.items) {
      if (!other.rect) continue;
      if (other.rect.minX > gapLeft && other.rect.maxX < gapRight) {
        return true;
      }
    }
  }
  return false;
}

function finalizeCandidate(
  receipt: RecognitionReceipt,
  sourceItems: NormalizedBlock[],
  roles: OcrSourceBoxRole[],
  matchMode: 'single_block' | 'row_cluster',
  rowIndex: number | null,
): OcrCandidate {
  const confidence = combinedConfidence(sourceItems);
  const nextReceipt: RecognitionReceipt = {
    ...receipt,
    requires_manual_approval: true,
    review_status: receipt.block_reason ? 'blocked' : 'ready_for_manual_approval',
  };
  if (!nextReceipt.block_reason && (confidence === null || confidence < 0.85)) {
    nextReceipt.block_reason = 'LOW_OCR_CONFIDENCE';
    nextReceipt.review_status = 'blocked';
  }
  return {
    ...nextReceipt,
    confidence,
    match_mode: matchMode,
    requires_manual_approval: true,
    row_index: rowIndex,
    source_boxes: sourceItems.map((item, idx) => toSourceBoxEvidence(item, roles[idx])),
  };
}

function buildNonExactCandidate(
  scope: TaskRecognitionScope,
  rawLabel: string,
  token: ParsedValueToken,
  sourceUnit: string | null,
  sourceItems: NormalizedBlock[],
  roles: OcrSourceBoxRole[],
  matchMode: 'single_block' | 'row_cluster',
  rowIndex: number | null,
): OcrCandidate {
  const sourceText = sourceItems.map(item => item.text).filter(Boolean).join(' ').slice(0, 240);
  const receipt: RecognitionReceipt = {
    task_id: scope.taskId,
    raw_label: rawLabel ? labelKey(rawLabel) : '',
    source_text: sourceText,
    value: null,
    source_unit: sourceUnit,
    target: rawLabel ? resolveSingleTarget(scope, rawLabel) : null,
    block_reason: 'NON_EXACT_VALUE',
    requires_manual_approval: true,
    review_status: 'blocked',
    highlight_anchor: null,
    context_flags: ['non_exact_value'],
    industrial_value: token.industrial,
  };
  return finalizeCandidate(receipt, sourceItems, roles, matchMode, rowIndex);
}

function buildUnrecognizedCandidate(
  taskId: number,
  item: NormalizedBlock,
  rowIndex: number | null,
): OcrCandidate {
  const receipt: RecognitionReceipt = {
    task_id: taskId,
    raw_label: '',
    source_text: item.text.slice(0, 240),
    value: null,
    source_unit: null,
    target: null,
    block_reason: 'UNRECOGNIZED_READING',
    requires_manual_approval: true,
    review_status: 'blocked',
    highlight_anchor: null,
    context_flags: [],
    industrial_value: null,
  };
  return finalizeCandidate(receipt, [item], ['reading'], 'single_block', rowIndex);
}

function evaluateStandaloneBlock(
  scope: TaskRecognitionScope,
  item: NormalizedBlock,
  rowIndex: number | null,
): OcrCandidate {
  const reading = parseExplicitRecognitionReading(item.text);
  if (reading) {
    const evidence = evidenceForReading(scope, reading);
    return finalizeCandidate(evidence, [item], ['reading'], 'single_block', rowIndex);
  }
  const special = parseSingleBlockSpecial(item.text, scope);
  if (special) {
    return buildNonExactCandidate(
      scope, special.label, special.token, special.token.unit, [item], ['reading'], 'single_block', rowIndex,
    );
  }
  const bareToken = parseRecognitionValueToken(item.text, scope);
  if (bareToken && bareToken.kind === 'non_exact') {
    return buildNonExactCandidate(
      scope, '', bareToken, bareToken.unit, [item], ['value'], 'single_block', rowIndex,
    );
  }
  return buildUnrecognizedCandidate(scope.taskId, item, rowIndex);
}

function isStandaloneLabelCandidate(item: NormalizedBlock, scope: TaskRecognitionScope): boolean {
  const cleaned = cleanLabelText(item.text);
  if (!cleaned) return false;
  if (parseExplicitRecognitionReading(item.text)) return false;
  if (parseSingleBlockSpecial(item.text, scope)) return false;
  if (parseRecognitionValueToken(item.text, scope)) return false;
  // 纯标点或纯分隔符不是标签
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return false;
  return true;
}

function assembleRowCandidates(
  row: RowCluster,
  allRows: RowCluster[],
  scope: TaskRecognitionScope,
): OcrCandidate[] {
  const results: OcrCandidate[] = [];
  const items = row.items;
  let i = 0;

  while (i < items.length) {
    const cur = items[i];
    const next = i + 1 < items.length ? items[i + 1] : null;
    const third = i + 2 < items.length ? items[i + 2] : null;
    const fourth = i + 3 < items.length ? items[i + 3] : null;

    // 1. 单框已是显式读数（兼容旧单框直匹；若缺单位且紧邻右框是独立单位，则聚类补齐单位）
    const explicit = parseExplicitRecognitionReading(cur.text);
    if (explicit) {
      if (
        !explicit.unit &&
        next &&
        !hasInterveningColumn(row.rowIndex, cur, next, allRows) &&
        isPlausibleUnitToken(next.text, scope)
      ) {
        const unit = next.text.trim().replace(/％/g, '%');
        const combinedText = `${cur.text} ${next.text}`.slice(0, 240);
        const evidence = evidenceForReading(scope, {
          label: explicit.label,
          value: explicit.value,
          unit,
          text: combinedText,
        });
        results.push(finalizeCandidate(evidence, [cur, next], ['label_value', 'unit'], 'row_cluster', row.rowIndex));
        i += 2;
        continue;
      }
      const evidence = evidenceForReading(scope, explicit);
      results.push(finalizeCandidate(evidence, [cur], ['reading'], 'single_block', row.rowIndex));
      i += 1;
      continue;
    }

    // 2. 单框为 "字段名 + 非精确工业特殊值"（如 "硫含量: <0.01" + 独立单位框 "%"）
    const singleSpecial = parseSingleBlockSpecial(cur.text, scope);
    if (singleSpecial) {
      if (
        !singleSpecial.token.unit &&
        next &&
        !hasInterveningColumn(row.rowIndex, cur, next, allRows) &&
        isPlausibleUnitToken(next.text, scope)
      ) {
        const unit = next.text.trim().replace(/％/g, '%');
        results.push(buildNonExactCandidate(
          scope, singleSpecial.label, singleSpecial.token, unit,
          [cur, next], ['label_value', 'unit'], 'row_cluster', row.rowIndex,
        ));
        i += 2;
        continue;
      }
      results.push(buildNonExactCandidate(
        scope, singleSpecial.label, singleSpecial.token, singleSpecial.token.unit,
        [cur], ['reading'], 'single_block', row.rowIndex,
      ));
      i += 1;
      continue;
    }

    // 3. 分离多框聚类：[字段名/位号框] + [数值框 / 数值+单位框 / 特殊值框] (+ [单位框])
    if (isStandaloneLabelCandidate(cur, scope) && next && !hasInterveningColumn(row.rowIndex, cur, next, allRows)) {
      const curLabel = cleanLabelText(cur.text);

      // 3a. 兼容表格前两列为 [位号框] + [中文名框] + [数值框] (+ [单位框])
      if (
        isStandaloneLabelCandidate(next, scope) &&
        third &&
        !hasInterveningColumn(row.rowIndex, next, third, allRows)
      ) {
        const thirdToken = parseRecognitionValueToken(third.text, scope);
        if (thirdToken) {
          const curMatches = findMatchingScopeFields(scope, curLabel);
          const nextLabel = cleanLabelText(next.text);
          const nextMatches = findMatchingScopeFields(scope, nextLabel);
          const sameSingleField =
            curMatches.length === 1 &&
            nextMatches.length === 1 &&
            curMatches[0].kind === nextMatches[0].kind &&
            curMatches[0].row_id === nextMatches[0].row_id;
          const onlyCurMatches = curMatches.length === 1 && nextMatches.length === 0;

          if (sameSingleField || onlyCurMatches) {
            const chosenLabel = onlyCurMatches ? curLabel : nextLabel;
            const hasUnitFourth =
              thirdToken.unit === null &&
              fourth !== null &&
              !hasInterveningColumn(row.rowIndex, third, fourth, allRows) &&
              isPlausibleUnitToken(fourth.text, scope);
            const usedItems = hasUnitFourth ? [cur, next, third, fourth as NormalizedBlock] : [cur, next, third];
            const valRole: OcrSourceBoxRole = thirdToken.kind === 'value_unit' ? 'value_unit' : 'value';
            const roles: OcrSourceBoxRole[] = hasUnitFourth ? ['label', 'label', valRole, 'unit'] : ['label', 'label', valRole];
            const unit = hasUnitFourth ? (fourth as NormalizedBlock).text.trim().replace(/％/g, '%') : thirdToken.unit;

            if (thirdToken.kind === 'non_exact' || thirdToken.value === null) {
              results.push(buildNonExactCandidate(
                scope, chosenLabel, thirdToken, unit, usedItems, roles, 'row_cluster', row.rowIndex,
              ));
            } else {
              const combinedText = usedItems.map(item => item.text).join(' ').slice(0, 240);
              const evidence = evidenceForReading(scope, {
                label: chosenLabel,
                value: thirdToken.value,
                unit,
                text: combinedText,
              });
              results.push(finalizeCandidate(evidence, usedItems, roles, 'row_cluster', row.rowIndex));
            }
            i += usedItems.length;
            continue;
          }
        }
      }

      // 3b. 标准两框/三框聚类：[字段名框] + [数值框] (+ [单位框])
      const nextToken = parseRecognitionValueToken(next.text, scope);
      if (nextToken) {
        const hasUnitThird =
          nextToken.unit === null &&
          third !== null &&
          !hasInterveningColumn(row.rowIndex, next, third, allRows) &&
          isPlausibleUnitToken(third.text, scope);
        const usedItems = hasUnitThird ? [cur, next, third as NormalizedBlock] : [cur, next];
        const valRole: OcrSourceBoxRole = nextToken.kind === 'value_unit' ? 'value_unit' : 'value';
        const roles: OcrSourceBoxRole[] = hasUnitThird ? ['label', valRole, 'unit'] : ['label', valRole];
        const unit = hasUnitThird ? (third as NormalizedBlock).text.trim().replace(/％/g, '%') : nextToken.unit;

        if (nextToken.kind === 'non_exact' || nextToken.value === null) {
          results.push(buildNonExactCandidate(
            scope, curLabel, nextToken, unit, usedItems, roles, 'row_cluster', row.rowIndex,
          ));
        } else {
          const combinedText = usedItems.map(item => item.text).join(' ').slice(0, 240);
          const evidence = evidenceForReading(scope, {
            label: curLabel,
            value: nextToken.value,
            unit,
            text: combinedText,
          });
          results.push(finalizeCandidate(evidence, usedItems, roles, 'row_cluster', row.rowIndex));
        }
        i += usedItems.length;
        continue;
      }
    }

    // 4. 无法聚类成有效读数的独立框：保留原始证据并返回阻断态
    results.push(evaluateStandaloneBlock(scope, cur, row.rowIndex));
    i += 1;
  }

  return results;
}

export function matchOcrBlocks(blocks: OcrBlock[], taskId: number): OcrCandidate[] {
  const scope = loadTaskRecognitionScope(taskId);
  // A truncated tail could hide a contradictory reading for the first row.
  if (blocks.length > 1000) throw new RangeError('OCR_PREVIEW_TOO_LARGE');

  const normalized: NormalizedBlock[] = blocks.map((block, idx) => {
    const { rect, box } = extractRectAndBox(block);
    return {
      blockIndex: idx,
      text: typeof block.text === 'string' ? block.text.trim() : '',
      confidence: normalizeConfidence(block.confidence),
      box,
      rect,
    };
  });

  const positioned = normalized.filter(item => item.rect !== null);
  const unpositioned = normalized.filter(item => item.rect === null);

  const candidates: OcrCandidate[] = [];
  if (positioned.length > 0) {
    const rows = clusterRows(positioned);
    for (const row of rows) {
      candidates.push(...assembleRowCandidates(row, rows, scope));
    }
  }
  for (const item of unpositioned) {
    candidates.push(evaluateStandaloneBlock(scope, item, null));
  }

  markConflictingReadings(candidates);
  return candidates;
}
