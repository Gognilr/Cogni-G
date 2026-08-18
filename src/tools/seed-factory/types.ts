export interface SeedFactoryOptions {
  scenario: string;
  spanDays: number;
  seed: number;
  dryRun: boolean;
  dbPath?: string;
}

export interface SeedFactoryPlan {
  datasetId: string;
  scenarioPath: string;
  spanDays: number;
  seed: number;
  halfDaySlices: number;
  expectedHistorianRows: number;
  expectedConfirmedBatches: number;
  expectedTasks: number;
  expectedFeedbacks: number;
  expectedPredictionObservations: number;
  marker: string;
}

export interface SeedFactoryReport {
  plan: SeedFactoryPlan;
  datasetSha256: string;
  importedHistorianBatches: number;
  historianSamples: number;
  confirmedBatches: number;
  steadyWindows: number;
  tasks: number;
  feedbacks: number;
  predictionObservations: number;
  /** R30：经质量例外处理入口真实处理掉的例外条数（不是表行数）。 */
  resolvedQualityEvents: number;
  /** R30：经服务端检索装配、真正写入证据引用的建议条数。 */
  recommendationsWithEvidence: number;
  /** R30：经 recommendationActionService.build() 生成的可执行动作包条数。 */
  actionPackages: number;
  result: 'GREEN';
}
