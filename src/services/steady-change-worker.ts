import { parentPort, workerData } from 'worker_threads';
import { steadyChangeTimesByField } from './steady-state-detector';

if (!parentPort) throw new Error('稳态变点检测需要在工作线程运行');
parentPort.postMessage(steadyChangeTimesByField(workerData));
