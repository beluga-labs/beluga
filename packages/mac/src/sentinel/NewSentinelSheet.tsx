import { useEffect, useMemo, useState } from 'react';
import type { Recipe, SentinelDraft } from '@beluga/core/sentinel/model.js';
import { Field, FormSheet, Popup, TextInput } from '../components/FormSheet.js';
import { Segmented } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { RunsOnRow } from '../chat/RunsOn.js';
import { type WorkToStart, sendToComputer, useStartDeps } from '../machines/start-there.js';
import { projectOfView } from '../tasks/use-tasks.js';
import { Icon } from '../components/Icon.js';
import { MAC_SCOPE, iconOf, recipeWhen } from './sentinel-model.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './sentinel.module.css';
import { ASSISTANT_TITLE, THIS_COMPUTER } from '@beluga/shared/assistant.js';
import { useRunsWithHere } from '../factory/item/use-factory-item.js';

type Way = 'recipe' | 'build';

const WAYS: ReadonlyArray<{ readonly value: Way; readonly label: string; readonly icon: 'wand' | 'wrench'; readonly hint: string }> = [
  { value: 'recipe', label: 'Recipe', icon: 'wand', hint: 'Start from one that works, then change anything' },
  { value: 'build', label: 'Build it yourself', icon: 'wrench', hint: 'A name and a project; you add when it runs and its steps' },
];

/**
 * The two other ways to make a sentinel (saying what it should do is a page of its own, bot/NewOne.tsx):
 * a recipe makes one filled in and opens its chat; Build it yourself makes an empty one that runs
 * when you press Run. Every new sentinel starts asleep.
 */
export function NewSentinelSheet({ projectId, way: first = 'recipe', close }: { projectId?: string; way?: Way; close: () => void }) {
  const a = useSentinelActions();
  const startDeps = useStartDeps();
  const runsWithHere = useRunsWithHere();
  const all = useApp((st) => st.projects);
  const inView = useApp(projectOfView);
  const projects = useMemo(() => all.filter((p) => p.root && !p.error), [all]);
  // The project you're in (or the list's); anywhere else Your Mac, first in the list: a sentinel can work on the Mac itself.
  const start = projectId === MAC_SCOPE || projects.some((p) => p.id === projectId) ? projectId! : (inView ?? MAC_SCOPE);
  const [project, setProject] = useState<string>(start ?? MAC_SCOPE);
  const [way, setWay] = useState<Way>(first);
  const [name, setName] = useState('');
  const [recipes, setRecipes] = useState<readonly Recipe[]>();
  const [busy, setBusy] = useState<string>();

  useEffect(() => {
    let alive = true;
    void a.act(() => a.api.recipes()).then((r) => alive && setRecipes(r ?? []));
    return () => {
      alive = false;
    };
  }, [a]);

  const where = project === MAC_SCOPE ? null : project;
  /** Runs on one of your computers (BLG-788): made there, opened at once. */
  // Sent there: the sheet closes; held (the computer named can't take it now): it stays, nothing made.
  const there = (what: WorkToStart): boolean => {
    const sent = sendToComputer(startDeps, where ?? undefined, undefined, what);
    if (sent === 'sent') close();
    return sent !== 'here';
  };
  const make = async (draft: SentinelDraft): Promise<string | void> => {
    if (there({ kind: 'sentinel', draft: { ...draft } })) return;
    const made = await a.act(() => a.create({ ...draft, projectId: where }, runsWithHere().runsWith));
    if (!made) return 'Couldn’t make it: see the message above';
    close();
    a.open(made.id);
  };
  /** A recipe: its sentinel filled in (paused), and the one that runs after it when it has one. */
  const pick = async (r: Recipe): Promise<void> => {
    if (busy) return;
    if (there({ kind: 'sentinel', draft: { ...r.sentinel }, ...(r.then ? { then: { draft: { ...r.then.sentinel }, on: r.then.on } } : {}) })) return;
    setBusy(r.id);
    const made = await a.act(() => a.create({ ...r.sentinel, projectId: where }, runsWithHere().runsWith));
    if (made && r.then) await a.act(() => a.create({ ...r.then!.sentinel, projectId: where, trigger: { kind: 'after', sentinelId: made.id, on: r.then!.on } }));
    setBusy(undefined);
    if (!made) return;
    close();
    a.open(made.id);
  };

  const projectName = project === MAC_SCOPE ? ASSISTANT_TITLE : projects.find((p) => p.id === project)?.name;
  return (
    <FormSheet
      title="New Sentinel"
      icon="sentinel"
      intro="A new one gets a name, a look and a chat of its own. It starts asleep: nothing runs until you turn it on."
      submitLabel={way === 'build' ? 'Make Sentinel' : 'Pick a Recipe'}
      canSubmit={way === 'build' && Boolean(name.trim())}
      width={640}
      onCancel={close}
      onSubmit={() => (way === 'build' ? make({ name: name.trim(), trigger: { kind: 'manual' }, steps: [] }) : undefined)}
    >
      <div className={s.sheetBody}>
        <div className={s.ways}>
          <Segmented<Way> label="How to make it" value={way} onChange={setWay} options={WAYS} />
        </div>
        <div className={s.row2}>
          <span className={s.label}>Project</span>
          <Popup
            label="Project"
            value={project}
            onChange={setProject}
            options={[{ value: MAC_SCOPE, label: 'Any project', description: `Not tied to one: anything on ${THIS_COMPUTER}` }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
          />
        </div>
        {/* Which computer it runs on (BLG-786). Only with a computer paired. */}
        <RunsOnRow project={project === MAC_SCOPE ? undefined : project} className={s.row2} alignClassName={s.label} />
        {way === 'recipe' ? (
          !recipes ? (
            <div className={s.empty}>Reading the recipes…</div>
          ) : (
            <div className={s.recipeLists}>
              {(
                [
                  ['Recipes', recipes.filter((r) => r.group !== 'numbers')],
                  ['Keep the numbers', recipes.filter((r) => r.group === 'numbers')],
                ] as const
              ).map(([label, list]) =>
                list.length ? (
                  <div key={label}>
                    {label !== 'Recipes' ? <div className={s.recipeGroup}>Numbers: they show on the sentinel’s page and your Dashboard</div> : null}
                    <div className={s.recipes} role="list" aria-label={label}>
                      {list.map((r) => (
                        <button key={r.id} type="button" role="listitem" className={s.recipe} aria-busy={busy === r.id} disabled={Boolean(busy)} onClick={() => void pick(r)} data-recipe={r.id}>
                          <Icon name={iconOf(r.icon)} size={14} />
                          <span className={s.recipeName}>{r.name}</span>
                          <span className={s.recipeWhen} title={recipeWhen(r)}>
                            {recipeWhen(r)}
                          </span>
                          <span className={s.recipeLine}>{r.line}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null,
              )}
            </div>
          )
        ) : (
          <Field label="Name" htmlFor="sentinel-name" hint={`In ${projectName ?? ASSISTANT_TITLE}; it runs when you press Run until you give it a schedule.`}>
            <TextInput id="sentinel-name" value={name} onChange={setName} maxLength={80} placeholder="Morning brief" data-autofocus />
          </Field>
        )}
      </div>
    </FormSheet>
  );
}
