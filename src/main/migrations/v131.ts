import type { VersionedMigration } from './types';
import { upScaleupMorrisRuns } from '../../services/scaleup-deduction-morris-schema';
export {
  verifyScaleupMorrisRuns as verifyV131MorrisRuns,
  SCALEUP_MORRIS_RUNS_REVERSE_SQL as V131_REVERSE_SQL,
} from '../../services/scaleup-deduction-morris-schema';

// A historical one-dimensional sweep is not a Morris sensitivity run.
export const migration: VersionedMigration = {
  version: 131,
  label: 'V7.0 W4-5：按任务和独立运行封存放大推演敏感度',
  statements: [],
  run: upScaleupMorrisRuns,
};
