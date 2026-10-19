export class RuntimeModeViolationError extends Error {
  readonly errorCode = 'RUNTIME_MODE_FORBIDDEN';
  constructor(public readonly mode: 'DEMO' | 'DEVELOPMENT' | 'PRODUCTION', public readonly rule: string, message: string) {
    super(message);
    this.name = 'RuntimeModeViolationError';
  }
}
