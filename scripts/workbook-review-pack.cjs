'use strict';
// Formal packaging only. No key generation, signing, downloading or implicit resource discovery.
const path = require('node:path');
const fs = require('node:fs');
const {
  WORKBOOK_RUNTIME_DIR, WORKBOOK_RELEASE_PIN, RUNTIME_FILES, readReviewPolicy, verifyReviewFiles,
} = require('../dist/services/workbook-review-release');

function withWorkbookReview(config, version, staging) {
  const present = (config.extraResources || []).some(item =>
    String(item?.to || '').replace(/\\/g, '/').split('/').includes(WORKBOOK_RUNTIME_DIR));
  if (present) throw Error('Duplicate workbook runtime');
  if (!WORKBOOK_RELEASE_PIN) {
    if (staging) throw Error('Unapproved workbook runtime');
    return config;
  }
  if (!staging || !path.isAbsolute(staging)) throw Error('Workbook staging not supplied');
  const source = path.resolve(staging);
  const files = ['approval.json', ...RUNTIME_FILES];
  const verify = async dir => {
    const names = fs.readdirSync(dir);
    if (names.length !== files.length || names.some(n => !files.includes(n))) throw Error('Unexpected workbook runtime files');
    const policy = readReviewPolicy(dir, version, WORKBOOK_RELEASE_PIN);
    await verifyReviewFiles(dir, policy);
  };
  const post = hook => async ctx => {
    if (hook) await hook(ctx);
    await verify(path.join(ctx.appOutDir, 'resources', WORKBOOK_RUNTIME_DIR));
  };
  return {
    ...config,
    win: {
      ...config.win,
      // Signed and approved before staging. Re-signing would invalidate the signed payload digests.
      signExts: [...(config.win?.signExts || []), ...files.filter(f => f.endsWith('.exe')).map(f => '!' + path.join(source, f))],
    },
    extraResources: [...(config.extraResources || []), { from: source, to: WORKBOOK_RUNTIME_DIR, filter: files }],
    beforePack: async ctx => {
      if (config.beforePack) await config.beforePack(ctx);
      await verify(source);
    },
    afterPack: post(config.afterPack),
    afterSign: post(config.afterSign),
  };
}
module.exports = { withWorkbookReview };
