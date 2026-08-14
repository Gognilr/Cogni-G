/** V6.5 S2 唯一种子生成入口。仅通过 Electron 运行：electron --no-sandbox dist/tools/seed-factory/cli.js */
import * as path from 'path';
import { app } from 'electron';
import { initDatabase, closeDatabase } from '../../main/database';
import { seedFactoryService } from './service';
import type { SeedFactoryOptions } from './types';

function parseArgs(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    result[key] = next && !next.startsWith('--') ? argv[++i] : 'true';
  }
  return result;
}

function usage(): void {
  console.error('用法：electron --no-sandbox dist/tools/seed-factory/cli.js --scenario <name|json> --span-days <days> --seed <int> [--dry-run] [--db-path <path>]');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(1));
  const options: SeedFactoryOptions = {
    scenario: args.scenario || 'needle-coke',
    spanDays: args['span-days'] ? Number(args['span-days']) : 1095,
    seed: args.seed ? Number(args.seed) : 76543210,
    dryRun: args['dry-run'] === 'true',
    dbPath: args['db-path'] ? path.resolve(args['db-path']) : undefined,
  };
  if (!Number.isFinite(options.spanDays) || options.spanDays <= 0 || !Number.isInteger(options.seed)) {
    usage();
    app.exit(2);
    return;
  }
  if (options.dryRun) {
    console.log(JSON.stringify({ gate: 'TC65-SEED-ENTRY', dry_run: true, plan: seedFactoryService.preview(options) }, null, 2));
    app.exit(0);
    return;
  }
  await app.whenReady();
  process.env.COGNIG_SEED_FACTORY_AUDIT_TIMELINE = '1';
  if (options.dbPath) initDatabase(options.dbPath);
  else initDatabase();
  try {
    const report = await seedFactoryService.generate(options);
    console.log(JSON.stringify({ gate: 'TC65-SEED-ENTRY', ...report }, null, 2));
    closeDatabase();
    app.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.stack || error.message : error);
    try { closeDatabase(); } catch { /* no-op */ }
    app.exit(1);
  }
}

void main();
