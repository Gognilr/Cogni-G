/** 既有临时核对表各项上限，不是 Windows Job 内存审批值。 */
export const REVIEW_BUDGET = Object.freeze({
  maxFileBytes: 10 * 1024 * 1024, maxRows: 10_001, maxColumns: 256,
  maxCells: 200_000, maxCellChars: 8192, maxTotalStringChars: 4 * 1024 * 1024,
  timeoutMs: 12_000,
});
// Worst-case escaped text, finite doubles and percentage locators, sheet metadata.
export const MAX_REVIEW_OUTPUT = REVIEW_BUDGET.maxTotalStringChars * 6 + REVIEW_BUDGET.maxCells * 48 + 1024 * 1024;
