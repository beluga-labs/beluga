import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { AgentInstallRun } from '@beluga/shared/agent-installs.js';
import { DotMatrix } from '../components/DotMatrix.js';
import { Icon } from '../components/Icon.js';
import { toast, useApi, useBeluga } from '../lib/beluga.js';
import { openExternal } from '../lib/system.js';
import { INSTALLS } from './agent-setup.js';
import s from './agent-install.module.css';

/**
 * Installing an agent from inside Beluga: the daemon does it in the background (machines/agent-install), and
 * its row says what it does now, with what the installer prints one click away. It goes on when you leave the
 * page, and is there again when you come back.
 */

/** How often an install that is going is asked about. */
const FOLLOW_MS = 1_000;

export interface AgentInstalls {
  readonly runOf: (id: string) => AgentInstallRun | undefined;
  readonly install: (id: string) => void;
  readonly stop: (id: string) => void;
}

/** The installs on the page's computer. `ended`: one just finished, so the agents are asked again. */
export function useAgentInstalls(ended: () => unknown): AgentInstalls {
  const api = useApi();
  const { client } = useBeluga();
  const [runs, setRuns] = useState<readonly AgentInstallRun[]>([]);
  const after = useRef(ended);
  after.current = ended;
  const going = runs.some((r) => r.state === 'running');
  // An older Beluga on that computer has none to tell of.
  const ask = useCallback(() => api.workbench.agentInstalls().then((all) => setRuns(all as readonly AgentInstallRun[]), () => undefined), [api]);
  useEffect(() => void ask(), [ask]);
  useEffect(() => {
    if (!going) return undefined;
    const timer = setInterval(() => void ask(), FOLLOW_MS);
    return () => {
      clearInterval(timer);
      void after.current();
    };
  }, [going, ask]);
  const install = (id: string): void => {
    const page = (): void => void (INSTALLS[id] && openExternal(INSTALLS[id]!.page));
    void api.workbench.agentInstall(id).then(
      (run) => {
        if (run && typeof run === 'object') setRuns((all) => [...all.filter((r) => r.id !== id), run as AgentInstallRun]);
        // Beluga can't install it there. An older one says true: it opened a console itself.
        else if (!run) page();
      },
      (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
    );
  };
  return { runOf: (id) => runs.find((r) => r.id === id), install, stop: (id) => void api.workbench.agentInstallStop(id).then(ask, ask) };
}

/** Under an agent's words: what its install does now, or why it didn't work and what else there is. `command`: its install command, to copy. */
export function AgentInstallLine({ id, installs, command }: { readonly id: string; readonly installs: AgentInstalls; readonly command?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const out = useRef<HTMLPreElement>(null);
  const run = installs.runOf(id);
  // The newest line in view.
  useEffect(() => {
    if (out.current) out.current.scrollTop = out.current.scrollHeight;
  }, [open, run?.output]);
  if (!run || (run.state !== 'running' && run.state !== 'failed')) return null;
  const failed = run.state === 'failed';
  const page = INSTALLS[id]?.page;
  return (
    <span className={s.install}>
      <span className={s.line} role={failed ? 'alert' : 'status'}>
        {failed ? null : <DotMatrix size={12} />}
        <span className={failed ? s.error : s.step}>{failed ? run.error : `${run.step}…`}</span>
      </span>
      <span className={s.line}>
        {run.output ? (
          <button type="button" className={s.quiet} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide Details' : 'Show Details'}
          </button>
        ) : null}
        {failed ? null : (
          <button type="button" className={s.quiet} onClick={() => installs.stop(id)}>
            Cancel
          </button>
        )}
        {failed && page ? (
          <button type="button" className={s.quiet} onClick={() => void openExternal(page)}>
            Open Its Website <Icon name="external" size={10} />
          </button>
        ) : null}
      </span>
      {open && run.output ? (
        <pre ref={out} className={s.output} translate="no">
          {run.output}
        </pre>
      ) : null}
      {failed ? command : null}
    </span>
  );
}
