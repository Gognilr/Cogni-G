/**
 * G0 行业包机制 IPC（pack:* 命名空间）
 *
 * 鉴权：
 *  - 全部操作要求管理员（ctx.requireAdmin）。
 *  - pack:import 额外要求 Capability Token（op='pack.import'，一次性消费）——
 *    导入会整段写入十余张行业知识表，属高危操作。
 *  - pack:export / pack:selectAndPreview 为读操作（导出含字段名与区间，属敏感数据，
 *    由管理员门禁 + 前端警示把关）。
 *
 * 审计：pack:import / pack:export 写 audit_logs。
 */
import { ipcMain, dialog, app } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import { auditRepository } from '../../repositories/audit-repository';
import { licenseService } from '../../services/license-service';
import { ipcOk, ipcErr } from '../ipc-result';
import {
  exportPack, exportDemoPack, importPack, serializePack, parsePackFile,
  processExists, cloneWithProcessPrefix,
  type ConflictStrategy, type PackPayload, type IndustryPack,
} from '../../services/industry-pack-service';

/** #8 工艺级同名冲突解决方式 */
type ProcessConflictResolution = 'block' | 'overwrite' | 'rename';
interface ImportExtraOptions {
  strategy?: ConflictStrategy;
  processConflict?: ProcessConflictResolution;
  renameTo?: { process_code?: string; process_name?: string };
}

/** 预制工艺包目录：打包后在 resources/industry-packs/，开发模式在仓库 resources/industry-packs/。 */
function bundledPacksDir(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'industry-packs');
  // dist/main/ipc/industry-pack.js → 上溯 3 级到仓库根
  return path.join(__dirname, '..', '..', '..', 'resources', 'industry-packs');
}

/** 统计 payload 各段条目数（供导入预览展示）*/
function countSections(payload: PackPayload): Record<string, number> {
  const out: Record<string, number> = {};
  const arr = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
  out.equipment_classes = arr(payload.equipment_classes);
  out.area_defs = arr(payload.area_defs);
  out.stage_defs = arr(payload.stage_defs);
  out.field_dictionary = arr(payload.field_dictionary);
  out.field_classification = arr(payload.field_classification);
  out.product_defs = arr(payload.product_defs);
  out.raw_material_catalog = arr(payload.raw_material_catalog);
  out.constraint_rules = arr(payload.constraint_rules);
  out.industrial_limits = arr(payload.industrial_limits);
  out.cycle_types = arr(payload.cycle_types);
  out.graph_nodes = arr(payload.graph_nodes);
  out.graph_edges = arr(payload.graph_edges);
  out.node_metrics = arr(payload.node_metrics);
  out.unit_enums = payload.unit_enums != null ? 1 : 0;
  out.prompt_domain_block = payload.prompt_domain_block ? 1 : 0;
  // D2：经济模型段 + 放大模板段（红线：不含价格）
  out.econ_items = arr(payload.economics?.items);
  out.carbon_factors = arr(payload.economics?.carbon_factors);
  out.econ_field_links = arr(payload.economics?.field_links);
  out.scaleup_levels = arr(payload.scaleup_template?.levels);
  return out;
}

/**
 * #8 工艺级同名冲突闸：在「消费 token / 写库」之前调用。
 * - 工艺不存在 → 直接放行（沿用 options.strategy）。
 * - 已存在且无 processConflict → 返回 PROCESS_CONFLICT，交前端弹窗选阻断/覆盖/改名。
 * - block → 阻断（不写库）。 overwrite → strategy 升为 overwrite。
 * - rename → 校验新工艺标识 + 深拷贝加前缀，得到零冲突独立副本（strategy 回落 skip）。
 * 返回：{ kind:'error', result } | { kind:'blocked' } | { kind:'proceed', pack, strategy }。
 */
function resolveProcessConflict(
  db: ReturnType<typeof getDatabase>,
  file: IndustryPack,
  options: ImportExtraOptions | undefined,
):
  | { kind: 'error'; result: ReturnType<typeof ipcErr> }
  | { kind: 'blocked'; processCode: string }
  | { kind: 'proceed'; pack: IndustryPack; strategy: ConflictStrategy } {
  let strategy: ConflictStrategy = options?.strategy === 'overwrite' ? 'overwrite' : 'skip';
  const pack: IndustryPack = { manifest: file.manifest, payload: file.payload };
  const pc = file.manifest.process_code;
  if (!pc || !processExists(db, pc)) {
    return { kind: 'proceed', pack, strategy };
  }
  const resolution = options?.processConflict;
  if (resolution === 'block') return { kind: 'blocked', processCode: pc };
  if (resolution === 'overwrite') return { kind: 'proceed', pack, strategy: 'overwrite' };
  if (resolution === 'rename') {
    const newPc = (options?.renameTo?.process_code || '').trim();
    const newName = (options?.renameTo?.process_name || '').trim() || newPc;
    if (!newPc) return { kind: 'error', result: ipcErr('INVALID_PARAM', '改名导入需提供新的工艺标识') };
    if (!/^[A-Za-z0-9_]+$/.test(newPc)) return { kind: 'error', result: ipcErr('INVALID_PARAM', '工艺标识仅允许字母、数字、下划线') };
    if (processExists(db, newPc)) return { kind: 'error', result: ipcErr('PROCESS_EXISTS', `工艺标识「${newPc}」已存在，请换一个`) };
    return { kind: 'proceed', pack: cloneWithProcessPrefix(pack, newPc, newName), strategy: 'skip' };
  }
  // 无解决方案 → 报冲突，交前端处理
  return { kind: 'error', result: ipcErr('PROCESS_CONFLICT', `工艺「${pc}」已存在，请选择处理方式：阻断 / 覆盖 / 改名导入`) };
}

export function registerIndustryPackHandlers(ctx: IpcContext): void {

  function operator(): string {
    try { return ctx.currentUser().username; } catch { return '系统'; }
  }

  // ── 导出当前库配置为 .cgpack（管理员）────────────────────────────────────────
  ipcMain.handle('pack:export', async (_e, manifestOverrides?: { pack_name?: string; industry?: string; version?: string; processCode?: string }) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const db = getDatabase();
      const pack = exportPack(db, {
        pack_name: manifestOverrides?.pack_name,
        industry: manifestOverrides?.industry,
        version: manifestOverrides?.version,
        created_by: operator(),
        process_code: manifestOverrides?.processCode,
      }, { processCode: manifestOverrides?.processCode });
      const text = serializePack(pack);
      const safeName = (pack.manifest.pack_name || 'industry-pack').replace(/[^A-Za-z0-9_一-鿿-]/g, '_');
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出行业包（含字段名与区间，请按保密规定流转）',
        defaultPath: path.join(os.homedir(), 'Desktop', `${safeName}.cgpack`),
        filters: [{ name: 'CogniGraph 行业包', extensions: ['cgpack', 'json'] }],
      });
      if (canceled || !filePath) return ipcOk({ canceled: true });
      fs.writeFileSync(filePath, text, 'utf-8');
      auditRepository.writeAuditLog({
        action_code: 'INDUSTRY_PACK_EXPORTED',
        action_target_type: 'industry_pack',
        action_target_id: 0,
        operator_name: operator(),
        detail_json: JSON.stringify({ pack_id: pack.manifest.pack_id, sections: countSections(pack.payload) }),
      });
      return ipcOk({ filePath, manifest: pack.manifest, sections: countSections(pack.payload) });
    } catch (e) {
      return ipcErr('EXPORT_FAILED', (e as Error).message);
    }
  });

  // ── O6：导出针状焦演示工艺包为 .cgpack（管理员）──────────────────────────────
  // 含 D2 economics/scaleup 段、结构性排除价格账套（红线）。供分发/首启向导「载入演示工艺包」的源。
  ipcMain.handle('pack:exportDemoPack', async () => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const db = getDatabase();
      const pack = exportDemoPack(db);
      const text = serializePack(pack);
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出针状焦演示工艺包（不含价格，可分发）',
        defaultPath: path.join(os.homedir(), 'Desktop', 'needle-coke-demo.cgpack'),
        filters: [{ name: 'CogniGraph 行业包', extensions: ['cgpack', 'json'] }],
      });
      if (canceled || !filePath) return ipcOk({ canceled: true });
      fs.writeFileSync(filePath, text, 'utf-8');
      auditRepository.writeAuditLog({
        action_code: 'INDUSTRY_PACK_EXPORTED',
        action_target_type: 'industry_pack',
        action_target_id: 0,
        operator_name: operator(),
        detail_json: JSON.stringify({ pack_id: pack.manifest.pack_id, demo: true, sections: countSections(pack.payload) }),
      });
      return ipcOk({ filePath, manifest: pack.manifest, sections: countSections(pack.payload) });
    } catch (e) {
      return ipcErr('EXPORT_FAILED', (e as Error).message);
    }
  });

  // ── 选择 .cgpack 文件并预览（管理员，读操作，不写库）─────────────────────────
  ipcMain.handle('pack:selectAndPreview', async () => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择行业包文件',
        filters: [{ name: 'CogniGraph 行业包', extensions: ['cgpack', 'json'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return ipcOk({ canceled: true });
      ctx.assertSafeFilePath(filePaths[0]);
      const text = fs.readFileSync(filePaths[0], 'utf-8');
      const file = parsePackFile(text); // 校验 sha256 + 结构，失败抛错
      // #8：回报该工艺是否已存在，供前端在导入前决定阻断/覆盖/改名
      const pc = file.manifest.process_code;
      const exists = pc ? processExists(getDatabase(), pc) : false;
      return ipcOk({ text, manifest: file.manifest, sections: countSections(file.payload), processExists: exists, process_code: pc || null });
    } catch (e) {
      return ipcErr('PREVIEW_FAILED', (e as Error).message);
    }
  });

  // ── 导入行业包（同会话 Capability Token，一次性消费）───────────────────────
  // 单机专家版不以管理员切换作为常规前置；短时密码 step-up 仍是强制授权边界。
  // 顺序：requireAuth → 解析 → 许可证授权(#22) → 工艺级冲突闸(#8) → 消费 token → 写库。
  // token 仅在真正写库前消费：冲突未决/阻断/参数错时不消费，前端可重试免重复输密。
  ipcMain.handle('pack:import', async (_e, text: unknown, options?: ImportExtraOptions, capabilityToken?: string) => {
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (typeof text !== 'string' || !text.trim()) return ipcErr('INVALID_PARAM', '行业包内容为空');
    let file;
    try { file = parsePackFile(text); } catch (e) { return ipcErr('IMPORT_FAILED', (e as Error).message); }
    // #22 已授权工艺包维度
    try { licenseService.requirePack(file.manifest.process_code); }
    catch (e) { return ipcErr('PACK_NOT_AUTHORIZED', (e as Error).message); }
    const db = getDatabase();
    // #8 工艺级同名冲突闸
    const resolved = resolveProcessConflict(db, { manifest: file.manifest, payload: file.payload }, options);
    if (resolved.kind === 'error') return resolved.result;
    if (resolved.kind === 'blocked') return ipcOk({ blocked: true, process_code: resolved.processCode });
    const { pack, strategy } = resolved;
    try {
      capabilityManager.consume(capabilityToken || '', 'pack.import');
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
    try {
      const result = importPack(db, pack, {
        strategy,
        onlyIfEmpty: false,
        packId: pack.manifest.pack_id,
        markBuiltin: false, // 用户导入的包不标记为内置（不享受删除保护）
      });
      if (!result.ok) return ipcErr('IMPORT_FAILED', result.error || '导入失败');
      const renamed = pack.manifest.process_code !== file.manifest.process_code;
      auditRepository.writeAuditLog({
        action_code: 'INDUSTRY_PACK_IMPORTED',
        action_target_type: 'industry_pack',
        action_target_id: 0,
        operator_name: operator(),
        detail_json: JSON.stringify({ pack_id: pack.manifest.pack_id, strategy, renamed, process_code: pack.manifest.process_code, sections: result.sections }),
      });
      return ipcOk({ manifest: pack.manifest, strategy, sections: result.sections, renamed });
    } catch (e) {
      return ipcErr('IMPORT_FAILED', (e as Error).message);
    }
  });

  // ── 列出预制（随包）工艺包（管理员，读操作）─────────────────────────────────
  // 扫描 resources/industry-packs/*.cgpack，解析 manifest + 段统计供「一键导入」列表展示。
  ipcMain.handle('pack:listBundled', async () => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const dir = bundledPacksDir();
      if (!fs.existsSync(dir)) return ipcOk([]);
      const files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.cgpack'));
      const out: Array<{ file: string; manifest: unknown; sections: Record<string, number>; imported: boolean; imported_order: number }> = [];
      const db = getDatabase();
      for (const f of files) {
        try {
          const text = fs.readFileSync(path.join(dir, f), 'utf-8');
          const parsed = parsePackFile(text); // sha256/结构校验，损坏的包跳过
          // 该工艺是否已导入（process_defs 是否已有此 process_code）
          let imported = false;
          if (parsed.manifest.process_code) {
            imported = !!db.prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(parsed.manifest.process_code);
          }
          const lastImport = db.prepare(`SELECT id FROM audit_logs WHERE action_code='INDUSTRY_PACK_IMPORTED'
            AND json_valid(detail_json) AND json_extract(detail_json,'$.process_code')=?
            ORDER BY id DESC LIMIT 1`).get(parsed.manifest.process_code) as { id: number } | undefined;
          out.push({ file: f, manifest: parsed.manifest, sections: countSections(parsed.payload), imported, imported_order: lastImport?.id ?? 0 });
        } catch { /* 单个包损坏不影响其余 */ }
      }
      return ipcOk(out);
    } catch (e) {
      return ipcErr('LIST_BUNDLED_FAILED', (e as Error).message);
    }
  });

  // ── 一键导入指定预制工艺包（同会话 Capability Token，一次性消费）──────────────
  ipcMain.handle('pack:importBundled', async (_e, fileName: unknown, options?: ImportExtraOptions, capabilityToken?: string) => {
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    // 防目录穿越：仅接受纯文件名（无路径分隔符）且以 .cgpack 结尾
    if (typeof fileName !== 'string' || !fileName.endsWith('.cgpack') || /[\\/]|\.\./.test(fileName)) {
      return ipcErr('INVALID_PARAM', '非法的预制包文件名');
    }
    const full = path.join(bundledPacksDir(), fileName);
    if (!fs.existsSync(full)) return ipcErr('NOT_FOUND', '预制工艺包不存在');
    let file;
    try { file = parsePackFile(fs.readFileSync(full, 'utf-8')); } catch (e) { return ipcErr('IMPORT_FAILED', (e as Error).message); }
    // #22 已授权工艺包维度
    try { licenseService.requirePack(file.manifest.process_code); }
    catch (e) { return ipcErr('PACK_NOT_AUTHORIZED', (e as Error).message); }
    const db = getDatabase();
    // #8 工艺级同名冲突闸
    const resolved = resolveProcessConflict(db, { manifest: file.manifest, payload: file.payload }, options);
    if (resolved.kind === 'error') return resolved.result;
    if (resolved.kind === 'blocked') return ipcOk({ blocked: true, process_code: resolved.processCode });
    const { pack, strategy } = resolved;
    try {
      capabilityManager.consume(capabilityToken || '', 'pack.import');
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
    try {
      const result = importPack(db, pack, {
        strategy,
        onlyIfEmpty: false,
        packId: pack.manifest.pack_id,
        markBuiltin: false,
      });
      if (!result.ok) return ipcErr('IMPORT_FAILED', result.error || '导入失败');
      const renamed = pack.manifest.process_code !== file.manifest.process_code;
      auditRepository.writeAuditLog({
        action_code: 'INDUSTRY_PACK_IMPORTED',
        action_target_type: 'industry_pack',
        action_target_id: 0,
        operator_name: operator(),
        detail_json: JSON.stringify({ pack_id: pack.manifest.pack_id, bundled: fileName, strategy, renamed, process_code: pack.manifest.process_code, sections: result.sections }),
      });
      return ipcOk({ manifest: pack.manifest, strategy, sections: result.sections, renamed });
    } catch (e) {
      return ipcErr('IMPORT_FAILED', (e as Error).message);
    }
  });
}
