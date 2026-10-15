'use strict';
const L = require('./lib');
(async () => {
  L.killApp();
  const { app, win, errors, clicked } = await L.launch();
  try {
    await L.login(win);
    const info = await L.main(app, `
      const db = dist('main','database').getDatabase();
      const profile = db.prepare("SELECT mode FROM system_runtime_profiles WHERE is_active=1").get();
      const tasks = db.prepare("SELECT task_status, COUNT(*) n FROM analysis_tasks GROUP BY task_status").all();
      const providers = dist('services','model-config-service').modelConfigService.listProviders()
        .map(p => ({ id: p.id, type: p.provider_type, enabled: !!p.enabled, is_default: !!p.is_default, has_key: !!p.api_key }));
      const sample = db.prepare("SELECT id, task_status, process_code, forced_routing_policy, outbound_permission FROM analysis_tasks WHERE task_status IN ('ready_for_review','analysis_failed','pending_analysis','draft') ORDER BY id DESC LIMIT 5").all();
      const sandbox = dist('main','sandbox-mode').isSandboxActive();
      return { profile, tasks, providers, sample, sandbox, userData: process.mainModule.require('electron').app.getPath('userData') };`);
    console.log(JSON.stringify({ clicked, info, errors }, null, 1));
  } finally { await app.close().catch(() => {}); L.killApp(); }
})().catch(e => { console.error(e && e.stack); L.killApp(); process.exit(1); });
