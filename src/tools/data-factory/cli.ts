/**
 * 数据工厂 · CLI 入口（V6.0 DF1）
 *
 * 用法：node dist/tools/data-factory/cli.js --scenario <file> --out <dir>
 * npm 脚本：npm run df:gen -- --scenario <file> --out <dir>
 *
 * 仓内工具：随主工程 tsc 编译到 dist/tools/data-factory/，不打进 Electron 安装包
 * （electron-builder files 已排除 dist/tools）。不新增运行时依赖（仅用 xlsx，已在 deps）。
 */

import * as path from 'path';
import { generate } from './generate';

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      out[key] = val;
    }
  }
  return out;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const scenario = args.scenario;
  const out = args.out ?? path.resolve(process.cwd(), 'out');
  if (!scenario) {
    console.error('用法：df:gen --scenario <场景文件> --out <输出目录>');
    process.exit(2);
    return;
  }
  const scenarioPath = path.resolve(process.cwd(), scenario);
  console.log(`[数据工厂] 场景：${scenarioPath}`);
  console.log(`[数据工厂] 输出：${path.resolve(process.cwd(), out)}`);
  const res = generate({ scenarioPath, outDir: out });
  console.log(`[数据工厂] 数据集 ${res.datasetId} 生成完成 → ${res.outPath}`);
  console.log(`[数据工厂] 周期数 ${res.pipeline.cycles.length}，文件数 ${res.manifest.generated_files.length + 1}`);
  console.log(`[数据工厂] 全局物料残差 ${res.ledger.mass_balance.total_residual}，单周期最大残差 ${res.ledger.mass_balance.max_abs_cycle_residual}`);
  if (res.warnings.length) {
    console.log(`[数据工厂] 告警 ${res.warnings.length} 条：`);
    for (const w of res.warnings.slice(0, 20)) console.log(`   - ${w}`);
  }
}

main();
