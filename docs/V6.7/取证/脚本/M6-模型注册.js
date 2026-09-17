/** M6 最后一步：用**真实启用用户**走模型注册（上一轮传了 userId:null，被身份校验挡下——那是取证脚本的错，不是产品缺陷）。*/
const fs = require('fs');
const { _electron } = require('E:/GitHub/Cogni-G/node_modules/playwright');
const OUT = 'E:/GitHub/Cogni-G/docs/V6.7/取证/运行产物/m6reg.json';
const rec = {};
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  const app = await _electron.launch({
    executablePath: 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe',
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: 'C:/Users/Administrator/AppData/Local/Programs/CogniG',
    env: { ...process.env, COGNIG_RUNTIME_MODE: 'PRODUCTION' },
  });
  await app.firstWindow();
  try {
    rec.result = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const out = {};
      const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
      out.userCols = cols;
      const user = db.prepare(
        `SELECT id, username FROM users ${cols.includes('is_active') ? 'WHERE is_active=1' : ''} ORDER BY id LIMIT 1`).get();
      out.actor = user;
      const run = db.prepare("SELECT id, training_run_id FROM model_training_runs WHERE status='validated' ORDER BY id DESC LIMIT 1").get();
      out.run = run;
      if (!user || !run) return out;
      const reg = req(p.join(ap, 'dist', 'services', 'model-registry-service')).modelRegistryService;
      try {
        const model = reg.registerCandidate(run.id, { name: user.username, userId: user.id });
        out.registry = { ok: true, modelId: model && model.id, status: model && model.status,
          version: model && model.model_version, evidence: model && model.evidence_sha256 };
      } catch (e) { out.registry = { ok: false, error: String((e && e.message) || e) }; }
      if (out.registry && out.registry.ok) {
        out.registryRow = db.prepare('SELECT id, process_code, status, source_type FROM ml_model_registry ORDER BY id DESC LIMIT 1').get();
        out.registryCount = db.prepare('SELECT COUNT(*) n FROM ml_model_registry').get();
      }
      return out;
    });
    save();
  } catch (e) { rec.error = String((e && e.stack) || e); save(); }
  finally { save(); try { await app.close(); } catch (e) { void e; }
    setTimeout(() => process.exit(rec.error ? 1 : 0), 1500); }
})();
