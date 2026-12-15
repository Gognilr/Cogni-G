const fs = require('node:fs');
const path = require('node:path');

// Preserve the historical default. An explicit override is a prepared local
// directory, never a drive root, UNC path, junction or symbolic link.
module.exports = function qaScratch(original) {
  const raw = process.env.COGNIG_SCRATCH_DIR;
  if (raw === undefined) return original;
  const prefix = 'E:/CogniG-scratch';
  if (!/^E:\/CogniG-scratch(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(original) ||
      !path.isAbsolute(raw) || (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(raw)) ||
      raw.split(/[\\/]/).includes('..')) throw new Error('Unsafe scratch path');
  const root = path.resolve(raw);
  const target = root + original.slice(prefix.length);
  const drive = path.parse(root).root;
  if (drive === root || !fs.statSync(root).isDirectory()) throw new Error('Unsafe scratch root');
  let cursor = drive;
  for (const segment of path.resolve(target).slice(drive.length).split(path.sep)) {
    cursor = path.join(cursor, segment);
    try {
      const info = fs.lstatSync(cursor);
      if (info.isSymbolicLink() || !info.isDirectory() ||
          path.relative(cursor, fs.realpathSync.native(cursor)) !== '') throw new Error('Unsafe scratch link');
    } catch (err) {
      if (err.code === 'ENOENT') break;
      throw err;
    }
  }
  return target;
};
