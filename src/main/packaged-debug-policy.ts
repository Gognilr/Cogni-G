/** T7: build-time policy; never controlled by an environment variable. */
export const ALLOW_PACKAGED_DEBUG = false;
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address',
  'inspect', 'inspect-brk', 'inspect-port', 'debug', 'debug-brk', 'js-flags'] as const;
export function blockedPackagedDebugArgument(packaged: boolean, argv: readonly string[],
  hasSwitch: (name: string) => boolean = () => false): string | null {
  if (!packaged || ALLOW_PACKAGED_DEBUG) return null;
  const parsed = DEBUG_SWITCHES.find(name => hasSwitch(name));
  if (parsed) return parsed;
  return argv.find(arg => /^(?:--|-|\/)(?:remote-debugging(?:-[a-z-]+)?|inspect[a-z-]*|debug(?:-brk)?|js-flags)(?:=|$)/i.test(arg)) ?? null;
}
