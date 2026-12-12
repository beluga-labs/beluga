import { useState } from 'react';
import type { CapabilityReport, CapabilitySuggestion } from '@beluga/shared/capabilities.js';
import { CLAUDE_AI_CONNECTORS_URL } from '@beluga/shared/mcp.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { toast, useApi, useBeluga } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { COUNTS, agentOf, how, savings, tokens, why } from './capabilities-words.js';
import s from './capabilities.module.css';

/** How many suggestions show before "Show All". */
const SHOWN = 4;

/** Turn a server off where its agent keeps it; `off`: the suggestions done, gone from the list before the next report says so. */
function useTurnOff(onDone: () => void): { readonly busy: string | undefined; readonly off: ReadonlySet<string>; readonly turnOff: (item: CapabilitySuggestion) => Promise<void> } {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const turnOff = async (item: CapabilitySuggestion): Promise<void> => {
    setBusy(item.id);
    try {
      const done = await api.claudeCode.mcpSetEnabled(item.name, false, item.runtime);
      if ('error' in done) return toast(client, done.error, 'error');
      setOff((prev) => new Set([...prev, item.id]));
      toast(client, `Turned off ${item.label} for ${agentOf(item.runtime)}. Settings › Agent turns it on again.`, 'success');
      onDone();
    } catch (err) {
      toast(client, `Couldn’t turn off ${item.label}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(undefined);
    }
  };
  return { busy, off, turnOff };
}

/** What you could turn off: why, what it saves, and a button where Beluga can do it, else how. */
export function CapabilitySuggestions({ report, onDone }: { report: CapabilityReport; onDone: () => void }) {
  const { busy, off, turnOff } = useTurnOff(onDone);
  const [all, setAll] = useState(false);
  const items = report.suggestions.filter((x) => !off.has(x.id));
  if (!items.length) return null;
  return (
    <section className={s.suggestions} aria-label="What to turn off">
      <header className={s.suggestionsHead}>
        <span className={s.suggestionsIcon} aria-hidden="true">
          <Icon name="sparkles" size={18} />
        </span>
        <div>
          <h3 className={s.suggestionsTitle}>Turn off what you don’t use</h3>
          <p className={s.suggestionsDetail}>{savings(items)}</p>
        </div>
      </header>
      <ul className={s.suggestionsList}>
        {(all ? items : items.slice(0, SHOWN)).map((item) => (
          <li key={item.id} className={s.suggestion} aria-label={`${item.label}, ${agentOf(item.runtime)}`}>
            <span className={s.suggestionText}>
              <span className={s.suggestionName}>
                <span translate="no">{item.label}</span>
                <span className={s.agent}>{agentOf(item.runtime)}</span>
                <span className={s.reason}>{why(item, report.days)}</span>
              </span>
              {item.canTurnOff ? null : <span className={s.how}>{how(item)}</span>}
            </span>
            <span className={s.number} title={COUNTS[item.saves.counts]}>
              {tokens(item.saves.tokens)}
            </span>
            <span className={s.act}>
              {item.canTurnOff ? (
                <Button size="small" disabled={busy !== undefined} onClick={() => void turnOff(item)} aria-label={`Turn off ${item.label} for ${agentOf(item.runtime)}`}>
                  {busy === item.id ? 'Turning Off…' : 'Turn Off'}
                </Button>
              ) : item.from === 'claude.ai' ? (
                <Button size="small" variant="quiet" onClick={() => void openExternal(CLAUDE_AI_CONNECTORS_URL)}>
                  Open claude.ai
                </Button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {items.length > SHOWN ? (
        <Button size="small" variant="quiet" onClick={() => setAll(!all)}>
          {all ? 'Show Fewer' : `Show All ${items.length}`}
        </Button>
      ) : null}
    </section>
  );
}
