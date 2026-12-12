import { useState } from 'react';
import type { SearchSwitchView } from '@beluga/shared/capability-switch.js';
import { Alert } from '../components/Alert.js';
import { Button } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { useSearchSwitch } from '../lib/search-switch.js';
import { Row, Switch } from './settings-controls.js';
import { seenWords, staysWords } from './switch-words.js';
import s from './settings.module.css';
import x from './experimental.module.css';

/**
 * Settings › Experimental › Your own connections › Let your agents search: Beluga's proposal with
 * what it measured, the switch itself, the projects that stay out, and how it goes since
 * (src/capabilities/switching.ts).
 */
export function SwitchSettings() {
  const { client } = useBeluga();
  const { view, load } = useSearchSwitch();
  const [early, setEarly] = useState(false);
  if (!view?.available) return null;
  const { capabilities } = client.api;
  const act = (work: Promise<unknown>): void => void work.catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error')).finally(load);
  // What is missing, as it is now: calls are compared while this is open.
  const turn = (on: boolean): void => (on && !view.ready ? void load().then(() => setEarly(true)) : act(capabilities.setSearch({ on })));
  const { proposal } = view;
  return (
    <section className={x.rows} aria-label="Let your agents search">
      {proposal ? (
        <div className={x.proposal} role="group" aria-label="Beluga’s proposal">
          <div className={x.proposalTitle}>{proposal.title}</div>
          {proposal.detail.split('\n').map((line) => (
            <p key={line}>{line}</p>
          ))}
          <div className={x.proposalButtons}>
            <Button onClick={() => act(capabilities.answerSearch({ id: proposal.id, yes: false }))}>Not Now</Button>
            <Button variant="primary" onClick={() => act(capabilities.answerSearch({ id: proposal.id, yes: true }))}>
              Switch
            </Button>
          </div>
        </div>
      ) : null}
      <Row label="Let your agents search" detail="Your agents start without the names of your servers’ tools, your skills and most of Beluga’s tools, and look for what they need. A tool asks you as it does now. It counts from the next message on, and you can switch back here at any time.">
        <Switch label="Let your agents search" on={view.on} onChange={turn} />
      </Row>
      {view.on ? <On view={view} onProject={(root, on) => act(capabilities.setProjectSearch({ root, on }))} /> : null}
      {!proposal && (view.stays.length || view.on) ? <div className={s.note}>{staysWords(view)}</div> : null}
      {!proposal && view.hooks.length ? (
        <div className={s.note}>
          These hooks of your Claude Code won’t run for a tool that is called through the search: <span translate="no">{view.hooks.join(', ')}</span>
        </div>
      ) : null}
      {early ? (
        <Alert
          title="Switch before the search has proved itself?"
          message={`Beluga would wait for more evidence: ${view.missing.join(', ')}. Your agents may not find a tool they need, or need more steps. You can switch back at any time.`}
          confirm={{ label: 'Switch Anyway', onClick: () => (setEarly(false), act(capabilities.setSearch({ on: true, early: true }))) }}
          onCancel={() => setEarly(false)}
        />
      ) : null}
    </section>
  );
}

function On({ view, onProject }: { view: SearchSwitchView; onProject: (root: string, on: boolean) => void }) {
  return (
    <>
      <Row label="Since you switched" detail={seenWords(view.seen)} />
      {view.projects.map((p) => (
        <Row key={p.root} name label={p.name} detail={p.on ? undefined : 'Agents here have their own tools.'}>
          <Switch label={`Search in ${p.name}`} on={p.on} onChange={(on) => onProject(p.root, on)} />
        </Row>
      ))}
    </>
  );
}
