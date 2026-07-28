const { parentPort, workerData } = require('worker_threads');

parentPort.on('message', message => {
  if (workerData && workerData.hang) {
    // 专项测试专用：模拟无法返回的同步 native 查询，由主线程超时回收 worker。
    while (true) { /* intentional */ }
  }
  parentPort.postMessage({
    id: message.id,
    result: { mean: 1, std: 0, min: 1, max: 1, count: 1 },
  });
});
