import { runToolSuites } from '../../agent/run-tools.js';
import type { ToolSuite } from '../../agent/tool-kit.js';

/** Every Beluga tool one of your own runs may have, only to be ranked: nothing is behind them, so none may be called. */
export function belugaSuites(): Record<string, ToolSuite> {
  const none = {} as never;
  return runToolSuites({ setup: none, board: none, sentinelTools: none, dashboardTools: none, phoneTools: none, callNotesTools: none, mcpTools: none, chatTools: none, threadTools: none } as never, none, none, '');
}
