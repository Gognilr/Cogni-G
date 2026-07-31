/**
 * V6.1 X4 · DXF 解析 worker。
 *
 * `parseDxf` 是**同步**解析：整个文件读进来、逐实体遍历。放在 Electron 主线程上，
 * 一张复杂 P&ID 就能把界面冻住若干秒——期间窗口不重绘、按钮不响应、用户以为死机。
 * 此前的缓解手段只是一道 20MB 文件大小护栏，但"多大算卡"取决于实体数而非字节数：
 * 一个 3MB 却含十万实体的图纸照样卡，而一个 15MB 的简单图纸并不卡。
 * 大小护栏保留（防内存），真正的修复是把同步解析移出主线程。
 *
 * 协议刻意极简：一次请求一个文件，解析完即回。worker 不持有状态，
 * 主线程可以随时 terminate（用户取消/超时），不需要 worker 配合退出——
 * 同步解析中的线程无法响应协作式取消，只能靠终止整个线程。
 */
import { parentPort, workerData } from 'worker_threads';
import { parseDxf } from '../services/dxf-parser';

if (!parentPort) throw new Error('dxf-parse-worker 必须由 worker_threads 启动');

try {
  const filePath = (workerData as { filePath?: unknown })?.filePath;
  if (typeof filePath !== 'string' || !filePath) {
    throw new Error('dxf-parse-worker 缺少 filePath');
  }
  const result = parseDxf(filePath);
  parentPort.postMessage({ ok: true, result });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    error: { message: error instanceof Error ? error.message : String(error) },
  });
}
