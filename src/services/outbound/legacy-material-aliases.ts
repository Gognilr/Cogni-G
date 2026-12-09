export function assertNoOutboundAliases(value: unknown): void {
  const text = JSON.stringify(value);
  const opaqueAlias = /(?:TASK|PROC|PLANT|AREA|STAGE|UNIT|NODE|MAT|BATCH|SUPPLIER|PRODUCT|F|FIELD|TAG|SRCFILE|ACTOR|SRCLEVEL|区域|工段|单元|物料|产品)_[A-F0-9]{20}(?![A-Za-z0-9_])/i;
  const legacyAlias = /(?:MAT_|UNIT_|AREA_|STAGE_|产品_?|区域_?|工段_?|单元_?|物料_?)\d+|(?:FIELD|F|PROC|Node)_[A-F0-9]{4,}|Fluid_[A-Za-z0-9]+/i;
  if (opaqueAlias.test(text) || legacyAlias.test(text))
    throw new Error('经验仍含未还原的出境代号，请先核对原任务建议后再保存。');
}
