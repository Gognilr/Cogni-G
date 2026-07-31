'use strict';

/* V6.1 X4 · DXF 稳定性与交互验收专项（TC61-DXF-016～021）。
 *
 * 被测缺陷（本轮读源码实测确认）：`blueprint:parseDxf` 直接在 **Electron 主线程**
 * 同步调用 `parseDxf(filePath)`。一张复杂 P&ID 就能把界面冻住若干秒——期间窗口
 * 不重绘、按钮不响应、用户以为死机。此前唯一的缓解是一道 20MB 文件大小护栏，
 * 但"多大算卡"取决于**实体数**而非字节数：3MB 含十万实体的图纸照样卡，
 * 15MB 的简单图纸并不卡。大小护栏防的是内存，不是卡顿。
 *
 * 判别力设计：017/018/019 分别锁住超时终止、取消不回填、失败可恢复；
 * 用注入的假 worker 精确控制时序（真 worker 的解析耗时不可控，
 * 拿真文件测超时会变成看运气的假失败）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-x4-'));
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); console.log(`${name} 通过`); }
    catch (e) { failed++; console.error(`${name} 失败: ${e && e.message ? e.message : e}`); }
  };
  try {
    app.setPath('userData', dir);
    const mod = require(path.join(root, 'dist', 'main', 'dxf-parse-worker-service'));

    /** 可编程假 worker：模拟消息、异常、退出与"永不回应"。 */
    class FakeWorker extends EventEmitter {
      constructor(behavior) {
        super();
        this.terminated = false;
        this.behavior = behavior;
        setImmediate(() => {
          if (this.terminated) return;
          if (behavior.kind === 'ok') this.emit('message', { ok: true, result: behavior.result });
          else if (behavior.kind === 'parse_error') this.emit('message', { ok: false, error: { message: behavior.message } });
          else if (behavior.kind === 'throw') this.emit('error', new Error(behavior.message));
          else if (behavior.kind === 'exit') this.emit('exit', behavior.code);
          // kind==='hang' 永不回应，用于测超时/取消
        });
      }
      terminate() { this.terminated = true; return Promise.resolve(0); }
    }

    const svcWith = (behaviorFor, timeoutMs = 50) => {
      const created = [];
      const s = new mod.DxfParseWorkerService({
        timeoutMs,
        workerFactory: (filePath) => {
          const w = new FakeWorker(behaviorFor(filePath, created.length));
          created.push(w);
          return w;
        },
      });
      return { s, created };
    };

    // ── TC61-DXF-016：解析不在主线程——必须经 worker 边界 ────────────────────
    await check('TC61-DXF-016', async () => {
      const graphSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'graph.ts'), 'utf8');
      const handler = graphSrc.slice(graphSrc.indexOf("ipcMain.handle('blueprint:parseDxf'"),
        graphSrc.indexOf("ipcMain.handle('blueprint:parseDxf'") + 4000);
      assert.ok(!/=\s*parseDxf\(/.test(handler),
        '016: parseDxf 不得在 IPC handler 里被直接同步调用（那是主线程冻结的根因）');
      assert.ok(/dxfParseWorkerService\.parse\(/.test(handler),
        '016: 必须改经 worker 服务解析');
      assert.ok(fs.existsSync(path.join(root, 'dist', 'main', 'dxf-parse-worker.js')),
        '016: worker 入口必须随构建产出（否则打包后解析永远启动失败）');
      // worker 服务默认工厂真的指向该 worker 文件（不是只建了个空壳类）
      assert.ok(/dxf-parse-worker\.js/.test(
        fs.readFileSync(path.join(root, 'src', 'main', 'dxf-parse-worker-service.ts'), 'utf8')),
        '016: 默认工厂必须指向真实 worker 入口');
      const { s } = svcWith(() => ({ kind: 'ok', result: { nodes: [], edges: [] } }));
      const r = await s.parse('x.dxf').promise;
      assert.deepStrictEqual(r, { nodes: [], edges: [] }, '016: 正常路径必须原样返回解析结果');
    });

    // ── TC61-DXF-017：超时必须**终止线程**，不是只 reject ────────────────────
    await check('TC61-DXF-017', async () => {
      const { s, created } = svcWith(() => ({ kind: 'hang' }), 30);
      let err = null;
      try { await s.parse('slow.dxf').promise; } catch (e) { err = e; }
      assert.ok(err && err.code === 'DXF_PARSE_TIMEOUT', `017: 超时必须以专用错误码拒绝（实际 ${err && err.code}）`);
      assert.strictEqual(created.length, 1);
      assert.strictEqual(created[0].terminated, true,
        '017: 必须真的终止线程——同步解析不响应协作式取消，只 reject 会留下继续吃 CPU 的僵尸线程');
      assert.match(err.message, /精简图纸/, '017: 错误必须是人语并给出下一步');
    });

    // ── TC61-DXF-018：取消是真取消，且被取消的结果绝不回填 ───────────────────
    await check('TC61-DXF-018', async () => {
      const { s, created } = svcWith(() => ({ kind: 'hang' }), 5000);
      const job = s.parse('big.dxf');
      job.cancel();
      let err = null;
      try { await job.promise; } catch (e) { err = e; }
      assert.ok(err && err.code === 'DXF_PARSE_CANCELLED', `018: 取消必须以专用错误码拒绝（实际 ${err && err.code}）`);
      assert.strictEqual(created[0].terminated, true, '018: 取消必须终止线程');
      // 取消后迟到的结果必须被丢弃：promise 已 settle，不得变成成功。
      created[0].emit('message', { ok: true, result: { nodes: [{ temp_id: 'n1' }], edges: [] } });
      let second = null;
      try { await job.promise; } catch (e) { second = e; }
      assert.ok(second && second.code === 'DXF_PARSE_CANCELLED',
        '018: 取消后到达的解析结果绝不能回填——否则用户取消后画布会被上一张图的候选覆盖');
      // 取消不得污染下一次解析
      const s2 = svcWith(() => ({ kind: 'ok', result: { nodes: [{ temp_id: 'n2' }], edges: [] } }));
      const r = await s2.s.parse('next.dxf').promise;
      assert.strictEqual(r.nodes[0].temp_id, 'n2', '018: 上一次取消不得影响下一次解析');
    });

    // ── TC61-DXF-019：失败可恢复——坏文件不得让功能此后不可用 ─────────────────
    await check('TC61-DXF-019', async () => {
      let round = 0;
      const s = new mod.DxfParseWorkerService({
        timeoutMs: 200,
        workerFactory: () => {
          round++;
          if (round === 1) return new FakeWorker({ kind: 'parse_error', message: '实体表损坏' });
          if (round === 2) return new FakeWorker({ kind: 'throw', message: '线程崩溃' });
          if (round === 3) return new FakeWorker({ kind: 'exit', code: 3 });
          return new FakeWorker({ kind: 'ok', result: { nodes: [{ temp_id: 'ok' }], edges: [] } });
        },
      });
      const codes = [];
      for (let i = 0; i < 3; i++) {
        try { await s.parse('bad.dxf').promise; } catch (e) { codes.push(e.code); }
      }
      assert.deepStrictEqual(codes, ['DXF_PARSE_FAILED', 'DXF_WORKER_ERROR', 'DXF_WORKER_EXIT'],
        `019: 三类失败必须各有专用错误码（实际 ${JSON.stringify(codes)}）`);
      const r = await s.parse('good.dxf').promise;
      assert.strictEqual(r.nodes[0].temp_id, 'ok',
        '019: 连续三次失败后必须仍能正常解析——一次坏文件不得让导入功能此后不可用');
    });

    // ── TC61-DXF-020：重复提交——同一句柄并发解析互不串扰 ────────────────────
    await check('TC61-DXF-020', async () => {
      const results = ['A', 'B'];
      let n = 0;
      const s = new mod.DxfParseWorkerService({
        timeoutMs: 500,
        workerFactory: () => new FakeWorker({ kind: 'ok', result: { nodes: [{ temp_id: results[n++] }], edges: [] } }),
      });
      const j1 = s.parse('same.dxf');
      const j2 = s.parse('same.dxf');
      const [r1, r2] = await Promise.all([j1.promise, j2.promise]);
      assert.strictEqual(r1.nodes[0].temp_id, 'A', '020: 第一次提交拿第一份结果');
      assert.strictEqual(r2.nodes[0].temp_id, 'B', '020: 第二次提交拿第二份结果，不得互相覆盖');
      // 取消其中一个不得影响另一个
      const j3 = s.parse('same.dxf');
      const j4 = s.parse('same.dxf');
      j3.cancel();
      let e3 = null;
      try { await j3.promise; } catch (e) { e3 = e; }
      assert.strictEqual(e3.code, 'DXF_PARSE_CANCELLED');
      const r4 = await j4.promise;
      assert.ok(r4 && r4.nodes, '020: 取消一个并发任务不得连坐另一个');
    });

    // ── TC61-DXF-021：超大文件仍被大小护栏挡在解析之前 ───────────────────────
    await check('TC61-DXF-021', async () => {
      const graphSrc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'graph.ts'), 'utf8');
      const idx = graphSrc.indexOf("ipcMain.handle('blueprint:parseDxf'");
      const handler = graphSrc.slice(idx, idx + 4000);
      const guardPos = handler.indexOf('DXF_TOO_LARGE');
      const parsePos = handler.indexOf('dxfParseWorkerService.parse(');
      assert.ok(guardPos > 0 && parsePos > guardPos,
        '021: 大小护栏必须仍在解析之前（护栏防的是内存，worker 防的是卡顿，两者都要）');
      assert.ok(/MAX_DXF_MB\s*=\s*20/.test(handler), '021: 大小上限必须仍然存在且明确');
    });

    // ── TC61-DXF-022：候选预览不破坏原画布 ────────────────────────────────────
    // 分两条腿，都必须成立：
    //  ① **库不被动**——用真 worker 解析一份真 DXF（不是假 worker），前后图谱表计数必须一致；
    //  ② **未保存编辑不被吞**——渲染层进入预览前会 `clearCells()` 清空画布，
    //     若此时存在未保存的位置/改名变更，清空 + 取消时的重载会把它们静默毁掉。
    //     因此"先落库或先取消"的前置守卫必须**位于渲染之前**，取消必须重载真实图谱。
    await check('TC61-DXF-022', async () => {
      // ①：真 worker + 真 DXF + 真迁移库
      const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-x4-db-'));
      const database = require(path.join(root, 'dist', 'main', 'database'));
      database.initDatabase(path.join(dbDir, 'x4-preview.db'));
      const db = database.getDatabase();
      db.prepare("INSERT INTO process_defs (process_code, process_name) VALUES ('X4-PC','X4 预览工艺')").run();
      db.prepare(`INSERT INTO cp_graph_nodes (node_id, display_name, node_type, process_code, x, y)
        VALUES ('x4-existing','既有反应器','reactor','X4-PC',1,2)`).run();
      const before = {
        nodes: db.prepare('SELECT COUNT(*) n FROM cp_graph_nodes').get().n,
        edges: db.prepare('SELECT COUNT(*) n FROM cp_graph_edges').get().n,
      };
      assert.ok(before.nodes >= 1, '022: 前置：画布上必须已有既有节点，否则"不破坏原画布"无从谈起');

      const g = (code, value) => `${code}\n${value}\n`;
      const dxfPath = path.join(dir, 'x4-preview.dxf');
      fs.writeFileSync(dxfPath,
        g(0, 'SECTION') + g(2, 'ENTITIES')
        + g(0, 'INSERT') + g(8, '0') + g(2, 'PUMP') + g(10, '10.0') + g(20, '20.0') + g(30, '0.0')
        + g(0, 'INSERT') + g(8, '0') + g(2, 'TANK') + g(10, '60.0') + g(20, '20.0') + g(30, '0.0')
        + g(0, 'ENDSEC') + g(0, 'EOF'), 'utf8');

      const realSvc = new mod.DxfParseWorkerService({ timeoutMs: 20_000 });
      const parsed = await realSvc.parse(dxfPath).promise;
      assert.ok(parsed && parsed.nodes.length === 2, '022: 真 worker 必须解析出候选节点（否则本用例无判别力）');
      const after = {
        nodes: db.prepare('SELECT COUNT(*) n FROM cp_graph_nodes').get().n,
        edges: db.prepare('SELECT COUNT(*) n FROM cp_graph_edges').get().n,
      };
      assert.deepStrictEqual(after, before, '022: 预览解析不得写入任何图谱节点或边');
      database.closeDatabase();
      try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch { /* 忽略 */ }

      // ②：渲染层守卫顺序
      const pg = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
      const importStart = pg.indexOf('window.pgImportDxf');
      assert.ok(importStart > 0, '022: 必须存在 DXF 导入入口');
      const importBody = pg.slice(importStart, pg.indexOf('function _pgRenderDxfCandidates'));
      // 判据必须精确到**那个条件本身**：只找 `_pgPendingChanges` 这个词是不够的，
      // 守卫后面的"保存成功再继续"分支里也有它，改坏守卫条件照样能蒙混过关。
      const guardPos = importBody.indexOf('if (Object.keys(_pgPendingChanges).length > 0) {');
      const renderPos = importBody.indexOf('_pgRenderDxfCandidates(');
      assert.ok(guardPos > 0, '022: 进入预览前必须以未保存变更数为条件设守卫');
      assert.ok(renderPos > guardPos,
        '022: 未保存变更守卫必须位于候选渲染之前——渲染会 clearCells()，顺序反了就会静默毁掉用户编辑');
      assert.ok(importBody.slice(guardPos, renderPos).includes('return;'),
        '022: 守卫命中后必须直接返回，不能提示完继续往下走进预览');
      assert(/未保存的图谱变更/.test(importBody), '022: 守卫必须给人话提示，而不是静默返回');

      const renderStart = pg.indexOf('function _pgRenderDxfCandidates');
      const renderBody = pg.slice(renderStart, pg.indexOf('/** DXF 候选数据（模块级'));
      assert(/_pgGraph\.clearCells\(\)/.test(renderBody), '022: 预览确实会清空画布（本用例的前提）');
      assert(!/window\.api\.(graph|blueprint)\.(save|update|commit|create|delete)/.test(renderBody),
        '022: 预览渲染不得调用任何写接口');

      const cancelStart = pg.indexOf('window.pgDxfCancelImport');
      const cancelBody = pg.slice(cancelStart, cancelStart + 1200);
      assert(/_pgLoadAndRender\(\)/.test(cancelBody), '022: 取消预览必须重新加载真实图谱，把原画布还回去');
    });

    if (failed === 0) {
      console.log('\nV6.1 X4 专项全部通过（TC61-DXF-016～022）');
      process.exitCode = 0;
    } else {
      console.error(`\nV6.1 X4 专项失败 ${failed} 项`);
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('V6.1 X4 专项异常:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode);
  }
});
