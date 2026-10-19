export class EntityAccessError extends Error {
  readonly errorCode: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED';
  readonly code: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED';
  constructor(errorCode: 'ENTITY_NOT_FOUND' | 'ENTITY_ACCESS_DENIED', message: string) {
    super(message);
    this.name = 'EntityAccessError';
    this.errorCode = errorCode;
    this.code = errorCode;
  }
}
