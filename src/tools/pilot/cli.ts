/**
 * 用法：
 * node dist/tools/pilot/cli.js prepare --plan plan.json --workspace pilot-workspace
 * node dist/tools/pilot/cli.js import --workspace pilot-workspace --batch B001 --input input.json
 * node dist/tools/pilot/cli.js freeze --workspace pilot-workspace --batch B001 --prediction prediction.json
 * node dist/tools/pilot/cli.js unlock --workspace pilot-workspace --batch B001 --result result.json
 * node dist/tools/pilot/cli.js report|verify --workspace pilot-workspace
 */
import * as path from 'path';
import { PilotWorkbench } from './pilot-workbench';

function parseArgs(argv: string[]): { command: string; values: Record<string, string> } {
  const command = argv[0] ?? '';
  const values: Record<string, string> = {};
  for (let index = 1; index < argv.length; index++) {
    const key = argv[index];
    if (!key.startsWith('--')) throw new Error(`未知参数：${key}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`参数${key}缺少值`);
    values[key.slice(2)] = value;
    index++;
  }
  return { command, values };
}
function required(values: Record<string, string>, name: string): string {
  if (!values[name]) throw new Error(`缺少--${name}`);
  return path.resolve(process.cwd(), values[name]);
}
function main(): void {
  const { command, values } = parseArgs(process.argv.slice(2));
  if (command === 'prepare') {
    const workspace = required(values, 'workspace');
    PilotWorkbench.prepare(required(values, 'plan'), workspace);
    console.log(`试点冻结工作区已建立：${workspace}`);
    return;
  }
  const workspace = required(values, 'workspace');
  const workbench = new PilotWorkbench(workspace);
  if (command === 'import') {
    workbench.importBatch(values.batch, required(values, 'input'));
    console.log(`批次${values.batch}已主动导入`);
  } else if (command === 'freeze') {
    workbench.freezePrediction(values.batch, required(values, 'prediction'));
    console.log(`批次${values.batch}预测已冻结`);
  } else if (command === 'unlock') {
    workbench.unlockResult(values.batch, required(values, 'result'));
    console.log(`批次${values.batch}结果已独立解锁、比对并刷新报告`);
  } else if (command === 'report') {
    const output = workbench.writeReport();
    console.log(`报告已生成：${output.markdownPath}`);
  } else if (command === 'verify') {
    workbench.verify();
    console.log('冻结方案、工件哈希与审计链校验通过');
  } else {
    throw new Error('命令必须为 prepare/import/freeze/unlock/report/verify');
  }
}

try { main(); } catch (error) {
  console.error(`[试点工装] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
