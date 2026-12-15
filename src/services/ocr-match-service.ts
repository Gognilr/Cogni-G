/**
 * OCR preview: only exact task-bound observations with an explicit, verified same unit may be applied.
 * Confidence is recognition quality, not proof of the mapped field.
 */
import {
  evidenceForReading, loadTaskRecognitionScope, markConflictingReadings,
  parseExplicitRecognitionReading, type RecognitionReceipt,
} from './task-recognition-evidence';

export interface OcrBlock {
  text: string;
  box: number[][];
  confidence: number;
}

export interface OcrCandidate extends RecognitionReceipt {
  confidence: number | null;
}

export function matchOcrBlocks(blocks: OcrBlock[], taskId: number): OcrCandidate[] {
  const scope = loadTaskRecognitionScope(taskId);
  // A truncated tail could hide a contradictory reading for the first row.
  if (blocks.length > 1000) throw new RangeError('OCR_PREVIEW_TOO_LARGE');
  const items = blocks.map((block): OcrCandidate => {
    const confidence = Number.isFinite(block.confidence) && block.confidence >= 0 && block.confidence <= 1 ? block.confidence : null;
    const source = typeof block.text === 'string' ? block.text.trim() : '';
    const reading = parseExplicitRecognitionReading(source);
    if (!reading) return {
      task_id: taskId, raw_label: '', source_text: source.slice(0, 240), value: null,
      source_unit: null, target: null, block_reason: 'UNRECOGNIZED_READING', confidence,
    };
    const evidence = evidenceForReading(scope, reading);
    if (!evidence.block_reason && (confidence === null || confidence < 0.85)) evidence.block_reason = 'LOW_OCR_CONFIDENCE';
    return { ...evidence, confidence };
  });
  markConflictingReadings(items);
  return items;
}
