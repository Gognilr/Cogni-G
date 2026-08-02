import {
  buildGraphTaskGenerationPreview,
  GRAPH_TASK_GENERATION_CONTRACT,
  type GraphTaskGenerationInput,
  type GraphTaskGenerationPreview,
} from '../shared/contracts/graph-task-generation';

export class GraphTaskGenerationError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'GraphTaskGenerationError';
    this.errorCode = errorCode;
  }
}

export class GraphTaskGenerationService {
  preview(input: GraphTaskGenerationInput): GraphTaskGenerationPreview {
    const result = buildGraphTaskGenerationPreview(input);
    if (result.contract !== GRAPH_TASK_GENERATION_CONTRACT) {
      throw new GraphTaskGenerationError('GRAPH_TASK_CONTRACT_INVALID', '图上建任务契约版本不一致');
    }
    return result;
  }
}

export const graphTaskGenerationService = new GraphTaskGenerationService();
