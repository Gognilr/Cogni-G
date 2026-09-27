import { makeLogger } from '../../main/logger';
const log = makeLogger('Svc/scrub');
/**
 * W2-3 拆分自 external-model-call-service.ts：出境脱敏净化簇（2026-07-02 逐字搬运）。
 * 职责：外发包字段名清洗（C 类剔除 + 别名替换）、结构标识符剥离、出境文本净化、
 * 消息级净化、硬约束违规动作过滤。纯函数，无服务状态。
 */
import { auditRepository } from '../../repositories/audit-repository';

/**
 * Z1 ㉝：设备名常是字段名的一部分（「再生器」⊂「再生器密相温度」）。整段文本里直接把设备名换成
 * 「单元N」，会把字段名劈成「单元7密相温度」——随后的身份投影再也认不出整个字段名，它既不成 FIELD_
 * 代号、回来也还原不了。本函数先把「包含某个设备名的完整字段名」换成占位符，执行设备名替换，
 * 再把字段名放回，交给身份投影整体代号化（字段名不在清单时，设备名本身仍由投影换成 UNIT_ 代号）。
 * 设备名替换有两处（文本清洗与结构标识剥离的整包兜底），必须共用这一个入口。
 */
function replaceDisplayNamesKeepingFieldNames(
  db: { prepare: (sql: string) => { all: () => unknown[] } },
  text: string,
  displayNames: string[],
  replaceDisplayNames: (input: string) => string,
): string {
  let out = text;
  const protectedNames: string[] = [];
  try {
    const names = displayNames.map(nm => nm.trim()).filter(nm => nm.length >= 2);
    const fieldNames = (db.prepare('SELECT DISTINCT field_name AS name FROM field_dictionary WHERE field_name IS NOT NULL').all() as { name: string }[])
      .map(row => (row.name || '').trim())
      .filter(name => name.length >= 2 && names.some(nm => nm !== name && name.includes(nm)))
      .sort((a, b) => b.length - a.length);
    for (const name of fieldNames) {
      if (!out.includes(name)) continue;
      out = out.split(name).join('\u0000FN' + protectedNames.length + '\u0000');
      protectedNames.push(name);
    }
  } catch { /* 字段名保护失败时退回原行为，不阻断 */ }
  out = replaceDisplayNames(out);
  protectedNames.forEach((name, index) => { out = out.split('\u0000FN' + index + '\u0000').join(name); });
  return out;
}

  /**
   * T5 外发请求字段名清洗：
   * 1. 从 field_classification 表加载 C 类字段（external_send_allowed=0），从外发包中彻底删除
   * 2. 从 desensitization_rules 表加载 alias_field_name，替换 field_name 以消除业务语义
   * 对 field_code 保持不变（restore() 依赖其关联 task_field_mappings）
   */
export function stripRealFieldNames(pkg: Record<string, unknown>): Record<string, unknown> {
    // 加载 C 类字段集合
    let cClassCodes = new Set<string>();
    let aliasMap = new Map<string, string>(); // field_code → alias_field_name
    try {
      const classifications = auditRepository.listFieldClassifications();
      for (const c of classifications) {
        // 与脱敏管道一致：禁用（enabled=0）的分级视为未配置、不强制屏蔽（toggle 时已对 C 类强制安全警告）
        const clsEnabled = (c.enabled == null) || c.enabled === 1;
        if (c.external_send_allowed === 0 && clsEnabled) cClassCodes.add(c.field_code);
      }
      const rules = auditRepository.listDesensitizationRules();
      for (const r of rules) {
        if (r.alias_field_name && r.target_field_code) {
          aliasMap.set(r.target_field_code, r.alias_field_name);
        }
      }
    } catch (e) {
      log.warn(`[stripRealFieldNames] 加载字段分级/规则失败，降级为无过滤模式:: ${e}`);
      return pkg;
    }

    if (cClassCodes.size === 0 && aliasMap.size === 0) return pkg;

    const result = JSON.parse(JSON.stringify(pkg)) as Record<string, unknown>;

    // 通用字段处理：过滤 C 类、替换 field_name 别名
    const processFieldArray = (arr: Array<Record<string, unknown>>, codeKey: string, nameKey: string) => {
      return arr
        .filter(item => !cClassCodes.has(item[codeKey] as string))
        .map(item => {
          const code = item[codeKey] as string;
          if (aliasMap.has(code)) {
            return { ...item, [nameKey]: aliasMap.get(code) };
          }
          return item;
        });
    };

    // Layer 2：原料指标
    if (Array.isArray(result.layer2_raw_material)) {
      for (const mat of result.layer2_raw_material as Array<Record<string, unknown>>) {
        if (Array.isArray(mat.metrics)) {
          mat.metrics = processFieldArray(mat.metrics as Array<Record<string, unknown>>, 'field_code', 'field_name');
        }
      }
    }

    // Layer 3：工艺动态（三层嵌套）
    if (Array.isArray(result.layer3_process_dynamic)) {
      for (const area of result.layer3_process_dynamic as Array<Record<string, unknown>>) {
        if (Array.isArray(area.stages)) {
          for (const stage of area.stages as Array<Record<string, unknown>>) {
            if (Array.isArray(stage.units)) {
              for (const unit of stage.units as Array<Record<string, unknown>>) {
                if (Array.isArray(unit.metrics)) {
                  unit.metrics = processFieldArray(unit.metrics as Array<Record<string, unknown>>, 'field_code', 'field_name');
                }
              }
            }
          }
        }
      }
    }

    // Layer 4：中间体结果（result_code / result_name）
    if (Array.isArray(result.layer4_intermediate)) {
      result.layer4_intermediate = processFieldArray(
        result.layer4_intermediate as Array<Record<string, unknown>>,
        'result_code', 'result_name'
      );
    }

    // Layer 5：产品质量
    if (Array.isArray(result.layer5_product_quality)) {
      result.layer5_product_quality = processFieldArray(
        result.layer5_product_quality as Array<Record<string, unknown>>,
        'field_code', 'field_name'
      );
    }

    return result;
  }

  /**
   * #16：剥离六层包中的结构性身份标识（仅云端外发路径调用）。
   *
   * 背景：stripRealFieldNames 只脱敏「指标 field_name」，但六层包的结构骨架还携带大量
   * 真实身份信息——设备位号（unit_code/material_type_code = cp_graph_nodes.node_code）、
   * 设备/物料/区域/工段的真实名称、plant_code、node_id。它们随包 JSON 序列化出境，即
   * 「位号未脱敏」的根因（也触发出境金丝雀对合规调用的误拦）。
   *
   * 处理：用一致性抽象别名替换（同一原始码跨层映射到同一别名，保留拓扑可关联性）：
   *   - 区域 area_code/area_name → AREA_n / 区域n
   *   - 工段 stage_code/stage_name → STAGE_n / 工段n
   *   - 设备节点 unit_code/node_id → UNIT_n，unit_name/node_name → 单元n
   *   - 原料 material_type_code → MAT_n，material_type_name → 物料n，批次/供应商 → null
   *   - plant_code → null
   * 保留：unit_type / equipment_class_desc（通用类目，助推理且非位号）、field_code（restore 依赖）。
   * causal_topology 在 task-context-builder 已用 N1/N2 抽象，无需再处理。
   */
export function stripStructuralIdentifiers(pkg: Record<string, unknown>): Record<string, unknown> {
    const result = JSON.parse(JSON.stringify(pkg)) as Record<string, unknown>;

    // 一致性别名表：原始码 → { code, name }，跨层复用保证同一实体别名稳定一致。
    const mkAliaser = (codePrefix: string, namePrefix: string) => {
      const map = new Map<string, { code: string; name: string }>();
      return (orig: unknown): { code: string; name: string } | null => {
        if (orig === null || orig === undefined || orig === '') return null;
        const k = String(orig);
        if (!map.has(k)) { const n = map.size + 1; map.set(k, { code: codePrefix + n, name: namePrefix + n }); }
        return map.get(k) as { code: string; name: string };
      };
    };
    const aliasArea = mkAliaser('AREA_', '区域');
    const aliasStage = mkAliaser('STAGE_', '工段');
    const aliasMat = mkAliaser('MAT_', '物料');
    // 设备节点按 node_id 优先建别名（layer3/4/5 共用 → 同一物理节点跨层别名一致）；
    // 无 node_id 时回退按 unit_code 建别名。
    const nodeMap = new Map<string, { code: string; name: string }>();
    const aliasNode = (nodeId: unknown, fallbackCode: unknown): { code: string; name: string } | null => {
      const key = (nodeId !== null && nodeId !== undefined && nodeId !== '') ? String(nodeId)
        : ((fallbackCode !== null && fallbackCode !== undefined && fallbackCode !== '') ? String(fallbackCode) : null);
      if (key === null) return null;
      if (!nodeMap.has(key)) { const n = nodeMap.size + 1; nodeMap.set(key, { code: 'UNIT_' + n, name: '单元' + n }); }
      return nodeMap.get(key) as { code: string; name: string };
    };

    // task_summary.plant_code（真实厂区指纹）
    if (result.task_summary && typeof result.task_summary === 'object') {
      const ts = result.task_summary as Record<string, unknown>;
      if (ts.plant_code != null) ts.plant_code = null;
    }

    // Layer 1：静态装置区
    if (Array.isArray(result.layer1_static)) {
      for (const area of result.layer1_static as Array<Record<string, unknown>>) {
        const a = aliasArea(area.area_code);
        if (a) { area.area_code = a.code; if (area.area_name != null) area.area_name = a.name; }
      }
    }

    // Layer 2：原料
    if (Array.isArray(result.layer2_raw_material)) {
      for (const mat of result.layer2_raw_material as Array<Record<string, unknown>>) {
        const m = aliasMat(mat.material_type_code ?? mat.node_id);
        if (m) { mat.material_type_code = m.code; if (mat.material_type_name != null) mat.material_type_name = m.name; }
        if (mat.material_batch_code != null) mat.material_batch_code = null;
        if (mat.supplier_code != null) mat.supplier_code = null;
        if (mat.node_id != null && m) mat.node_id = m.code;
        if (mat.area_code != null) { const a = aliasArea(mat.area_code); if (a) mat.area_code = a.code; }
      }
    }

    // Layer 3：工艺动态（区域 → 工段 → 设备单元）
    if (Array.isArray(result.layer3_process_dynamic)) {
      for (const area of result.layer3_process_dynamic as Array<Record<string, unknown>>) {
        const a = aliasArea(area.area_code);
        if (a) { area.area_code = a.code; if (area.area_name != null) area.area_name = a.name; }
        if (Array.isArray(area.stages)) {
          for (const stage of area.stages as Array<Record<string, unknown>>) {
            const s = aliasStage(stage.stage_code);
            if (s) { stage.stage_code = s.code; if (stage.stage_name != null) stage.stage_name = s.name; }
            if (Array.isArray(stage.units)) {
              for (const unit of stage.units as Array<Record<string, unknown>>) {
                const u = aliasNode(unit.node_id, unit.unit_code);
                if (u) {
                  if (unit.unit_code != null) unit.unit_code = u.code;
                  if (unit.unit_name != null) unit.unit_name = u.name;
                  if (unit.node_id != null) unit.node_id = u.code;
                }
              }
            }
          }
        }
      }
    }

    // Layer 4 / Layer 5：中间体 / 产品（携带 node_id + node_name）
    for (const layerKey of ['layer4_intermediate', 'layer5_product_quality']) {
      const layer = result[layerKey];
      if (!Array.isArray(layer)) continue;
      for (const item of layer as Array<Record<string, unknown>>) {
        if (item.node_id == null && item.node_name == null) continue;
        const u = aliasNode(item.node_id, item.node_name);
        if (u) {
          if (item.node_id != null) item.node_id = u.code;
          if (item.node_name != null) item.node_name = u.name;
        }
      }
    }

    // 兜底：全文扫描替换自由文本中残留的真实位号（node_code）。
    // 上方按字段逐层替换了结构化键（unit_code / material_type_code / node_id / *_name），
    // 但 natural_language 描述、事件时间线 description、affected_nodes 等自由文本不在
    // 结构化替换范围内，位号可能残留。金丝雀对全出境文本做子串匹配，任何残留都会命中。
    // 解决：把整包 JSON 序列化后，对每个已知 node_code 做字符串替换（长的先替换避免子串冲突）。
    try {
      const db = (require('../../main/database') as typeof import('../../main/database')).getDatabase();
      const nodeRows = db.prepare(
        "SELECT node_id, node_code, display_name FROM cp_graph_nodes WHERE is_active = 1 AND node_code IS NOT NULL AND length(node_code) >= 3"
      ).all() as { node_id: string; node_code: string; display_name: string | null }[];
      if (nodeRows.length > 0) {
        let json = JSON.stringify(result);
        // 按 node_code 长度降序，避免短串先替换破坏长串（如 H-101 先于 H-1）
        const sorted = [...nodeRows].sort((a, b) => b.node_code.length - a.node_code.length);
        for (const row of sorted) {
          const alias = aliasNode(row.node_id, row.node_code);
          const code = alias ? alias.code : 'UNIT';
          // node_code 替换
          if (json.includes(row.node_code)) {
            json = json.split(row.node_code).join(code);
          }
        }
        // display_name 替换（设备真实名称，如"1#焦炭塔"）——Z1 ㉝：与文本清洗共用字段名保护，
        // 否则「再生器密相温度」在这里被劈成「单元7密相温度」（装机外发预览实测）
        json = replaceDisplayNamesKeepingFieldNames(db, json, sorted.map(row => row.display_name || ''), (input) => {
          let replaced = input;
          for (const row of sorted) {
            if (!row.display_name || row.display_name.length < 2 || !replaced.includes(row.display_name)) continue;
            const alias = aliasNode(row.node_id, row.node_code);
            replaced = replaced.split(row.display_name).join(alias ? alias.name : 'UNIT');
          }
          return replaced;
        });
        return JSON.parse(json) as Record<string, unknown>;
      }
    } catch { /* 兜底失败不阻断，返回已部分替换的结果 */ }

    return result;
  }

  /**
   * H1 配套：对"最终组装的完整出境文本"做结构性标识符兜底清洗。
   *
   * stripStructuralIdentifiers 只清洗六层包 JSON 的结构化键；但实际出境的 userContent
   * 还拼接了 mlBlock（规则描述 rule_description / SHAP feature_name / 字段名等自由文本）、
   * analysisHints、resampleBlock 等——这些来源的真实位号 / 真实字段名 / 原料名不在包结构里，
   * 不经 stripStructuralIdentifiers，会被出境金丝雀按子串扫描命中而**误拦合规外发**
   * （根因：金丝雀扫的是整段出境文本，脱敏却只覆盖了包结构）。
   *
   * 本函数对最终文本按 DB 清单做字符串替换，与金丝雀扫描的是同一段文本，使脱敏侧与
   * 校验侧对齐。替换顺序刻意为「C 类字段名→字段码」→「位号」→「原料名」：字段码可能
   * 含位号子串，先替字段名再统一过位号清洗，避免新引入的字段码再次泄漏位号。
   * 注：**不触碰任何数值**（金丝雀的 C 类数值由脱敏管道在包层屏蔽；文本层盲替数字会
   * 破坏模型推理）。仅云端路径调用（本地路径保留真实名以激活知识库）。
   */
export function scrubOutboundText(taskId: number, text: string): string {
    if (!text) return text;
    try {
      const db = (require('../../main/database') as typeof import('../../main/database')).getDatabase();
      let out = text;

      // 1. C 类字段真实名称 → 字段码（C 类绝不可外发，残留即真实泄漏，替为伪名字段码）
      try {
        const cRows = db.prepare(
          `SELECT fd.field_code AS code, fd.field_name AS name
             FROM field_dictionary fd
             JOIN field_classification fc ON fc.field_code = fd.field_code
            WHERE (fc.classification = 'C' OR fc.external_send_allowed = 0) AND fd.field_name IS NOT NULL`
        ).all() as { code: string; name: string }[];
        const named = cRows.filter(r => r.name && r.name.trim().length >= 2)
          .sort((a, b) => b.name.trim().length - a.name.trim().length); // 长名先替，避免子串冲突
        for (const r of named) {
          const nm = r.name.trim();
          if (out.includes(nm)) out = out.split(nm).join(r.code);
        }
      } catch { /* 字段名清洗失败不阻断 */ }

      // 2. 图谱位号 node_code + 设备真实名 display_name（含上一步引入的字段码里的位号子串）
      const nodeRows = db.prepare(
        "SELECT node_code, display_name FROM cp_graph_nodes WHERE is_active = 1 AND node_code IS NOT NULL AND length(node_code) >= 3"
      ).all() as { node_code: string; display_name: string | null }[];
      if (nodeRows.length > 0) {
        // 稳定别名：按 node_code 排序编号，保证同一位号每次替换为同一代号
        const sortedByCode = [...nodeRows].sort((a, b) => a.node_code.localeCompare(b.node_code));
        const aliasIdx = new Map<string, number>();
        sortedByCode.forEach((r, i) => aliasIdx.set(r.node_code, i + 1));
        for (const r of [...nodeRows].sort((a, b) => b.node_code.length - a.node_code.length)) {
          if (out.includes(r.node_code)) out = out.split(r.node_code).join('UNIT_' + aliasIdx.get(r.node_code));
        }
        // Z1 ㉝：字段名保护见 replaceDisplayNamesKeepingFieldNames
        out = replaceDisplayNamesKeepingFieldNames(db, out, nodeRows.map(r => r.display_name || ''), (input) => {
          let replaced = input;
          for (const r of [...nodeRows]
            .filter(r => r.display_name && r.display_name.trim().length >= 2)
            .sort((a, b) => b.display_name!.trim().length - a.display_name!.trim().length)) {
            const nm = r.display_name!.trim();
            if (replaced.includes(nm)) replaced = replaced.split(nm).join('单元' + aliasIdx.get(r.node_code));
          }
          return replaced;
        });
      }

      // 3. 原料/产品真实名称 → MAT_n（与金丝雀 materialNames 清单同源）
      const matNames = new Set<string>();
      try {
        (db.prepare('SELECT material_type_name AS n FROM task_raw_materials WHERE task_id = ?').all(taskId) as { n: string }[])
          .forEach(r => { const n = (r.n || '').trim(); if (n.length >= 3) matNames.add(n); });
      } catch { /* 降级 */ }
      try {
        (db.prepare('SELECT product_name AS n FROM cp_graph_product_defs WHERE is_active = 1').all() as { n: string }[])
          .forEach(r => { const n = (r.n || '').trim(); if (n.length >= 3) matNames.add(n); });
      } catch { /* 降级 */ }
      let mi = 0;
      for (const n of [...matNames].sort((a, b) => b.length - a.length)) {
        mi++;
        if (out.includes(n)) out = out.split(n).join('MAT_' + mi);
      }

      return out;
    } catch {
      return text; // 清洗自身异常不阻断；金丝雀仍是独立兜底防线
    }
  }

  /**
   * 对一组出境消息逐条做结构性标识符清洗（原地修改 content）。
   * 仅云端路径执行；本地路径保留真实名（激活本机化工知识库），整体跳过。
   * 在"实际发送内容构造"与"金丝雀扫描"之前调用，保证脱敏侧与校验侧扫的是同一段文本。
   */
export function scrubMessagesForOutbound(taskId: number, messages: Array<{ role: string; content: string }>, isLocalProvider: boolean): void {
    if (isLocalProvider) return;
    const { projectOutboundIdentityText } = require('./outbound-identity-projection') as typeof import('./outbound-identity-projection');
    for (const m of messages) {
      if (m && typeof m.content === 'string' && m.content) {
        // legacy structural scrubber is best-effort; C1 identity projection is fail-closed.
        m.content = projectOutboundIdentityText(taskId, scrubOutboundText(taskId, m.content));
      }
    }
  }

export function filterHardViolations(payload: Record<string, unknown>, ruleResult: { violations: Array<{ field_code: string; violation_level: string }> }): Record<string, unknown> {
    const result = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    const hardFields = new Set(ruleResult.violations.filter(v => v.violation_level === 'HARD_VIOLATION').map(v => v.field_code));
    if (hardFields.size === 0) return result;
    if (result.recommendations && Array.isArray(result.recommendations)) {
      result.recommendations = result.recommendations.filter((rec: Record<string, unknown>) => {
        // 修复：V2 建议对象本身没有顶层 field_code 字段（一直比较 undefined，
        // 导致本过滤器实际从未生效）；真实的目标字段代码位于
        // suggestion_five_part.action.action_target_code
        const fivePart = rec.suggestion_five_part as Record<string, unknown> | undefined;
        const action = fivePart && (fivePart.action as Record<string, unknown> | undefined);
        const targetCode = action && (action.action_target_code as string | undefined);
        return !targetCode || !hardFields.has(targetCode);
      });
    }
    return result;
  }

