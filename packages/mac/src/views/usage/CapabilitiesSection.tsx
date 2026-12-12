import { useState } from 'react';
import { type CapabilityLevel, type CapabilityRow, type CapabilitySort, REPORT_DAYS, type ReportDays, pickRows } from '@beluga/shared/capabilities.js';
import { Select } from '../../components/Select.js';
import { Button, Segmented, cx } from '../../components/ui.js';
import { CapabilitySuggestions } from './CapabilitySuggestions.js';
import { COUNTS, agentOf, countedSince, detail, statusLine, tokens } from './capabilities-words.js';
import { Chapter } from './parts.js';
import { ago } from './usage-model.js';
import { useCapabilities } from './use-capabilities.js';
import { useOnScreen } from './use-on-screen.js';
import { usePicked } from './use-stats.js';
import s from './capabilities.module.css';

type DaysKey = `${ReportDays}`;
const DAYS: ReadonlyArray<{ value: DaysKey; label: string; hint: string }> = [
  { value: '7', label: 'Week', hint: 'The last 7 days' },
  { value: '30', label: 'Month', hint: 'The last 30 days' },
  { value: '90', label: '3 Months', hint: 'The last 90 days' },
];
const LEVELS: ReadonlyArray<{ value: CapabilityLevel; label: string }> = [
  { value: 'server', label: 'Servers' },
  { value: 'tool', label: 'Tools' },
  { value: 'skill', label: 'Skills' },
];
const COLUMNS: ReadonlyArray<{ sort: CapabilitySort; label: string; hint?: string }> = [
  { sort: 'label', label: 'Name' },
  { sort: 'calls', label: 'Calls' },
  { sort: 'errors', label: 'Errors' },
  { sort: 'lastUsed', label: 'Last used' },
  { sort: 'context', label: 'Context, estimate', hint: 'Tokens it takes in every conversation, about' },
];
const EVERY = 'every';
/** Rows shown before "Show All": a server can bring hundreds of tools. */
const SHOWN = 12;

function Row({ r, now }: { r: CapabilityRow; now: number }) {
  const more = detail(r);
  return (
    <tr className={cx(!r.calls && s.idle)}>
      <th scope="row" className={s.name}>
        <span className={s.label} translate="no">
          {r.label}
        </span>
        {more.length ? (
          <span className={s.detail}>
            {more.map((part) => (
              <span key={part} className={s.part}>
                {part}
              </span>
            ))}
          </span>
        ) : null}
      </th>
      <td className={s.agentCell}>{agentOf(r.runtime)}</td>
      <td className={s.number}>{r.calls.toLocaleString()}</td>
      <td className={cx(s.number, r.errors > 0 && s.failed)}>{r.errors ? r.errors.toLocaleString() : '–'}</td>
      <td className={s.number}>{r.lastUsed ? ago(r.lastUsed, now) : 'Never'}</td>
      <td className={s.number} title={r.context ? COUNTS[r.context.counts] : 'Beluga can’t tell what this takes'}>
        {r.context ? tokens(r.context.tokens) : '–'}
      </td>
    </tr>
  );
}

/**
 * Your MCP servers, their tools and your skills: how often each agent used them in the period, and
 * about what they take of every conversation's context, with what to turn off on top.
 */
export function CapabilitiesSection() {
  const [days, setDays] = usePicked<DaysKey>('beluga.capabilities.days', '30', REPORT_DAYS.map((d) => `${d}` as const));
  const [level, setLevel] = usePicked<CapabilityLevel>('beluga.capabilities.level', 'server', ['server', 'tool', 'skill']);
  const [sort, setSort] = usePicked<CapabilitySort>('beluga.capabilities.sort', 'calls', COLUMNS.map((c) => c.sort));
  const [runtime, setRuntime] = useState(EVERY);
  const [words, setWords] = useState('');
  const [all, setAll] = useState(false);
  const [ref, seen] = useOnScreen<HTMLDivElement>();
  const { report, failed, again } = useCapabilities(Number(days) as ReportDays, seen);
  const now = Date.now();
  const agents = [...new Set((report?.rows ?? []).map((r) => r.runtime))];
  // An agent picked that this report has nothing of any more.
  const picked = agents.includes(runtime) ? runtime : EVERY;
  const rows = pickRows(report?.rows ?? [], { level, ...(picked === EVERY ? {} : { runtime: picked }), words }, sort);
  const shown = all ? rows : rows.slice(0, SHOWN);
  const columns = [COLUMNS[0]!, undefined, ...COLUMNS.slice(1)];
  return (
    <Chapter
      label="Your tools and skills"
      title="Your tools and skills"
      sub={statusLine(report, failed)}
      aside={<Segmented size="small" label="Period" value={days} options={DAYS} onChange={setDays} />}
    >
      <div ref={ref} className={s.report}>
        {report ? <CapabilitySuggestions report={report} onDone={again} /> : null}
        <div className={s.card}>
          <div className={s.controls}>
            <Segmented size="small" label="What to list" value={level} options={LEVELS} onChange={setLevel} />
            <Select size="small" label="Whose" value={picked} options={[{ value: EVERY, label: 'Every agent' }, ...agents.map((a) => ({ value: a, label: agentOf(a) }))]} onChange={setRuntime} />
            <input className={s.search} type="search" aria-label="Find a server, tool or skill" placeholder="Find" value={words} spellCheck={false} onChange={(e) => setWords(e.target.value)} />
          </div>
          <div className={s.scroll}>
            <table className={s.table} aria-label="MCP servers, tools and skills by use">
              <thead>
                <tr>
                  {columns.map((c) =>
                    c ? (
                      <th key={c.sort} scope="col" aria-sort={c.sort === sort ? (c.sort === 'label' ? 'ascending' : 'descending') : 'none'} className={cx(c.sort !== 'label' && s.number)}>
                        <button type="button" className={cx(s.sort, c.sort === sort && s.sortOn)} title={c.hint} onClick={() => setSort(c.sort)}>
                          {c.label}
                        </button>
                      </th>
                    ) : (
                      <th key="agent" scope="col">
                        Agent
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <Row key={r.id} r={r} now={now} />
                ))}
              </tbody>
            </table>
          </div>
          {report && !rows.length ? <p className={s.none}>{words ? 'Nothing with those words.' : 'Nothing here yet.'}</p> : null}
          {rows.length > SHOWN ? (
            <Button size="small" variant="quiet" onClick={() => setAll(!all)}>
              {all ? 'Show Fewer' : `Show All ${rows.length}`}
            </Button>
          ) : null}
          <p className={s.note}>
            Context is an estimate in tokens, from the characters an agent gets at the start of a conversation (4 to a token). Claude: tool names, server instructions and skill descriptions. Codex: whole tools, or one line a server when it searches for them.
          </p>
          {report
            ? countedSince(report, now).map((line) => (
                <p key={line} className={s.note}>
                  {line}
                </p>
              ))
            : null}
          {report?.tooNew ? <p className={s.note}>{`${report.tooNew} without calls came in the last ${report.days} days: too new to judge.`}</p> : null}
        </div>
      </div>
    </Chapter>
  );
}
