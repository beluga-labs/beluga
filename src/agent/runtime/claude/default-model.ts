import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { claudeHome } from '../../../core/claude-code/launch.js';
import { modelName } from '../../../shared/agent-label.js';
import { AUTO_COMPACT_TOKENS_MIN } from '../../../shared/context-usage.js';

/**
 * What "Default" runs on. Claude Code's own list always calls it the account's default, but with no
 * model asked for, a new conversation takes the one your settings.json or ANTHROPIC_MODEL names, and
 * a resumed one keeps the model it was last on. Asked for `default`, it skips your settings. So
 * Beluga works it out here: the picker says it, and a resumed or switched conversation asks for it.
 */

/** Claude Code's word for the account's own default. */
const ACCOUNT_DEFAULT = 'default';
/** The models each of Claude Code's short names may run; any other (Default, `best`) may run them all. */
const ALIASES: Readonly<Record<string, RegExp>> = { opus: /opus/, sonnet: /sonnet/, haiku: /haiku/, fable: /fable/, opusplan: /opus|sonnet/ };
/** An alias or id asking for the long context (`opus[1m]`). */
const LONG_CONTEXT = /\[1m\]$/i;
const SETTINGS_POLL_MS = 5000;

export interface DefaultModelOf {
  /** The environment the run is launched with. */
  readonly env?: NodeJS.ProcessEnv;
  /** The run loads your settings.json (ownerSettings in runner.ts). */
  readonly settings: boolean;
  /** On another subscription: the variables that name models are emptied there (settings-over.ts), `model` isn't. */
  readonly subscribed?: boolean;
}

/** What your settings.json says about auto-compact windows, as written. */
interface CompactWindows {
  readonly autoCompactWindow?: unknown;
  readonly modelSettings?: Readonly<Record<string, { readonly autoCompactWindow?: unknown } | null>>;
}

const words = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

const settingsFile = (): string => path.join(claudeHome(), 'settings.json');

function yourSettings(): { readonly model?: string; readonly envModel?: string; readonly windows?: CompactWindows } {
  try {
    const said = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { model?: unknown; env?: { ANTHROPIC_MODEL?: unknown } } & CompactWindows | null;
    const model = words(said?.model);
    const envModel = words(said?.env?.ANTHROPIC_MODEL);
    return { ...(model ? { model } : {}), ...(envModel ? { envModel } : {}), ...(said ? { windows: said } : {}) };
  } catch {
    // No settings, or not readable as JSON: Claude Code goes without them too.
    return {};
  }
}

/** The model your own setup names for a run that picked none; undefined: the account's default. */
export function setupModel({ env = process.env, settings, subscribed }: DefaultModelOf): string | undefined {
  const yours = settings ? yourSettings() : {};
  const model = (subscribed ? undefined : (yours.envModel ?? words(env.ANTHROPIC_MODEL))) ?? yours.model;
  return model === ACCOUNT_DEFAULT ? undefined : model;
}

/**
 * The auto-compact window your settings.json sets for `model`: the one under its name (where /autocompact
 * saves), else the one for all. An alias or Default doesn't say which model runs: the lowest it could be.
 */
export function setupCompactWindow(model: string): number | undefined {
  const { autoCompactWindow, modelSettings } = yourSettings().windows ?? {};
  const forAll = compactWindow(autoCompactWindow);
  const alias = /claude-/i.test(model) ? undefined : (ALIASES[model.replace(LONG_CONTEXT, '')] ?? /./);
  const named = Object.entries(modelSettings ?? {})
    .filter(([name]) => (alias ? alias.test(name) : plainName(name) === plainName(model)))
    .flatMap(([, its]) => compactWindow(its?.autoCompactWindow) ?? []);
  const could = alias ? [...named, ...(forAll ? [forAll] : [])] : named;
  return could.length ? Math.min(...could) : forAll;
}

/** A full model name without its provider, date, version suffix or `[1m]`: `us.anthropic.claude-opus-4-5-20251101-v1:0` is `claude-opus-4-5`. */
const plainName = (name: string): string => name.toLowerCase().replace(/^.*(?=claude-)/, '').replace(/(?:\[1m\]|@|-v\d|-\d{8}).*$/, '');

/** A window as Claude Code takes it: at least 100k tokens, or `auto` (its own choice, so no limit of yours). */
const compactWindow = (value: unknown): number | undefined => (value === 'auto' ? Infinity : typeof value === 'number' && value >= AUTO_COMPACT_TOKENS_MIN ? value : undefined);

/** The model to ask Claude Code for, by name, when a conversation goes back to Default. */
export const defaultModel = (of: DefaultModelOf): string => setupModel(of) ?? ACCOUNT_DEFAULT;

/** A model Claude Code lists (the SDK's ModelInfo, what's read of it). */
export interface ListedModel {
  readonly value: string;
  readonly resolvedModel?: string;
  readonly displayName: string;
  readonly description: string;
  readonly supportedEffortLevels?: readonly string[];
}

/** Claude Code's list with its Default row saying the model `setup` names (an alias or a full id), and that model's efforts. */
export function withSetupDefault(models: readonly ListedModel[], setup: string | undefined): readonly ListedModel[] {
  if (!setup) return models;
  const named = (want: string): ListedModel | undefined => models.find((m) => m.value !== ACCOUNT_DEFAULT && (m.value === want || m.resolvedModel === want));
  const row = named(setup) ?? named(setup.replace(LONG_CONTEXT, ''));
  // With its version, from the id it resolves to: a row's own words don't always say it.
  const name = row && !row.resolvedModel ? row.displayName : modelName((row?.resolvedModel ?? setup).replace(LONG_CONTEXT, ''));
  return models.map((m) => {
    if (m.value !== ACCOUNT_DEFAULT) return m;
    const { supportedEffortLevels: _account, ...rest } = m;
    return { ...rest, description: `${name} · From your Claude Code setup`, ...(row?.supportedEffortLevels ? { supportedEffortLevels: row.supportedEffortLevels } : {}) };
  });
}

/** Tells when your settings.json names another model, so the picker's Default is asked again. */
export function watchSetupModel(onChange: () => void): () => void {
  const file = settingsFile();
  let last = setupModel({ settings: true });
  const look = (): void => {
    const now = setupModel({ settings: true });
    if (now === last) return;
    last = now;
    onChange();
  };
  watchFile(file, { interval: SETTINGS_POLL_MS, persistent: false }, look);
  return () => unwatchFile(file, look);
}
