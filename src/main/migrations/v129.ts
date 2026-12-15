import type { VersionedMigration } from './types';
import { localKnowledgeOrigin } from './local-knowledge-origin';
export {
  verifyLocalKnowledgeOrigin as verifyV129TaskReference,
  LOCAL_KNOWLEDGE_ORIGIN_REVERSE_SQL as V129_REVERSE_SQL,
} from './local-knowledge-origin';

// No historical note is copied or opted in during an upgrade.
export const migration: VersionedMigration = { ...localKnowledgeOrigin, version: 129 };
