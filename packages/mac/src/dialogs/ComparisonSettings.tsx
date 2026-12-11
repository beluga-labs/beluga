import { useState } from 'react';
import type { AskKind, ComparisonView, MissedCall } from '@beluga/shared/capability-compare.js';
import { Button, Segmented, cx } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { useComparison } from '../lib/comparison.js';
import { barParts, KIND, leftWords, meaningWords, methodOf, missingWords, nameOf, percent, placeOf, time } from './comparison-words.js';
import { Row, Select } from './settings-controls.js';
import s from './settings.module.css';
import x from './comparison.module.css';

const NONE = '';
/** Missed calls shown before "Show All". */
const SHOWN = 5;

/**
 * Settings › Experimental › Your own connections › How well a search would do: each ranking method
 * against what your agents really used (src/capabilities/comparison.ts), how far the best one is from
 * the bar, and where it fails.
 */
export function ComparisonSettings() {
  const { client } = useBeluga();
  const { view, failed, load } = useComparison();
  const [trying, setTrying] = useState(false);
  if (!view?.on) return <div className={s.note}>{failed ? 'Beluga couldn’t get the comparison. Close Settings and open it again.' : 'Looking at what your agents used…'}</div>;
  const pick = (model: string): void => {
    setTrying(true);
    client.api.capabilities
      .pickDecisionModel({ model: model === NONE ? null : model })
      .then((r) => {
        const { error } = r as { error?: string };
        if (error) toast(client, `That model can’t be used. ${error}`, 'error');
      })
      .catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'))
      .finally(() => {
        setTrying(false);
        load();
      });
  };
  const { picked, choices } = view.decision;
  const options = [{ value: NONE, label: 'None' }, ...choices, ...(picked && !choices.some((c) => c.value === picked) ? [{ value: picked, label: `${picked} (not answering)` }] : [])];
  const said = meaningWords(view);
  const left = leftWords(view);
  const missing = missingWords(view);
  return (
    <section className={x.comparison} aria-label="How well a search would do">
      <Row label="How well a search would do" detail="After your agents used a tool or a skill, Beluga looks for it with each method and sees where it comes. Your agents never see this and never wait for it.">
        {view.busy ? <span className={x.busy}>Comparing…</span> : null}
      </Row>
      {said ? <div className={s.note}>{said}</div> : null}
      {missing ? <div className={s.note}>{missing}</div> : null}
      <Bar view={view} />
      <Scores view={view} />
      <Row label="Local decision model" detail={choices.length || picked ? 'A model on this computer that puts the best matches in order. Beluga tries it once before it’s used.' : 'None of your local model servers on this computer answers. Add one in Settings › Agent › Local models.'}>
        <Select label="Local decision model" value={picked ?? NONE} options={options} disabled={trying || options.length === 1} onChange={pick} />
      </Row>
      {view.missed.length ? <Missed calls={view.missed} /> : null}
      {left ? <div className={s.note}>{left}</div> : null}
    </section>
  );
}

function Bar({ view }: { view: ComparisonView }) {
  return (
    <div className={x.bar} role="group" aria-label="Ready to search">
      <div className={x.barTitle}>{view.bar.met ? 'A search is ready: it reached all three' : 'Before Beluga proposes to search, all three have to be full'}</div>
      <div className={x.parts}>
        {barParts(view).map((p) => (
          <div key={p.label} className={x.part}>
            <div className={x.track} role="meter" aria-label={p.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(p.share * 100)} aria-valuetext={p.words}>
              <div className={cx(x.fill, p.share >= 1 && x.full)} style={{ width: `${p.share * 100}%` }} />
            </div>
            <div>{p.words}</div>
          </div>
        ))}
      </div>
      <p className={x.kind}>{KIND[view.kind].uses}</p>
    </div>
  );
}

function Scores({ view }: { view: ComparisonView }) {
  const [chosen, setKind] = useState<AskKind>();
  const kinds = (['agent', 'owner'] as const).filter((k) => view.scores[k].length);
  const kind = chosen && kinds.includes(chosen) ? chosen : view.kind;
  const scores = view.scores[kind];
  return (
    <div className={x.scores}>
      {kinds.length > 1 ? <Segmented size="small" label="Whose words" value={kind} options={kinds.map((k) => ({ value: k, label: KIND[k].label }))} onChange={setKind} /> : null}
      {scores.length ? (
        <table className={x.table} aria-label="Search methods compared">
          <thead>
            <tr>
              <th scope="col">Method</th>
              <th scope="col">First</th>
              <th scope="col">In the first 5</th>
              <th scope="col">Time per search</th>
              <th scope="col">Calls</th>
            </tr>
          </thead>
          <tbody>
            {scores.map((m) => {
              const { name, how } = methodOf(m.method, view);
              const best = kind === view.kind && m.method === view.best;
              return (
                <tr key={m.method} className={cx(best && x.best)}>
                  <th scope="row" title={how}>
                    {name}
                    {best ? <span className={x.badge}>Best</span> : null}
                  </th>
                  <td>{percent(m.top1)}</td>
                  <td>{percent(m.top5)}</td>
                  <td>{time(m.ms)}</td>
                  <td>{m.calls.toLocaleString()}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className={x.kind}>{view.busy ? 'Reading your conversations of the last 30 days…' : 'No calls to compare yet. They come as your agents use tools and skills.'}</p>
      )}
    </div>
  );
}

function Missed({ calls }: { calls: readonly MissedCall[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? calls : calls.slice(0, SHOWN);
  return (
    <div className={x.missed}>
      <div className={x.barTitle}>Missed: not in the first 5 of the best method</div>
      <ul aria-label="Missed calls">
        {shown.map((c, i) => {
          const { name, of } = nameOf(c.capability);
          return (
            <li key={`${c.at}-${c.capability}-${i}`}>
              <div className={x.used}>
                <span translate="no">{name}</span> <span className={x.of}>{of}</span>
                <span className={x.place}>{placeOf(c)}</span>
              </div>
              <div className={x.above}>
                Above it:{' '}
                <span translate="no">
                  {c.above.slice(0, 3).map((id) => nameOf(id).name).join(', ')}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {calls.length > SHOWN ? (
        <Button size="small" variant="quiet" onClick={() => setAll(!all)}>
          {all ? 'Show Fewer' : `Show All ${calls.length}`}
        </Button>
      ) : null}
    </div>
  );
}
