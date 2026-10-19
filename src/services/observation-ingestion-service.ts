/** R43/R44：所有产品写入统一使用整数复合键规范层；原值推导仍是唯一业务入口。 */
export { ingestObservations, removeReceiptContribution, pruneEmptyObservationKeys, resolveObservationConflict, observationKeyToken } from './historian-compact-observation-writer';
export type { ObservationInput, ObservationKey, IngestResult } from './historian-compact-observation-writer';
