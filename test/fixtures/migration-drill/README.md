# Migration Drill Fixtures

V5.2 M4 does not commit binary `.db` fixtures. `scripts/migration-drill.js` generates minimal SQLite fixtures at runtime:

- `clean-v1.db`: v1 baseline shape, then migrates to the current `LATEST_MIGRATION_VERSION`.
- `missing-index-v2.db`: v2 shape without `idx_node_metrics_field`; v3 must create the unique index.
- `duplicate-field-code-v2.db`: v2 shape with duplicated `cp_graph_node_metrics.field_code`; v3 must degrade without blocking and write the pending marker.
- `dry-run-v2.db`: used to verify `getMigrationPlan()` does not mutate `user_version`.

To inspect generated databases manually:

```powershell
npm run build
electron scripts/migration-drill.js --out=test/fixtures/migration-drill/generated --keep
```
