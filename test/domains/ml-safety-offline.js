'use strict';

/**
 * V6.3 Q1：ML fail-closed、模型目录单一事实源与离线能力守卫测试域（SP101/SP102/SQ6）。
 */
async function runMlSafetyOffline({
  R, path, fs, db, dbMod, taskRepo, graphRepo, mlBridge, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ══ SP101 P1-01 安全门上收至 mlBridge（2026-07-19）══
  // 此前 P1-01 只由各调用方自行实现，bridge 不把关：process_code 为空时
  // processCodeForTask 返回 undefined → JSON 省略该键 → ml/server.py:117 静默回退默认
  // 工艺 needle_coke，拿针状焦模型给别的工艺预测且零报错。现改为 bridge 层 fail-closed。
  // ⚠ 本段**不需要 ml_server 在线**——门在健康检查与任何网络调用之前触发，这正是它的价值：
  //   拦截发生在最早点，不消耗 ML 资源，也不依赖 ML 可用性。
  section('SP101 P1-01 安全门（mlBridge 层 fail-closed，防静默落默认工艺）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!mlBridge || !zdb) {
      for (let _i = 0; _i < 4; _i++) skip('SP101 依赖缺失');
    } else {
      const mk = (pc) => {
        const code = 'SP101_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
        return Number(zdb.prepare(
          `INSERT INTO analysis_tasks (task_code, task_name, task_type, task_status, creator_name, target_summary, process_code)
           VALUES (?,?,'test','draft','sp101','sp101',?)`
        ).run(code, code, pc).lastInsertRowid);
      };
      const idNull = mk(null);
      const idBlank = mk('   ');
      const idOk = mk('needle_coke');

      await t('SP101-1 predict：process_code 为 NULL → 抛 [P1-01] 且错误含方法名', async () => {
        let msg = '';
        try { await mlBridge.predict({ task_id: idNull, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(msg.includes('[P1-01]'), `应抛 P1-01，实际：${msg.slice(0, 120) || '(未抛错)'}`);
        assert(msg.includes('predict'), '错误信息必须点名是哪条链路被拦（便于定位）');
      });

      await t('SP101-2 predictEphemeral：同样受门约束（What-if/反事实链路不得绕过）', async () => {
        let msg = '';
        try { await mlBridge.predictEphemeral({ task_id: idNull, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(msg.includes('[P1-01]'), `应抛 P1-01，实际：${msg.slice(0, 120) || '(未抛错)'}`);
        assert(msg.includes('predictEphemeral'), '错误信息必须点名 predictEphemeral');
      });

      await t('SP101-3 空白串 process_code 亦被拦（不得只判 NULL）', async () => {
        let msg = '';
        try { await mlBridge.predict({ task_id: idBlank, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(msg.includes('[P1-01]'), `"   " 应视同未落定工艺，实际：${msg.slice(0, 120) || '(未抛错)'}`);
      });

      // 对照组：防止门写成恒抛（那样测试也会全绿，但功能全废）
      await t('SP101-4 对照：有 process_code 的任务不得被本门拦（防恒抛假绿）', async () => {
        let msg = '';
        try { await mlBridge.predict({ task_id: idOk, context_json: {} }); }
        catch (e) { msg = e.message || ''; }
        assert(!msg.includes('[P1-01]'), `有 process_code 却被 P1-01 拦 = 误伤：${msg.slice(0, 120)}`);
      });

      try { zdb.prepare('DELETE FROM ml_prediction_results WHERE task_id IN (?,?,?)').run(idNull, idBlank, idOk); } catch (_) {}
      try { zdb.prepare('DELETE FROM analysis_tasks WHERE id IN (?,?,?)').run(idNull, idBlank, idOk); } catch (_) {}
    }
  }

  // ── SP102 ML 模型目录单一事实源 ────────────────────────────────────────────
  // 背景：打包核查发现同一目录曾有四种解法——electron-builder 投放 resources/ml_models、
  // bootstrap 拷到 userData/ml/models、bootstrap+backup-service 各自读 resources/ml/models
  // （从不存在）、ml_server.exe 冻结后读 _internal/models。结果：随包模型永不加载、
  // 训练写进安装目录、.mlbak 恢复必失败。全部症状都是静默的，所以必须由测试钉死。
  section('SP102 ML 模型目录单一事实源（防四路发散复发）');
  {
    const fsx = require('fs');
    const pathx = require('path');
    const repoRoot = R;
    let mlPaths = null;
    try { mlPaths = require(pathx.join(repoRoot, 'dist/main/ml-paths')); } catch (_) {}

    if (!mlPaths) {
      for (let _i = 0; _i < 4; _i++) skip('SP102 dist/main/ml-paths 未构建');
    } else {
      await t('SP102-1 bootstrap 再导出与唯一入口同源（不得各持一份实现）', async () => {
        const boot = require(pathx.join(repoRoot, 'dist/main/bootstrap'));
        assert(typeof boot.getMlModelsDir === 'function', 'bootstrap 必须再导出 getMlModelsDir');
        assert(boot.getMlModelsDir() === mlPaths.getMlModelsDir(),
          `bootstrap=${boot.getMlModelsDir()} 与 ml-paths=${mlPaths.getMlModelsDir()} 不一致`);
      });

      await t('SP102-2 开发态解析 = 仓库 ml/models（须与 common.py 默认值一致）', async () => {
        // 若此处漂了，TS 侧与 Python 侧就会一个写、一个读两个目录，且不报错。
        assert(pathx.resolve(mlPaths.getMlModelsDir()) === pathx.resolve(repoRoot, 'ml/models'),
          `开发态应解析到仓库 ml/models，实际 ${mlPaths.getMlModelsDir()}`);
      });

      await t('SP102-3 全 src 不得再出现 resourcesPath 系的 ml models 路径', async () => {
        // 这是 bug 本体：resources/ml/models 打包后从不存在，读它永远静默落空。
        const walk = (d, acc) => {
          for (const e of fsx.readdirSync(d, { withFileTypes: true })) {
            const p = pathx.join(d, e.name);
            if (e.isDirectory()) walk(p, acc);
            else if (e.name.endsWith('.ts')) acc.push(p);
          }
          return acc;
        };
        const bad = [];
        for (const f of walk(pathx.join(repoRoot, 'src'), [])) {
          if (f.endsWith('ml-paths.ts')) continue; // 唯一入口，其注释中会提到这些历史路径
          const txt = fsx.readFileSync(f, 'utf8');
          txt.split('\n').forEach((line, i) => {
            if (/^\s*(\/\/|\*)/.test(line)) return; // 注释豁免仅限行首注释，不豁免代码
            if (/resourcesPath[^\n]*['"]ml['"]\s*,\s*['"]models['"]/.test(line)
              || /resourcesPath[^\n]*ml[\\/]models/.test(line)) {
              bad.push(`${pathx.relative(repoRoot, f)}:${i + 1} ${line.trim().slice(0, 90)}`);
            }
          });
        }
        assert(bad.length === 0, `发现 resourcesPath 系 ml models 路径（打包后不存在）：\n  ${bad.join('\n  ')}`);
      });

      await t('SP102-4 ml_server 启动时必须注入 ML_MODEL_DIR，且尊重外部覆盖', async () => {
        // 不注入 → 冻结包回退 _internal/models；硬覆盖 → M5 在线回归会污染生产模型。
        const src = fsx.readFileSync(pathx.join(repoRoot, 'src/main/bootstrap.ts'), 'utf8');
        assert(/ML_MODEL_DIR:/.test(src), 'spawn ml_server 的 env 必须注入 ML_MODEL_DIR');
        assert(/process\.env\.ML_MODEL_DIR\s*\|\|\s*''\)\.trim\(\)\s*\|\|\s*getMlModelsDir\(\)/.test(src),
          'ML_MODEL_DIR 必须写成「外部已设则沿用，否则取 getMlModelsDir()」');
      });
    }
  }

  // ── SQ6 单机离线守卫（TC-RUNTIME-004 / TC-SAFE-001 自动化） ──────────────
  section('SQ6 单机离线守卫（工业系统网络能力零存在）');
  {
    const fsx = require('fs');
    const osx = require('os');
    const pathx = require('path');
    const cp = require('child_process');
    const repoRoot = R;
    const guardPath = pathx.join(repoRoot, 'scripts', 'offline-guard.js');

    function runGuard(extraScanDir) {
      const env = { ...process.env };
      if (extraScanDir) env.COGNIG_OFFLINE_GUARD_EXTRA_SCAN_DIR = extraScanDir;
      const r = cp.spawnSync(process.execPath, [guardPath], {
        cwd: repoRoot,
        encoding: 'utf8',
        env,
      });
      return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
    }

    await t('SQ6-1 干净基线放行（当前 src/ + 依赖不得命中违规）', async () => {
      const r = runGuard();
      assert(r.status === 0, `offline-guard 在干净基线上应 exit 0，实际 ${r.status}\n${r.stderr}${r.stdout}`);
      assert(r.stdout.includes('通过'), 'offline-guard 通过时应输出"通过"提示');
    });

    await t('SQ6-2 变异注入：工业网络客户端 import 必须被拦截（防守卫本体失效/被绕过）', async () => {
      const mutationRoot = process.env.COGNIG_VERIFY_TEMP_DIR || osx.tmpdir();
      const mutationDir = fsx.mkdtempSync(pathx.join(mutationRoot, 'sq6-mutation-'));
      const tmpFile = pathx.join(mutationDir, '__sq6_mutation_test.ts');
      fsx.writeFileSync(tmpFile, "import { ModbusClient } from 'modbus-serial';\nconst x = 'connect to SCADA server';\n", 'utf8');
      let r;
      try {
        r = runGuard(mutationDir);
      } finally {
        try { fsx.rmSync(mutationDir, { recursive: true, force: true }); } catch (_) {}
      }
      assert(r.status !== 0, '注入 modbus-serial 导入后 offline-guard 必须非零退出');
      assert(/modbus-serial/.test(r.stderr), '违规报告必须点名命中的模块名');
    });

    await t('SQ6-2b 变异注入：工业专名 × 网络语境（规则 C）两侧都要守住', async () => {
      // 规则 C 靠「工业专名 + 网络语境共现」抓在线连接，只有 SQ6-2 的 import 黑名单反例
      // 守不住它。V6.7 J50 收尾时把「接入」收紧为不匹配产品页面名「数据接入」，
      // 这条反例把放宽的两侧都钉住：真连接仍必须红，那一句文件导入文案必须绿。
      const mutationRoot = process.env.COGNIG_VERIFY_TEMP_DIR || osx.tmpdir();
      const dir = fsx.mkdtempSync(pathx.join(mutationRoot, 'sq6-rulec-'));
      let hit, miss;
      try {
        fsx.writeFileSync(pathx.join(dir, '__rulec_positive.ts'),
          "const msg = '接入 SCADA 实时点位';\n", 'utf8');
        hit = runGuard(dir);
        fsx.rmSync(pathx.join(dir, '__rulec_positive.ts'));
        fsx.writeFileSync(pathx.join(dir, '__rulec_negative.ts'),
          "const msg = '化验数据由「数据接入 → 导入流水线」导入 LIMS 化验文件产生。';\n", 'utf8');
        miss = runGuard(dir);
      } finally {
        try { fsx.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
      }
      assert(hit.status !== 0,
        '「接入 SCADA」必须被规则 C 拦下——收紧「接入」不得把真的在线接入一起放过');
      assert(/SCADA/.test(hit.stderr), '违规报告必须带上命中的原文');
      assert(miss.status === 0,
        '「数据接入 → 导入流水线」导入 LIMS 文件是产品页面名 + 文件导入，说的正是不连接，不得误报'
        + `\n${miss.stderr}${miss.stdout}`);
    });

    await t('SQ6-3 npm run verify 必须挂了 offline-guard（防新增依赖绕过检测）', async () => {
      const pkg = JSON.parse(fsx.readFileSync(pathx.join(repoRoot, 'package.json'), 'utf8'));
      const verifyChain = `${pkg.scripts && pkg.scripts.verify || ''} ${pkg.scripts && pkg.scripts['verify:body'] || ''}`;
      assert(verifyChain.includes('scripts/offline-guard.js'),
        'package.json 的 verify 脚本必须包含 offline-guard.js 调用');
      assert(pkg.scripts['offline:guard'] === 'node scripts/offline-guard.js', '应保留独立的 offline:guard 入口方便单跑');
    });
  }

}

module.exports = { run: runMlSafetyOffline };
