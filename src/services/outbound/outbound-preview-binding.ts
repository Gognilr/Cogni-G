/**
 * V6.8 RV3: bind follow-up cloud requests to one operator-approved destination,
 * policy version, and the identifier/field aliases visible in its full preview.
 */
export interface OutboundPreviewApprovalScope {
  destination_sha256: string;
  policy_version: string;
  confirmation_request_sha256: string;
  identity_mapping_keys: string[];
  field_mapping_keys: string[];
}

export interface OutboundPreviewBindingCandidate {
  destination_sha256: string;
  policy_version: string;
  request_sha256: string;
  identity_mapping_keys: string[];
  field_mapping_keys: string[];
}

export interface OutboundPreviewBindingPlan {
  mode: 'confirm' | 'auto_bind' | 'blocked';
  reason: 'initial' | 'new_destination' | 'new_aliases' | 'policy_changed' | null;
  confirmation_request_sha256: string | null;
  new_identity_mapping_indexes: number[];
  new_field_mapping_indexes: number[];
}

export function planOutboundPreviewBinding(
  scopes: readonly OutboundPreviewApprovalScope[],
  candidate: OutboundPreviewBindingCandidate,
): OutboundPreviewBindingPlan {
  if (scopes.some(scope => scope.policy_version !== candidate.policy_version)) {
    return {
      mode: 'blocked', reason: 'policy_changed', confirmation_request_sha256: null,
      new_identity_mapping_indexes: [], new_field_mapping_indexes: [],
    };
  }

  const scope = scopes.find(item => item.destination_sha256 === candidate.destination_sha256
    && item.policy_version === candidate.policy_version);
  if (!scope) {
    const reason = scopes.length === 0 ? 'initial' : 'new_destination';
    return {
      mode: 'confirm', reason,
      confirmation_request_sha256: scopes.length ? scopes[scopes.length - 1].confirmation_request_sha256 : null,
      // A newly selected destination needs its own confirmation for every visible alias.
      new_identity_mapping_indexes: reason === 'new_destination' ? candidate.identity_mapping_keys.map((_, index) => index) : [],
      new_field_mapping_indexes: reason === 'new_destination' ? candidate.field_mapping_keys.map((_, index) => index) : [],
    };
  }

  const approvedIdentityKeys = new Set(scope.identity_mapping_keys);
  const approvedFieldKeys = new Set(scope.field_mapping_keys);
  const newIdentityMappingIndexes = candidate.identity_mapping_keys
    .map((key, index) => approvedIdentityKeys.has(key) ? -1 : index).filter(index => index >= 0);
  const newFieldMappingIndexes = candidate.field_mapping_keys
    .map((key, index) => approvedFieldKeys.has(key) ? -1 : index).filter(index => index >= 0);
  if (newIdentityMappingIndexes.length || newFieldMappingIndexes.length) {
    return {
      mode: 'confirm', reason: 'new_aliases',
      confirmation_request_sha256: scope.confirmation_request_sha256,
      new_identity_mapping_indexes: newIdentityMappingIndexes,
      new_field_mapping_indexes: newFieldMappingIndexes,
    };
  }
  return {
    mode: 'auto_bind', reason: null,
    confirmation_request_sha256: scope.confirmation_request_sha256,
    new_identity_mapping_indexes: [], new_field_mapping_indexes: [],
  };
}

export function recordOutboundPreviewBinding(
  scopes: OutboundPreviewApprovalScope[],
  candidate: OutboundPreviewBindingCandidate,
): void {
  const scope = scopes.find(item => item.destination_sha256 === candidate.destination_sha256
    && item.policy_version === candidate.policy_version);
  if (scope) {
    scope.confirmation_request_sha256 = candidate.request_sha256;
    scope.identity_mapping_keys = [...new Set([...scope.identity_mapping_keys, ...candidate.identity_mapping_keys])];
    scope.field_mapping_keys = [...new Set([...scope.field_mapping_keys, ...candidate.field_mapping_keys])];
    return;
  }
  scopes.push({
    destination_sha256: candidate.destination_sha256,
    policy_version: candidate.policy_version,
    confirmation_request_sha256: candidate.request_sha256,
    identity_mapping_keys: [...new Set(candidate.identity_mapping_keys)],
    field_mapping_keys: [...new Set(candidate.field_mapping_keys)],
  });
}
