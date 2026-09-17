/**
 * M5 / M6 装机复验：训练环境指纹（J32）与模型注册闸（J31/J33）在**装机态**是否真的走得通。
 *
 * 必须用真实客户的启动方式：cwd = 安装目录。上一轮从仓库目录启动，子进程继承了
 * 开发机的 cwd，`E:\GitHub\Cogni-G\ml\requirements.txt` 于是"存在"，差点把
 * "指纹取得到"当成结论——比真实环境宽松的取证等于没取证。
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('E:/GitHub/Cogni-G/node_modules/playwright');

const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const INSTALL_DIR = 'C:/Users/Administrator/AppData/Local/Programs/CogniG';
const OUT = 'E:/GitHub/Cogni-G/docs/V6.7/取证/运行产物/m5m6.json';

const rec = {};
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  const app = await _electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: INSTALL_DIR,                       // ← 真实客户的启动方式
    env: { ...process.env, COGNIG_RUNTIME_MODE: 'PRODUCTION' },
  });
  await app.firstWindow();
  try {
    // ── M5：训练环境指纹 ──────────────────────────────────────────────────
    rec.m5 = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const out = { cwd: process.cwd() };
      try {
        const mod = req(p.join(ap, 'dist', 'services', 'training-environment-fingerprint'));
        out.fingerprint = mod.trainingEnvironmentFingerprint();
        out.ok = true;
      } catch (e) {
        out.ok = false;
        out.error = String((e && e.message) || e);
      }
      return out;
    });
    save();

    // ── M6：拿库里真实的训练收据去走注册闸，看它被什么挡住 / 放行 ──────────
    rec.m6 = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const runs = db.prepare(
        "SELECT id, training_run_id, process_code, status, training_metrics_json"
        + " FROM model_training_runs WHERE status='validated' ORDER BY id DESC LIMIT 3").all();
      const summary = runs.map(r => {
        let targets = {};
        try {
          const m = JSON.parse(r.training_metrics_json || '{}');
          for (const [k, v] of Object.entries(m)) {
            if (v && typeof v === 'object' && 'r2' in v) {
              targets[k] = {
                r2: v.r2, skill_score: v.skill_score,
                skill_score_per_fold: v.skill_score_per_fold,
                skill_negative_folds: v.skill_negative_folds,
                validation_mode: v.validation_mode,
                validation_available: v.validation_available,
                validation_groups: v.validation_groups,
                baseline: v.baseline,
                fold_label_std: v.fold_label_std, label_std: v.label_std,
              };
            }
          }
        } catch (e) { targets = { parse_error: String(e) }; }
        return { id: r.id, run: r.training_run_id, pc: r.process_code, targets };
      });
      const out = { runs: summary, registry: null };
      try {
        const reg = req(p.join(ap, 'dist', 'services', 'model-registry-service')).modelRegistryService;
        const latest = runs[0];
        if (latest) {
          try {
            const model = reg.registerCandidate(latest.id, { name: 'M6 复验', userId: null });
            out.registry = { ok: true, modelId: model && model.id };
          } catch (e) {
            out.registry = { ok: false, error: String((e && e.message) || e) };
          }
        }
      } catch (e) { out.registry = { ok: false, loadError: String((e && e.message) || e) }; }
      return out;
    });
    save();
  } catch (e) { rec.error = String((e && e.stack) || e); save(); }
  finally {
    save();
    try { await app.close(); } catch (e) { void e; }
    setTimeout(() => process.exit(rec.error ? 1 : 0), 1500);
  }
})();
