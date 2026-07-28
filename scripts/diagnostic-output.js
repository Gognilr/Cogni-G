'use strict';

const os = require('os');
const path = require('path');

/** Resolve report-only output without mutating a tracked baseline by default. */
function resolveDiagnosticOutput(argv, options) {
  const name = options && options.name;
  const baselineDir = options && options.baselineDir;
  if (!name || !baselineDir) throw new Error('diagnostic output requires name and baselineDir');
  const outputArg = argv.find(arg => arg.startsWith('--output-dir='));
  const updateBaseline = argv.includes('--update-baseline');
  const reasonArg = argv.find(arg => arg.startsWith('--reason='));
  if (updateBaseline && (!reasonArg || !reasonArg.slice('--reason='.length).trim())) {
    throw new Error('--update-baseline 必须同时提供非空 --reason=...');
  }
  if (updateBaseline && outputArg) throw new Error('--update-baseline 不能与 --output-dir 同时使用');
  const outputDir = updateBaseline
    ? path.resolve(baselineDir)
    : path.resolve(outputArg ? outputArg.slice('--output-dir='.length) : path.join(os.tmpdir(), 'cogni-g-artifacts', name));
  return { outputDir, updateBaseline, reason: reasonArg ? reasonArg.slice('--reason='.length).trim() : null };
}

module.exports = { resolveDiagnosticOutput };
