/**
 * M8 · 把「取证回环」产生的台账实绩标出来（J55）
 *
 * 为什么要做（2026-09-18 负责人点名）：M8 的「已核验标签」是正式建议准入的证据，
 * 而 J53 取证时现场**没有真实化验单**——我把任务自己的历史库实测值装进一个脚本生成的 xlsx，
 * 再走一遍化验通道回填进台账。这些行的**预测那一半是真的**（侧车真产出、带保形区间），
 * 但**实绩那一半是自证**：它来自这条任务自己的数据，不是独立的化验结果。
 * 混在同一张表里、从计数上分不出来，下一个人看到「13/330」就会当成真进度。
 *
 * 本脚本做两件事，**不删数据**：
 *   ① 把指定任务产生的台账行 `data_origin` 标成 `TEST_ROUNDTRIP`；
 *   ② 写一条审计说明为什么标（谁标的、标了哪些、原因）。
 * 服务层的 `NON_EVIDENCE_DATA_ORIGINS` 会把这个来源从资格计数里排除，
 * 并在界面上**另行显示**排除条数（不是悄悄扣掉）。
 *
 * ⚠ 这是**取证数据治理动作**，产品里没有对应入口（台账是追加式的，本就不该给人改）。
 *   因此它直接改活动库，但只动 `data_origin` 一列，且全程留审计。
 *
 * 用法（仓库根目录，应用需关闭）：
 *   node docs/V6.7/取证/脚本/M8-标记取证回环台账.js            # 先看会标哪些（dry-run）
 *   node docs/V6.7/取证/脚本/M8-标记取证回环台账.js --apply    # 真的写
 * 换任务：TASK_CODE=AT-20260918-960F733B（默认就是它）
 */
const fs = require('fs');
const path = require('path');
const Database = require(path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', 'better-sqlite3'));

const DB = path.join(process.env.APPDATA || '', '工智策', 'chemical-decision.db');
const OUT = path.resolve(__dirname, '..', '运行产物', 'm8-mark-test-roundtrip.json');
const TASK_CODE = process.env.TASK_CODE || 'AT-20260918-960F733B';
const APPLY = process.argv.includes('--apply');
/**
 * 两种测试来源分开标，别混成一个：
 *  · `TEST_ROUNDTRIP`：实绩来自任务自身历史库**实测值**，经 xlsx 回环回填——数字是真的，
 *    只是不独立于预测；
 *  · `TEST_MANUAL`：测试期在模型门里**人工敲进去**的预测与实绩（J41 那两条 90→91 / 120→118），
 *    连预测那一半也是编的。
 * 两者都不计入资格证据（服务层 `NON_EVIDENCE_DATA_ORIGINS`），但事后追溯时要分得开。
 */
const ORIGIN = process.env.ORIGIN || 'TEST_ROUNDTRIP';
/** `--manual` 改为标「其余已回填的手工行」（task_id 为空的那些），来源记 TEST_MANUAL。 */
const MANUAL_MODE = process.argv.includes('--manual');

const rec = { startedAt: new Date().toISOString(), db: DB, 任务: TASK_CODE, apply: APPLY };
const save = () => { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(rec, null, 2)); };

try {
  if (!fs.existsSync(DB)) throw new Error('找不到活动库：' + DB);
  // 真正的风险是「应用还开着、和它抢写」，所以判据取**进程在不在**。
  // ⚠ 第一版按「-wal 文件存在」判，太严：正常关闭后 `-wal`/`-shm` 会留下，
  //   只是 `-wal` 被 checkpoint 成 0 字节；据此拒绝会让脚本在干净状态下也跑不了。
  //   非空 `-wal` 才说明有未并入主库的帧，那时才值得警惕。
  const running = require('child_process')
    .execSync('tasklist /FI "IMAGENAME eq CogniG.exe" /NH', { encoding: 'utf8' })
    .includes('CogniG.exe');
  if (running) throw new Error('CogniG.exe 仍在运行；请先关闭应用再执行（避免与它抢写）');
  const walSize = fs.existsSync(DB + '-wal') ? fs.statSync(DB + '-wal').size : 0;
  rec.wal字节 = walSize;
  if (walSize > 0) throw new Error('`-wal` 非空（' + walSize + ' 字节），存在未并入主库的帧；请正常启动并关闭一次应用让它 checkpoint 后再执行');
  const db = new Database(DB, { readonly: !APPLY });
  const task = db.prepare('SELECT id,task_code FROM analysis_tasks WHERE task_code=?').get(TASK_CODE);
  if (!task) throw new Error('任务不存在：' + TASK_CODE);

  const originToUse = MANUAL_MODE ? 'TEST_MANUAL' : ORIGIN;
  rec.来源 = originToUse;
  rec.模式 = MANUAL_MODE ? 'manual：标记人工登记的行（task_id 为空）' : 'roundtrip：标记指定任务产生的行';
  const targets = MANUAL_MODE
    // 人工登记的行没有 task_id（模型门里手敲的那批），按"已回填 + 无任务"认定。
    ? db.prepare(`SELECT id,target_field_code,predicted_value,actual_value,data_origin,created_at
        FROM prediction_observations WHERE task_id IS NULL AND actual_value IS NOT NULL
        ORDER BY created_at,rowid`).all()
    : db.prepare(`SELECT id,target_field_code,predicted_value,actual_value,data_origin,created_at
        FROM prediction_observations WHERE task_id=? ORDER BY created_at,rowid`).all(task.id);
  rec.待标记 = targets.map(r => ({
    id: r.id, 目标: r.target_field_code, 预测: r.predicted_value, 实绩: r.actual_value, 原来源: r.data_origin,
  }));

  // 同时把**其余**已回填的行也列出来，供负责人判断要不要一起标
  // （J41 那两条是人手敲进去的 90/120，同样不是真化验——本脚本按指示不动它们，只报告）。
  rec.其它已回填行 = db.prepare(`SELECT id,task_id,target_field_code,predicted_value,actual_value,data_origin,created_at
    FROM prediction_observations WHERE actual_value IS NOT NULL AND (task_id IS NULL OR task_id<>?)
    ORDER BY created_at`).all(task.id)
    .map(r => ({ id: r.id, task_id: r.task_id, 目标: r.target_field_code, 预测: r.predicted_value, 实绩: r.actual_value, 来源: r.data_origin, 时刻: r.created_at }));

  if (!APPLY) {
    rec.结论 = 'dry-run：没有写库。确认无误后加 --apply 重跑。';
    save();
    console.log('[dry-run] 将标记 ' + targets.length + ' 行为 ' + originToUse + '；另有 '
      + rec.其它已回填行.length + ' 行已回填但不在本次范围（见产物）。未写库。');
  } else {
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      const upd = db.prepare('UPDATE prediction_observations SET data_origin=? WHERE id=?');
      let n = 0;
      for (const r of targets) { n += upd.run(originToUse, r.id).changes; }
      // 审计：为什么标、标了哪些。台账本身不改内容，只改来源标记。
      db.prepare(`INSERT INTO audit_logs (action_code,action_target_type,action_target_id,operator_name,detail_json,created_at)
        VALUES ('PREDICTION_OBSERVATION_ORIGIN_MARKED','analysis_task',?,?,?,?)`)
        .run(task.id, '取证治理（J55）', JSON.stringify({
          data_origin: originToUse, rows: n, task_code: MANUAL_MODE ? '(人工登记行，无任务)' : task.task_code,
          reason: MANUAL_MODE
            ? '测试期在模型门里人工敲入的预测与实绩，非真实业务事件，不计入资格证据'
            : '现场无真实化验单：实绩由任务自身历史库实测值经 xlsx 回环回填，非独立产生，不计入资格证据',
        }), now);
      rec.已标记行数 = n;
    });
    tx();
    rec.标记后分布 = db.prepare('SELECT data_origin, COUNT(*) n FROM prediction_observations GROUP BY data_origin').all();
    rec.结论 = '已标记 ' + rec.已标记行数 + ' 行为 ' + originToUse + '，并写入审计 PREDICTION_OBSERVATION_ORIGIN_MARKED。';
    save();
    console.log(rec.结论);
  }
  db.close();
  save();
  process.exitCode = 0;
} catch (e) {
  rec.error = String((e && e.stack) || e);
  save();
  console.error(rec.error);
  process.exitCode = 1;
}
