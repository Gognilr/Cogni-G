/** A5：启发式分析统一证据契约。等级描述结果依据，不把排序/筛查伪装成自动结论。 */
export type EvidenceLevel = 'validated' | 'calibrated' | 'heuristic' | 'insufficient';

export interface EvidenceEnvelope {
  evidence_level: EvidenceLevel;
  sample_count: number | null;
  applicability: string;
  human_conclusion_required: true;
}

export function heuristicEvidence(applicability: string, sampleCount: number | null = null): EvidenceEnvelope {
  return { evidence_level: 'heuristic', sample_count: sampleCount, applicability, human_conclusion_required: true };
}

export function insufficientEvidence(applicability: string, sampleCount: number | null = null): EvidenceEnvelope {
  return { evidence_level: 'insufficient', sample_count: sampleCount, applicability, human_conclusion_required: true };
}
