/**
 * V6.7 J2：演示数据血缘标记的**唯一事实来源**。
 *
 * 为什么要有这个文件：J2 的三条根因里有两条是"标记散落"——
 *   ① 内置演示种子（稳态配对 / 化验报告模板）直插 `historian_samples` 时**一个来源列都不写**，
 *      于是落进列默认值 `LEGACY_EXISTING`，人语是「存量数据」⇒ 客户看到的是自己的"历史数据"；
 *   ② `pack_id` 全为 NULL ⇒ `demo-data-service` 里那条按 `pack_id=?` 批量清除的路径**恒空转**。
 *
 * 两条都不是"某个函数写错了"，而是**写入方各写各的、没有共同口径**。所以标记常量、
 * 「哪些来源不算证据」的取值域都收在这里，写入方、清除方、资格评估方、门都引这一份。
 *
 * ⚠ 不要把这里的字符串当令牌抄进判据里。判据该问的是「这一行的 `data_origin`
 *   是不是落在非证据来源取值域内」，而不是「它是不是等于 'SYNTHETIC_DEMO'」——
 *   前者在新增一类演示来源时自动成立，后者要人记得同步。
 */

/** 随软件出厂的内置针状焦演示地基的包标识（与 demo-data-service 的清除口径同值）。 */
export const BUILTIN_DEMO_PACK_ID = 'builtin-needle-coke-demo';

/** 演示语料的血缘取值（人语「演示数据」，见 renderer/human-labels.js）。 */
export const DEMO_DATA_ORIGIN = 'SYNTHETIC_DEMO';

/**
 * **非证据来源**取值域：这些行不是现场独立产生的实测事实，因而
 *   · 不计入模型资格证据（见 model-qualification-service 的同口径排除）；
 *   · 必须能被演示数据清除路径整组清掉；
 *   · 在界面上必须带「演示数据」一类的角标，不得伪装成客户存量数据。
 *
 * `SYNTHETIC_DEMO` 随包演示语料；`TEST_ROUNDTRIP` 取证回环（实测值绕一圈回填，非独立化验）；
 * `TEST_MANUAL` 人工敲进去的数字。
 */
export const NON_EVIDENCE_DATA_ORIGINS = ['SYNTHETIC_DEMO', 'TEST_ROUNDTRIP', 'TEST_MANUAL'] as const;

export type NonEvidenceDataOrigin = (typeof NON_EVIDENCE_DATA_ORIGINS)[number];

/** 该血缘取值是否属于「非证据来源」。 */
export function isNonEvidenceOrigin(origin: unknown): boolean {
  return typeof origin === 'string'
    && (NON_EVIDENCE_DATA_ORIGINS as readonly string[]).includes(origin);
}
