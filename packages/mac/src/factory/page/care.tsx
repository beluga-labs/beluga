import { useState } from 'react';
import type { Care, CareFix } from '@beluga/shared/factory-care.js';
import type { FactoryView, SignInTarget } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { useBeluga } from '../../lib/beluga.js';
import { Cta, Ctas } from '../../sentinel/bot/Ctas.js';
import { useFactories } from '../join/factories.js';
import { openFactorySettings } from '../settings/open-settings.js';
import { ChromeWindow } from './chrome.js';
import { useFactoryTools } from './use-factory-tools.js';
import n from '../../sentinel/friend/friend.module.css';

/** What only a person can do for the work that waits on a factory, with its one button (docs/factory.md, When something is wrong there). */

export function CareButton({ factory, fix, target = 'mine', main }: { readonly factory: FactoryView; readonly fix: CareFix; readonly target?: SignInTarget; readonly main?: boolean }) {
  const { ui } = useBeluga();
  const { waiting, signIn, change } = useFactoryTools(factory);
  const [open, setOpen] = useState(false);
  const page = (): void => openFactorySettings(ui, factory.id, fix.do === 'page' || target === 'factory' ? 'shared' : 'mine');
  const busy = fix.do === 'tool' && waiting.has(fix.tool);
  const [label, run] = ((): readonly [string, () => void] => {
    if (fix.do === 'chrome') return ['Open Chrome There…', () => setOpen(true)];
    if (fix.do === 'agent') return ['Sign In…', page];
    if (fix.do === 'page') return ['Look at It…', page];
    if (fix.how === 'sign-in') return [busy ? 'Waiting for Browser…' : `Sign In to ${fix.label}…`, () => void signIn(target, { id: fix.tool, label: fix.label })];
    if (fix.how === 'on') return [`Turn ${fix.label} On`, () => void change('factory.tools.setOn', [target, fix.tool, true], `${fix.label} is on`)];
    return [fix.how === 'values' ? 'Set Its Key…' : 'Look at It…', page];
  })();
  return (
    <>
      {main ? (
        <Cta main disabled={busy} onTap={run}>
          {label}
        </Cta>
      ) : (
        <Button size="small" disabled={busy} onClick={run}>
          {label}
        </Button>
      )}
      {open ? <ChromeWindow factory={factory} target={target} close={() => setOpen(false)} /> : null}
    </>
  );
}

const names = (whales: readonly string[]): string => (whales.length > 2 ? `${whales.slice(0, 2).join(', ')} and ${whales.length - 2} more wait` : `${whales.join(' and ')} ${whales.length === 1 ? 'waits' : 'wait'}`);

/** On the Pod page: one card for each thing, however many whales wait for it. */
export function FactoryCare() {
  const factories = useFactories();
  const all = factories.flatMap((f) => [...(f.you.care ?? []).map((c) => ({ f, c, target: 'mine' as const })), ...(f.care ?? []).map((c) => ({ f, c, target: 'factory' as const }))]);
  if (!all.length) return null;
  return (
    <section className={n.offers} aria-label="Whales that wait for you">
      {all.map(({ f, c, target }) => (
        <CareCard key={`${f.id}:${target}:${c.finding.id}`} factory={f} care={c} target={target} />
      ))}
    </section>
  );
}

function CareCard({ factory, care, target }: { readonly factory: FactoryView; readonly care: Care; readonly target: SignInTarget }) {
  const { finding, whales } = care;
  return (
    <div className={n.need} data-factory-care={finding.id}>
      <header>
        <Icon name="factory" size={18} />
        <strong>{finding.why}</strong>
      </header>
      <p>{`${whales.length ? `${names(whales)} for it.` : 'Whales wait for it.'} ${whales.length === 1 ? 'It goes on by itself' : 'They go on by themselves'} once it is done.`}</p>
      {finding.fix ? (
        <Ctas>
          <CareButton factory={factory} fix={finding.fix} target={target} main />
        </Ctas>
      ) : null}
    </div>
  );
}
