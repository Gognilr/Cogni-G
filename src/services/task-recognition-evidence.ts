/** Local recognition receipts are read-only and bound to a concrete observation row of a task. */
import { getDatabase } from '../main/database';
import { industrialQuantityService } from './industrial-quantity-service';

export type RecognitionKind = 'metric' | 'stage' | 'product' | 'raw';

export interface RecognitionTarget {
  kind: RecognitionKind;
  row_id: number;
  field_code: string;
  field_name: string;
  unit: string | null;
}

export type RecognitionBlockReason = 'UNRECOGNIZED_READING' | 'NO_TASK_SCOPE' | 'NO_FIELD' | 'AMBIGUOUS_FIELD'
  | 'MISSING_UNIT' | 'UNIT_MISMATCH' | 'UNVERIFIED_UNIT' | 'LOW_OCR_CONFIDENCE'
  | 'NO_SOURCE_EVIDENCE' | 'CONFLICTING_READINGS';

export interface RecognitionReceipt {
  task_id: number;
  raw_label: string;
  source_text: string;
  value: number | null;
  source_unit: string | null;
  target: RecognitionTarget | null;
  block_reason: RecognitionBlockReason | null;
}

interface RecognitionFieldRow extends RecognitionTarget {
  dictionary_name: string;
  aliases_json: string | null;
}

interface TaskRecognitionScope {
  taskId: number;
  processCode: string | null;
  fields: RecognitionFieldRow[];
}

export interface ExplicitReading {
  label: string;
  value: number;
  unit: string | null;
  text: string;
}

const labelKey = (value: string): string => value.trim().normalize('NFC');
const hasMatchingUnit = (left: string, right: string): boolean => {
  const key = (unit: string): string => {
    const symbol = unit.trim().normalize('NFC').replace(/³/g, '3').replace(/²/g, '2');
    if (['℃', '°C'].includes(symbol)) return 'celsius';
    if (['℉', '°F'].includes(symbol)) return 'fahrenheit';
    return symbol;
  };
  // Do not lowercase every symbol: MPa and mPa are different quantities.
  return key(left) === key(right);
};

/** No numeric prefixes, thousands separators, comma decimals, ranges or compound sentences. */
const READOUT = /^(.{1,160}?)(?:\s*[:：=]\s*|\s+)([+\-−]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*([^,\uFF0C\d.\s+\-−][^\s,\uFF0C]{0,31}))?\s*$/u;

export function parseExplicitRecognitionReading(raw: string): ExplicitReading | null {
  const text = raw.trim();
  if (!text || text.length > 240 || /[\r\n]/.test(text)) return null;
  const found = READOUT.exec(text);
  if (!found) return null;
  const value = Number.parseFloat(found[2].replace('−', '-'));
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(found[2].split(/[eE]/)[0]))) return null;
  const label = labelKey(found[1]);
  if (!label || /[=：:]/.test(label)) return null;
  return { label, value, unit: found[3] || null, text };
}

const FIELD_QUERIES = [
  ["metric", "task_process_metric_values", "field_code", "field_name"],
  ["stage", "task_stage_result_values", "result_code", "result_name"],
  ["product", "task_product_result_values", "field_code", "field_name"],
  ["raw", "task_raw_material_metric_values", "field_code", "field_name"],
] as const;

export function loadTaskRecognitionScope(taskId: number): TaskRecognitionScope {
  const db = getDatabase();
  const task = db.prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(taskId) as { process_code: string | null } | undefined;
  const processCode = task?.process_code?.trim() || null;
  if (!processCode) return { taskId, processCode, fields: [] };
  const fields: RecognitionFieldRow[] = [];
  for (const [kind, table, column, label] of FIELD_QUERIES) {
    // All interpolated identifiers are the fixed list above, not input.
    const rows = db.prepare(
      'SELECT t.id AS row_id, d.field_code, t.' + label + ' AS field_name, t.unit, d.field_name AS dictionary_name, d.aliases_json ' +
      'FROM ' + table + ' t JOIN field_dictionary d ON d.field_code = t.' + column + ' ' +
      'WHERE t.task_id=? AND d.process_code=?'
    ).all(taskId, processCode) as Omit<RecognitionFieldRow, 'kind'>[];
    fields.push(...rows.map(row => ({ ...row, kind })));
  }
  return { taskId, processCode, fields };
}

function aliases(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const decoded: unknown = JSON.parse(raw);
    return Array.isArray(decoded) ? decoded.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch { return []; }
}

export function evidenceForReading(scope: TaskRecognitionScope, reading: ExplicitReading): RecognitionReceipt {
  const receipt: RecognitionReceipt = {
    task_id: scope.taskId, raw_label: reading.label, source_text: reading.text,
    value: reading.value, source_unit: reading.unit, target: null, block_reason: null,
  };
  if (!scope.processCode) return { ...receipt, block_reason: 'NO_TASK_SCOPE' };
  const candidates = scope.fields.filter(field => [
    field.field_code, field.field_name, field.dictionary_name, ...aliases(field.aliases_json),
  ].some(name => typeof name === 'string' && labelKey(name) === labelKey(reading.label)));
  if (!candidates.length) return { ...receipt, block_reason: 'NO_FIELD' };
  if (candidates.length > 1) return { ...receipt, block_reason: 'AMBIGUOUS_FIELD' };
  const { kind, row_id, field_code, field_name, unit } = candidates[0];
  const target: RecognitionTarget = { kind, row_id, field_code, field_name, unit };
  if (!reading.unit || !unit) return { ...receipt, target, block_reason: 'MISSING_UNIT' };
  if (!hasMatchingUnit(reading.unit, unit)) return { ...receipt, target, block_reason: 'UNIT_MISMATCH' };
  // Readings are only copied as entered (no conversion), after validation against registered quantity.
  try { industrialQuantityService.fromField(field_code, reading.value, reading.unit); }
  catch { return { ...receipt, target, block_reason: 'UNVERIFIED_UNIT' }; }
  return { ...receipt, target };
}

export function markConflictingReadings(receipts: RecognitionReceipt[]): void {
  const grouped = new Map<string, RecognitionReceipt[]>();
  for (const item of receipts) {
    if (!item.target) continue;
    const key = item.target.kind + ':' + item.target.row_id;
    const entries = grouped.get(key) || [];
    entries.push(item);
    grouped.set(key, entries);
  }
  for (const entries of grouped.values()) {
    if (entries.length < 2) continue;
    const first = entries[0];
    const conflict = entries.some(item => item.value !== first.value ||
      (item.source_unit && first.source_unit ? !hasMatchingUnit(item.source_unit, first.source_unit) : item.source_unit !== first.source_unit));
    if (conflict) for (const candidate of entries) if (!candidate.block_reason) candidate.block_reason = 'CONFLICTING_READINGS';
  }
}

export function evidenceForExtractedText(
  value: { field_name: string; value: number; unit?: string },
  explicitLines: ExplicitReading[],
  scope: TaskRecognitionScope,
): RecognitionReceipt {
  const source = explicitLines.find(line => labelKey(line.label) === labelKey(value.field_name) && line.value === value.value &&
    (line.unit && value.unit ? hasMatchingUnit(line.unit, value.unit) : !line.unit && !value.unit));
  if (!source) return {
    task_id: scope.taskId, raw_label: value.field_name, source_text: '',
    value: Number.isFinite(value.value) ? value.value : null, source_unit: value.unit || null, target: null,
    block_reason: 'NO_SOURCE_EVIDENCE',
  };
  return evidenceForReading(scope, source);
}
