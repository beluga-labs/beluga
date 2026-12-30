import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import { type PlaceView, canRun } from '@beluga/core/sentinel/needs.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Icon } from '../../components/Icon.js';
import { Button, IconButton } from '../../components/ui.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { thisComputer, upFirst } from '../../lib/os-words.js';
import { placeMark } from '../../machines/MachineMark.js';
import { useMachines } from '../../machines/use-machines.js';
import { Blocks } from './Blocks.js';
import { CoverTalk } from './CoverTalk.js';
import { usePlaces } from './use-places.js';
import s from './places.module.css';

/**
 * Where my whales run (docs/machines.md), at the end of the Pod page: your computers and factories in
 * order, the first one that is on runs them. Drag a row, or its arrow keys. Each says how many of your
 * whales can run there, and Fix… what the others lack. With one place alone there is nothing to say.
 */
export function WhalePlaces() {
  const { view, setOrder } = usePlaces();
  const { home } = useBeluga();
  const machines = useMachines(home);
  const ending = useApp((st) => st.sentinel.cover?.ending);
  const covers = useApp((st) => st.sentinel.cover?.id);
  /** What you just made of it, until the daemon has it. */
  const [mine, setMine] = useState<readonly string[]>();
  const [open, setOpen] = useState<string>();
  const [held, setHeld] = useState<string>();
  const rows = useRef(new Map<string, HTMLLIElement>());
  if (!view || (view.places.length < 2 && !view.more.length)) return null;
  const ids = mine ?? view.places.map((p) => p.id);
  const places = ids.flatMap((id) => view.places.find((p) => p.id === id) ?? []);

  const save = (next: readonly string[]): void => {
    setMine(next);
    void setOrder(next).finally(() => setMine(undefined));
  };
  const to = (list: readonly string[], id: string, at: number): readonly string[] => {
    const rest = list.filter((x) => x !== id);
    return [...rest.slice(0, at), id, ...rest.slice(at)];
  };
  const step = (id: string, by: -1 | 1): void => {
    const at = ids.indexOf(id) + by;
    if (at >= 0 && at < ids.length) save(to(ids, id, at));
  };
  const onKey = (id: string) => (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    step(id, e.key === 'ArrowUp' ? -1 : 1);
  };
  const drag = (id: string) => (e: PointerEvent<HTMLButtonElement>): void => {
    if (e.button !== 0) return;
    // On the window: the row itself moves in the list while it is held.
    e.preventDefault();
    e.currentTarget.focus();
    setHeld(id);
    let now = ids;
    const move = (ev: globalThis.PointerEvent): void => {
      // Its place is after every row whose middle is above the pointer.
      const above = now.filter((x) => x !== id && ((r) => r !== undefined && r.top + r.height / 2 < ev.clientY)(rows.current.get(x)?.getBoundingClientRect())).length;
      const next = to(now, id, above);
      if (next.join() === now.join()) return;
      now = next;
      setMine(next);
    };
    const end = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setHeld(undefined);
      if (now.join() === ids.join()) setMine(undefined);
      else save(now);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const menu = (p: PlaceView, at: number): ActionItem[] => [
    { label: 'Move Up', disabled: at === 0, onSelect: () => step(p.id, -1) },
    { label: 'Move Down', disabled: at === places.length - 1, onSelect: () => step(p.id, 1) },
    ...(p.kind === 'factory' ? [{ label: 'Remove', separate: true, hint: `${p.name} runs none of your whales then, except those that live there`, onSelect: () => save(ids.filter((x) => x !== p.id)) }] : []),
  ];
  const add: ActionItem[] = view.more.map((f) => ({ label: f.name, icon: 'factory', ...(f.why ? { disabled: true, hint: f.why } : {}), onSelect: () => save([...ids, f.id]) }));
  const total = view.whales.length;

  return (
    <section className={s.places} aria-label="Where my whales run" data-whale-places={view.auto ? 'auto' : 'set'}>
      <header>
        <h3>Where my whales run</h3>
        <span>The first one that is on runs them</span>
      </header>
      <ol>
        {places.map((p, at) => {
          const can = canRun(view, p);
          const machine = machines.find((m) => m.id === p.id);
          const shows = p.known && total > 0 && !p.idle;
          return (
            <li key={p.id} ref={(el) => void (el ? rows.current.set(p.id, el) : rows.current.delete(p.id))} data-place={p.name} data-held={held === p.id || undefined}>
              <div className={s.row}>
                <button type="button" className={s.grip} aria-label={`Move ${p.name}. Place ${at + 1} of ${places.length}`} title="Drag, or use the arrow keys" onPointerDown={drag(p.id)} onKeyDown={onKey(p.id)}>
                  <Icon name="rows" size={13} />
                </button>
                <span className={s.number}>{at + 1}</span>
                <span className={s.mark}>
                  {p.kind === 'factory' ? <Icon name="factory" size={16} /> : p.kind === 'here' ? placeMark(undefined, 16) : machine ? placeMark(machine, 16) : <Icon name="laptop" size={16} />}
                </span>
                <div className={s.words}>
                  <div className={s.name}>
                    <span translate="no">{p.kind === 'here' ? upFirst(thisComputer()) : p.name}</span>
                  </div>
                  <div className={s.line} data-off={!p.on || undefined}>
                    {p.line}
                    {shows ? ` · ${can === total ? (total === 1 ? 'your whale can run here' : `all ${total} whales can run here`) : `${can} of ${total} whales can run here`}` : null}
                  </div>
                </div>
                {shows && p.blocks.length ? (
                  <Button size="small" variant={can < total ? undefined : 'quiet'} aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? undefined : p.id)}>
                    {open === p.id ? 'Close' : can < total ? 'Fix…' : 'Look…'}
                  </Button>
                ) : null}
                <ActionsDropdown items={menu(p, at)}>
                  <IconButton icon="more" label={`More for ${p.name}`} />
                </ActionsDropdown>
              </div>
              {open === p.id && shows ? <Blocks place={p} blocks={p.blocks} /> : null}
              {p.id === covers ? <CoverTalk className={s.talk!} /> : null}
            </li>
          );
        })}
      </ol>
      {ending ? <p className={s.ending}>{ending}.</p> : null}
      {add.length ? (
        <div className={s.foot}>
          <ActionsDropdown items={add} align="start">
            <Button size="small" variant="quiet" icon="plus">
              Add a Place
            </Button>
          </ActionsDropdown>
        </div>
      ) : null}
    </section>
  );
}
