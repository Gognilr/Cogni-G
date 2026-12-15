import type { VersionedMigration } from './types';
import { upLabReceiptSnapshots } from './lab-receipt-snapshots';
export {
  verifyLabReceiptSnapshots as verifyV130LabSnapshots,
  LAB_RECEIPT_SNAPSHOTS_REVERSE_SQL as V130_REVERSE_SQL,
} from './lab-receipt-snapshots';

// No historical evidence is backfilled or upgraded to a stronger attestation.
export const migration: VersionedMigration = {
  version: 130,
  label: 'V7.0 Q209：核验时封存原始时点、工艺窗口与时滞依据',
  statements: [],
  run: upLabReceiptSnapshots,
};
