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
  result: 'GREEN';
}
