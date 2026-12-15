'use strict';
// Dedicated Electron entrypoint. Uses the identical ACL + real migration/lineage
// setup as C1, then executes lock D before running that suite's existing checks.
process.env.COGNI_SYNTHETIC_W51 = '1';
require('./v62-c1-snapshot');
