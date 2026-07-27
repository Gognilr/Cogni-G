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
  | { available: false; reason: 'DEPENDENCY_NOT_INSTALLED' | 'DEPENDENCY_LOAD_FAILED' };

type ModuleLoader = (moduleId: string) => unknown;

function isMissingModuleError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error
    && (error as { code?: unknown }).code === 'MODULE_NOT_FOUND';
}

/**
 * 实际加载随应用打包的模块，以便在 Electron ABI 不匹配时 fail-closed。
 * 绝不联网下载扩展、执行外部命令或创建 DuckDB 数据库。
 */
export function inspectColumnarRuntime(loadModule: ModuleLoader = require): ColumnarRuntimeStatus {
  try {
    loadModule('duckdb');
  } catch (error) {
    return {
      available: false,
      reason: isMissingModuleError(error) ? 'DEPENDENCY_NOT_INSTALLED' : 'DEPENDENCY_LOAD_FAILED',
    };
  }

  let parquetFailure: unknown;
  try {
    loadModule('parquetjs-lite');
    return { available: true, driver: 'duckdb', parquetWriter: 'parquetjs-lite' };
  } catch (error) {
    parquetFailure = error;
  }
  try {
    loadModule('apache-arrow');
    return { available: true, driver: 'duckdb', parquetWriter: 'apache-arrow' };
  } catch (arrowFailure) {
    const bothMissing = isMissingModuleError(parquetFailure) && isMissingModuleError(arrowFailure);
    return {
      available: false,
      reason: bothMissing ? 'DEPENDENCY_NOT_INSTALLED' : 'DEPENDENCY_LOAD_FAILED',
    };
  }
}

/**
 * 工件名从导入回执的 SHA-256 派生，避免用户文件名影响落盘路径或血缘身份。
 * 必须在 userData 专属目录内，禁止 caller 指定任意 parquet 路径。
 */
export function buildColumnarArtifactRef(userDataPath: string, batchId: number, sha256: string): ColumnarArtifactRef {
  if (!Number.isSafeInteger(batchId) || batchId <= 0) throw new Error('import_batch id 必须为正整数');
  const id = batchId;
  const hash = String(sha256).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('导入文件 SHA-256 必须为 64 位十六进制值');
  const root = path.resolve(userDataPath, 'timeseries-parquet');
  const fileName = `import-${id}-${hash}.parquet`;
  const absolutePath = path.resolve(root, fileName);
  if (!absolutePath.startsWith(root + path.sep)) throw new Error('列存工件路径越界');
  return { batchId: id, sha256: hash, fileName, absolutePath };
}
