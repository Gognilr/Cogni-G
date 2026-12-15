'use strict';
// PREPARATION ONLY. On the release workstation, after the normal TypeScript build.
// Invoke from a VS x64 native tools shell with one NEW, absolute output directory.
// Sign executables separately; include reviewed license notices before creating the approval.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const target = process.argv[2];
if (process.argv.length !== 3 || !target || !path.isAbsolute(target) || fs.existsSync(target) ||
    process.platform !== 'win32' || process.arch !== 'x64' || process.versions.node !== '24.14.1' ||
    process.env.VSCMD_ARG_TGT_ARCH !== 'x64') throw Error('Expected a new directory and the pinned x64 Windows build environment');
const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild');
fs.mkdirSync(target);
execFileSync('cl.exe', ['/nologo', '/std:c++17', '/O2', '/W4', '/EHsc', '/MT', '/guard:cf',
  '/Fo' + path.join(target, 'review-job.obj'), '/Fe' + path.join(target, 'review-job.exe'),
  path.join(__dirname, 'review-job.cpp'), '/link', '/DYNAMICBASE', '/NXCOMPAT'], { cwd: target, stdio: 'inherit' });
fs.unlinkSync(path.join(target, 'review-job.obj'));
esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'reader-entry.cjs')], bundle: true,
  platform: 'node', format: 'cjs', target: 'node24', legalComments: 'inline',
  outfile: path.join(target, 'review-parser.cjs'),
});
fs.copyFileSync(process.execPath, path.join(target, 'node.exe'), fs.constants.COPYFILE_EXCL);
// Do not infer a policy or produce a ready-to-ship manifest here.
