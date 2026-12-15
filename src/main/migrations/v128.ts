import type Database from 'better-sqlite3';
import type { VersionedMigration } from './types';
import {
  upLabVerifierGrants, verifyLabVerifierGrants, LAB_VERIFIER_GRANTS_REVERSE_SQL,
} from './lab-verifier-grants';
import {
  upLabCellReviews, verifyLabCellReviews, LAB_CELL_REVIEWS_REVERSE_SQL,
} from './lab-cell-reviews';

export function verifyV128LabEvidence(db: Database.Database): void {
  verifyLabVerifierGrants(db);
  verifyLabCellReviews(db);
}

// One version, one transaction. Never infer old grants, timestamps or reviews.
export const migration: VersionedMigration = {
  version: 128,
  label: '具名工艺核验授权与独立化验实测凭证',
  statements: [],
  run(db) {
    db.transaction(() => {
      upLabVerifierGrants(db);
      upLabCellReviews(db);
      verifyV128LabEvidence(db);
    })();
  },
};

// Synthetic, disposable rollback copies only. A real recovery restores the pre-upgrade backup.
export const V128_REVERSE_SQL = LAB_CELL_REVIEWS_REVERSE_SQL + '\n' + LAB_VERIFIER_GRANTS_REVERSE_SQL;
