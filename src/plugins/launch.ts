import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import { pluginLineOf } from '../external/plugin-line.js';
import { Plugins } from './plugins.js';
import { attachPlugins, detachPlugins } from './registry.js';

/**
 * A `beluga` command for plugins' programs (one can ask Beluga for its tasks with it): this Beluga's
 * own, by its whole path, as an app's isn't on anyone's PATH. → its folder.
 */
function belugaCommand(home: string): string | undefined {
  const cli = process.argv[1];
  if (!cli) return undefined;
  const bin = path.join(home, 'bin');
  const run = [process.execPath, ...process.execArgv, cli];
  try {
    mkdirSync(bin, { recursive: true });
    if (process.platform === 'win32') writeFileSync(path.join(bin, 'beluga.cmd'), `@set "BELUGA_HOME=${belugaHome()}"\r\n@${run.map((x) => `"${x}"`).join(' ')} %*\r\n`);
    else writeFileSync(path.join(bin, 'beluga'), `#!/bin/sh\nBELUGA_HOME=${quote(belugaHome())} exec ${run.map(quote).join(' ')} "$@"\n`, { mode: 0o755 });
    return bin;
  } catch (err) {
    console.warn(`plugins: no beluga command for programs: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}
const quote = (x: string): string => `'${x.replaceAll("'", "'\\''")}'`;

/** Where plugins made in Beluga go: ~/Beluga/plugins, beside an agent's scratch projects, or BELUGA_PLUGINS_HOME. */
const mineHome = (): string => process.env.BELUGA_PLUGINS_HOME || path.join(os.homedir(), 'Beluga', 'plugins');

/** The one that comes with Beluga: in the repository, and beside `dist` in the app (scripts/build-sidecar.mjs). */
const EXAMPLE = path.resolve(import.meta.dirname, '../../examples/plugins/notes');

/** Start your plugins for the daemon: what ~/.beluga/plugins/plugins.json has. The demo's are in its own home. */
export function launchPlugins({ session, store }: { readonly session: Session; readonly store: Store }): () => void {
  const home = path.join(belugaHome(), 'plugins');
  const bin = belugaCommand(home);
  const plugins = new Plugins({
    home,
    mine: mineHome(),
    example: EXAMPLE,
    ...(bin ? { bin } : {}),
    show: (state) => store.dispatch({ type: 'plugins', plugins: state }),
    project: (id) => {
      const p = store.getState().projects.find((x) => x.id === id);
      return p?.root ? { name: p.name, root: p.root } : undefined;
    },
    // Asked for at each call: the line starts after the plugins do (external/launch.ts).
    line: {
      open: async (id, project) => pluginLineOf(session)?.open(id, project),
      closeTokens: (id) => pluginLineOf(session)?.closeTokens(id),
      drop: (id) => pluginLineOf(session)?.drop(id),
      call: async (id, tool, args) => {
        const line = pluginLineOf(session);
        if (!line) throw new Error('Beluga is still starting');
        return line.call(id, tool, args);
      },
    },
  });
  attachPlugins(session, plugins);
  void plugins.start().catch((err: unknown) => console.warn(`plugins: ${err instanceof Error ? err.message : String(err)}`));
  return () => {
    detachPlugins(session);
    plugins.stop();
  };
}
