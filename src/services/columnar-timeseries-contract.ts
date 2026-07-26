/**
 * D1p · Parquet/DuckDB 接入前置契约。
 *
 * 当前安装包没有 DuckDB 或 Parquet writer；此文件只定义本地只读边界和工件命名，
 * 不以 SQLite 或 JSON 冒充列存。真正 writer/reader 仅能在依赖、Electron ABI 和
 * 离线打包验收全部通过后实现。
 */
import path from 'path';

export interface ColumnarArtifactRef {
  batchId: number;
  sha256: string;
  fileName: string;
  absolutePath: string;
}

export const DUCKDB_READONLY_POLICY = Object.freeze({
  readOnly: true,
  allowCreate: false,
  allowInstallExtensions: false,
  allowExternalAccess: false,
});

export type ColumnarRuntimeStatus =
  | { available: true; driver: 'duckdb'; parquetWriter: 'parquetjs-lite' | 'apache-arrow' }
  | { available: false; reason: 'DEPENDENCY_NOT_INSTALLED' };

/** 仅探测已随应用打包的模块；绝不联网下载扩展或执行外部命令。 */
export function inspectColumnarRuntime(): ColumnarRuntimeStatus {
  try {
    require.resolve('duckdb');
    try { require.resolve('parquetjs-lite'); return { available: true, driver: 'duckdb', parquetWriter: 'parquetjs-lite' }; }
    catch (_) { require.resolve('apache-arrow'); return { available: true, driver: 'duckdb', parquetWriter: 'apache-arrow' }; }
  } catch (_) {
    return { available: false, reason: 'DEPENDENCY_NOT_INSTALLED' };
  }
}

/**
 * 工件名从导入回执的 SHA-256 派生，避免用户文件名影响落盘路径或血缘身份。
 * 必须在 userData 专属目录内，禁止 caller 指定任意 parquet 路径。
 */
export function buildColumnarArtifactRef(userDataPath: string, batchId: number, sha256: string): ColumnarArtifactRef {
  const id = Math.trunc(batchId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('import_batch id 必须为正整数');
  const hash = String(sha256).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('导入文件 SHA-256 必须为 64 位十六进制值');
  const root = path.resolve(userDataPath, 'timeseries-parquet');
  const fileName = `import-${id}-${hash}.parquet`;
  const absolutePath = path.resolve(root, fileName);
  if (!absolutePath.startsWith(root + path.sep)) throw new Error('列存工件路径越界');
  return { batchId: id, sha256: hash, fileName, absolutePath };
}
