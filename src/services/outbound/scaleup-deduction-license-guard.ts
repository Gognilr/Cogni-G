/**
 * V6.8 S4-2b（S4 方案 §3.4 许可）· 放大推演任务的外发入口许可门。
 *
 * 放大推演页整页受许可证 `scaleup` 键约束，`scaleupDeduction:*` 建任务通道也先过同一道门；
 * 但任务一旦建出来，后续「开始分析 / 外发」走通用任务通道，并不经过那道门——
 * 许可证降档（不再含 scaleup）或过期后，已建的放大推演任务仍可发出去。
 * 本函数在外发入口（直连分析、离线包导出）对 scale_up_deduction 类型再过一次同口径许可门：
 *   · 与 `scaleup:*` 通道同一个判据：licenseService.requireFeatureIfLicensed('scaleup')；
 *   · 无证 ∧ 打包版 ∧ 正式模式 → 拒；有证但不含 scaleup → 拒；开发 / 测试 / 沙盘无证 → 放行；
 *   · 其它任务类型一概不受影响（返回即放行）。
 * 只依赖许可证服务与共享判据，故可被外发主链与离线导出同时引用而不成环。
 */
import { licenseService } from '../license-service';
import { isScaleupDeductionTaskType } from '../../shared/scaleup-deduction-exclusion';

export const SCALEUP_DEDUCTION_LICENSE_REASON = 'SCALEUP_LICENSE_REQUIRED';

/** 不通过时抛出许可证服务给出的人话；调用方负责落审计并把它转成阻断结果。 */
export function assertScaleupDeductionLicense(taskType: unknown): void {
  if (!isScaleupDeductionTaskType(taskType)) return;
  licenseService.requireFeatureIfLicensed('scaleup');
}
