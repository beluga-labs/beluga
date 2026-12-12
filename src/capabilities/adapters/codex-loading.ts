import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ToolLoading } from '../domain/setup.js';

/**
 * Whether Codex leaves MCP tools for its tool search: it does for a model that can search, as its
 * own list of models says (models_cache.json). Without that list, it's taken to give them whole.
 */
export function codexLoading(home: string): ToolLoading {
  try {
    const { models } = JSON.parse(readFileSync(path.join(home, 'models_cache.json'), 'utf8')) as { readonly models?: ReadonlyArray<{ readonly slug?: unknown; readonly supports_search_tool?: unknown }> };
    const model = models?.find((m) => m.slug === pickedModel(home)) ?? models?.[0];
    return model?.supports_search_tool === true ? 'search' : 'schemas';
  } catch {
    return 'schemas';
  }
}

/** When Codex's settings were last written: every server in them was there by then. */
export function codexConfigAt(home: string): number | undefined {
  try {
    return statSync(path.join(home, 'config.toml')).mtimeMs;
  } catch {
    return undefined;
  }
}

function pickedModel(home: string): string | undefined {
  try {
    const top = readFileSync(path.join(home, 'config.toml'), 'utf8').split(/^\s*\[/m)[0]!;
    return /^\s*model\s*=\s*"([^"]+)"/m.exec(top)?.[1];
  } catch {
    return undefined;
  }
}
