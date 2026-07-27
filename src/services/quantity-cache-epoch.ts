let metadataEpoch = 0;

export function currentQuantityMetadataEpoch(): number {
  return metadataEpoch;
}

export function invalidateQuantityMetadataCaches(): void {
  metadataEpoch++;
}
