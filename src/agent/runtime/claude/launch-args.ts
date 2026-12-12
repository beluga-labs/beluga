import type { Options, PermissionMode } from '@anthropic-ai/claude-agent-sdk';

/** A run's launch, with your flags (Settings › Agents › Launch flags) in the SDK's words. */
export interface ClaudeLaunch {
  readonly permissionMode: PermissionMode;
  readonly allowDangerouslySkipPermissions?: true;
  readonly extraArgs: NonNullable<Options['extraArgs']>;
}

const SKIP = '--dangerously-skip-permissions';
const MODE = '--permission-mode';

/**
 * Your `claude` flags for a chat run. The two that pick how Claude Code asks become the SDK's own
 * options (passed raw, the SDK's `--permission-mode` would win over them); every other flag goes
 * through as it is. Plan mode stays first: a plan is approved before work starts (its approval
 * switches to the mode `plan: false` gives). Beluga's own rules still run first either way (its PreToolUse hook).
 */
export function claudeLaunch(args: readonly string[], run: { readonly plan: boolean; readonly autoEdit: boolean; readonly chrome?: boolean }): ClaudeLaunch {
  const extraArgs: Record<string, string | null> = {};
  let skip = false;
  let mode: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const [flag, inline] = splitFlag(arg);
    const next = args[i + 1];
    const value = inline ?? (next !== undefined && !next.startsWith('-') ? (i++, next) : undefined);
    if (flag === SKIP) skip = true;
    else if (flag === MODE) mode = value;
    else extraArgs[flag.replace(/^-+/, '')] = value ?? null;
  }
  const yours = (mode as PermissionMode | undefined) ?? (skip ? 'bypassPermissions' : run.autoEdit ? 'acceptEdits' : 'default');
  const permissionMode = run.plan ? 'plan' : yours;
  return { permissionMode, ...(skip || yours === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true as const } : {}), extraArgs: withChrome(extraArgs, run.chrome) };
}

/**
 * Whether the Claude Code that these arguments start is in the mode that asks nothing, as its own
 * rules say: the skip flag wins, then the last `--permission-mode`, then the settings (strongest
 * first). Settings may also turn the mode off. `--allow-dangerously-skip-permissions` only makes
 * the mode one to choose later, so it doesn't count.
 */
export function startsInBypass(args: readonly string[], settings: ReadonlyArray<Readonly<Record<string, unknown>>>): boolean {
  const permissions = settings.map((s) => (s.permissions ?? {}) as { readonly defaultMode?: unknown; readonly disableBypassPermissionsMode?: unknown });
  if (permissions.some((p) => p.disableBypassPermissionsMode === 'disable')) return false;
  const end = args.indexOf('--');
  const flags = (end < 0 ? args : args.slice(0, end)).map(splitFlag);
  if (flags.some(([flag]) => flag === SKIP)) return true;
  const at = flags.map(([flag]) => flag).lastIndexOf(MODE);
  const mode = at >= 0 ? (flags[at]![1] ?? args[at + 1]) : permissions.find((p) => p.defaultMode !== undefined)?.defaultMode;
  return mode === 'bypassPermissions';
}

/**
 * Claude in Chrome (agent/chrome.ts): `--chrome` on a run that has it, unless your flags said
 * `--no-chrome`. A run without it never connects, whatever your flags asked for.
 */
function withChrome(extraArgs: Record<string, string | null>, chrome: boolean | undefined): Record<string, string | null> {
  const { chrome: _on, 'no-chrome': off, ...rest } = extraArgs;
  if (off !== undefined) return { ...rest, 'no-chrome': null };
  return chrome ? { ...rest, chrome: null } : rest;
}

/** `--flag=value` → ['--flag', 'value']; `--flag` → ['--flag', undefined]. */
function splitFlag(arg: string): [string, string | undefined] {
  const at = arg.indexOf('=');
  return at > 0 ? [arg.slice(0, at), arg.slice(at + 1)] : [arg, undefined];
}
