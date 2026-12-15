export function graphRecommendationPhysics(
  target: string,
  massViolations: readonly { node_id: string; display_name: string; imbalance_ratio: number }[],
  headWarnings: readonly { from_node_name: string; to_node_name: string }[],
): { physics_check_passed: 0 | 1; block_reason: string | null } {
  const mass = massViolations.find(row => row.display_name === target || row.node_id === target);
  if (mass) return {
    physics_check_passed: 0,
    block_reason: `MASS_BALANCE_VIOLATION：目标节点「${target}」存在质量守恒失衡（失衡率 ${(mass.imbalance_ratio * 100).toFixed(1)}%），需人工复核`,
  };
  const head = headWarnings.find(row => row.from_node_name === target || row.to_node_name === target);
  if (head) return {
    physics_check_passed: 0,
    block_reason: `HYDRAULIC_HEAD_VIOLATION：目标节点「${target}」涉及液压高差异常（${head.from_node_name} → ${head.to_node_name}），需人工复核`,
  };
  return { physics_check_passed: 1, block_reason: null };
}
