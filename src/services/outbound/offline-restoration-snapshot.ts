import { auditRepository } from '../../repositories/audit-repository';
import type { TaskFieldMapping } from '../../shared/types/audit';
import { captureOutboundIdentityRestoreEntries, type OutboundIdentityRestoreEntry } from './outbound-identity-projection';

export interface OfflineRestorationSnapshot {
  fieldMappings: TaskFieldMapping[];
  identities: OutboundIdentityRestoreEntry[];
}

/** Capture the effective affine coefficients, perturbations and aliases from this export run. */
export function captureOfflineRestorationSnapshot(taskId: number, body: string): OfflineRestorationSnapshot {
  return {
    fieldMappings: auditRepository.listTaskFieldMappings(taskId),
    identities: captureOutboundIdentityRestoreEntries(taskId).filter(entry => body.includes(entry.alias)),
  };
}

export function readOfflineRestorationSnapshot(snapshot: unknown, taskId: number): OfflineRestorationSnapshot {
  const candidate = snapshot as Partial<OfflineRestorationSnapshot> | null;
  if (!candidate || !Array.isArray(candidate.fieldMappings) || !Array.isArray(candidate.identities)
    || candidate.fieldMappings.some(row => !row || row.task_id !== taskId
      || typeof row.original_field_code !== 'string' || typeof row.original_field_name !== 'string'
      || typeof row.strategy_type !== 'string' || typeof row.desensitized_value !== 'string')
    || candidate.identities.some(row => !row || typeof row.alias !== 'string'
      || typeof row.canonical !== 'string' || typeof row.readable !== 'string')) {
    throw new Error('离线导出缺少有效的还原快照');
  }
  return { fieldMappings: candidate.fieldMappings, identities: candidate.identities };
}
