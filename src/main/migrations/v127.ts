import type { VersionedMigration } from './types';
import { evidenceDefinitionDelta } from './evidence-definition-delta';

export const migration: VersionedMigration = { ...evidenceDefinitionDelta, version: 127 };
export {
  verifyEvidenceDefinitionDelta as verifyV127EvidenceDefinitions,
  EVIDENCE_DEFINITION_DELTA_REVERSE_SQL as V127_REVERSE_SQL,
} from './evidence-definition-delta';
