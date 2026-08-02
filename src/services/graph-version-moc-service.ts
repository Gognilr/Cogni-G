/** V6.2 W6：图谱版本/MOC 服务薄层。业务读写仍由 G3 工件与配置变更集负责。 */
import {
  buildGraphVersionSupersedeDecision,
  diffGraphVersions,
  evaluateGraphVersionMoc,
  type GraphRevisionVersion,
  type GraphVersionDiff,
  type GraphVersionMocDecision,
  type GraphVersionMocReviewInput,
  type GraphVersionSupersedeDecision,
} from '../shared/contracts/graph-version-moc';

export class GraphVersionMocService {
  diff(base: GraphRevisionVersion, candidate: GraphRevisionVersion): GraphVersionDiff {
    return diffGraphVersions(base, candidate);
  }

  review(input: GraphVersionMocReviewInput): GraphVersionMocDecision {
    return evaluateGraphVersionMoc(input);
  }

  supersede(decision: GraphVersionMocDecision): GraphVersionSupersedeDecision {
    return buildGraphVersionSupersedeDecision(decision);
  }
}

export const graphVersionMocService = new GraphVersionMocService();
