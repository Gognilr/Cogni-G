# R4 fullscreen refit timing gate receipts (2026-10-19)

## Original full-verify red

The original full verify ended with exit 1 and is retained verbatim in `original-verify.log` with its exit file. R4 reported 800ms fit 67%, 1300ms fit 95%, rAF two frames 1691ms, visible page with focus, window 1440x900 and canvas 1138x900. This is consistent with the fixed 800ms test sample occurring before the actual refit settled. The original log SHA256 is recorded in the manifest.

## Narrow implementation

`test/helpers/pg-fullscreen-refit.js` shares the real canvas/body/detail measurement between the full census and the independent test. It waits at most 5000ms, polls every 50ms, and returns only after two consecutive measurements meet the existing fit >= 0.85 or zoom >= 1.49 condition. It does not change product code or lower the existing threshold. The census retains the fullscreen bounds, detail-height and Escape restore assertions.

## Independent Electron proof

The baseline child launched the real Electron application, signed into a scratch user profile, imported the bundled FCC pack, entered non-edit view, toggled fullscreen, and passed all R4 checks: `baseline.exit` = 0 and `baseline.log` reports fit 0.946.
The mutation child replaced `window._pgRefitSoon` in memory, asserted that the real fullscreen handler invoked the replacement, and then measured the unchanged canvas. It stayed at fit 0.756 through the bounded wait and failed at `Z1_R4_FULLSCREEN_REFIT_REACHES_EXISTING_FIT_THRESHOLD`: `mutation.exit` = 1. The parent validated baseline exit 0, mutation exit 1 plus the named assertion, and exited 0 (`parent.exit`).

## Scope

No product source, `dist`, package scripts, or full census execution was changed/run here. The full census was syntax checked only; its 10-minute gate remains for root-scheduled validation. All copied logs and exit files were SHA256-compared against their scratch sources.