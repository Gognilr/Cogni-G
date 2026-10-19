# S3-3 / S5-3 UI test fixture receipts (2026-10-19)

Both original red logs are retained alongside the final green logs and actual process exit files. The red runs are evidence of stale static fixtures, not current product regressions.

## S3-3: controlled laboratory preview write entry

Original run: 6 passed / 1 failed, exit 1 (`s3-red.log`, `s3-red.exit`). The stale assertion rejected `dg.labDoWriteHistorian`; after excluding it, the companion `dg.labDoWriteTaskModal` was likewise rejected even though both buttons appear only in the lab parse preview when mapped field values exist. The updated gate keeps other retired actions absent, checks both preview write actions remain, and checks the main-process token and process-scope guards. Final run: 7 passed / 0 failed, exit 0 (`s3-green.log`, `s3-green.exit`). Node syntax check exit 0 (`s3-node-check.exit`).

## S5-3: packaged design-gallery direct navigation

Original run: 29 passed / 1 failed, exit 1 (`s5-red.log`, `s5-red.exit`). The fixture searched for obsolete `function switchPage(pageId) {` and therefore did not extract the live function. The test anchor now matches `function switchPage(pageId, opts) {`; no product code changed. Final run: 30 passed / 0 failed, exit 0 (`s5-green.log`, `s5-green.exit`).

## Read-only guard review

`src/main/ipc/lab-report.ts` still calls `requireImportToken(params.capabilityToken)` before write and `assertProcessScope(ctx.currentUser(), params.process_code)` in the write handler. The helper verifies `historian.import` with a reusable capability. `src/renderer/app.js` still defines gallery availability only when `_appPackaged === false`; `switchPage` checks that predicate before proceeding and returns to the dashboard in packaged mode. The S5-3 change updates only the test-fixture signature, so it does not weaken the packaged restriction.

## SHA256

- S3-3 original red: `88C9D65FE528B0DB2284BEC7EB50C737D54D13C53FCEEFC0AEBDA92914F047FB`
- S3-3 final green: `F8C17C52A62D37C66162246426CC118CFF6837ED7B75CAB86B7DA72749CB3F78`
- S5-3 original red: `7BB65BBFD817A8B5A343A1016F8E79F46C8BE991853F136EE7F0A59368D62A67`
- S5-3 final green: `75F8542FE2F1B58A94BCC293C37091D7E8EC50F2D5B71CA4985156D0B2FB0238`

`sha256-manifest.json` records hashes for all copied logs, exit files, and this README. Every copied log and exit file was compared against its scratch source and matched. These receipts cover only the two focused tests, not the full quality chain.