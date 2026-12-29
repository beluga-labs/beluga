import { Icon } from '../components/Icon.js';
import { Tables } from '../onboarding/scenes/Tables.js';
import { type Act, Pointer, byText } from './Pointer.js';

/**
 * The README's table scene: the onboarding's, answered with a longer table, then a pointer tries
 * it out the way you would: sorts by MRR, steps to the next page, keeps only the Team plan and
 * searches for a customer. Each click and keystroke goes to the real table, which does the rest.
 */

const PLANS = ['Team', 'Pro', 'Starter'] as const;
const NAMES = ['Northwind', 'Acme Labs', 'Globex', 'Initech', 'Umbrella', 'Hooli', 'Stark Ind.', 'Wayne Co', 'Pied Piper', 'Vandelay', 'Soylent', 'Tyrell', 'Cyberdyne', 'Gringotts', 'Monarch', 'Oscorp', 'Wonka', 'Aperture', 'Dunder', 'Massive Dyn.', 'Hanso', 'Nakatomi', 'Prestige', 'Virtucon'];
const MRR = [480, 120, 960, 29, 240, 720, 1440, 99, 360, 59, 199, 640, 880, 149, 420, 79, 260, 540, 49, 1120, 300, 189, 69, 830];

const VIEW = JSON.stringify({
  type: 'table',
  title: 'Churned last month',
  summary: `subscriptions · ${NAMES.length} rows`,
  pageSize: 6,
  columns: [
    { key: 'customer', label: 'Customer' },
    { key: 'plan', label: 'Plan', type: 'badge' },
    { key: 'mrr', label: 'MRR', type: 'currency', currency: 'USD' },
    { key: 'left', label: 'Left on', type: 'date' },
  ],
  controls: [
    {
      id: 'plan',
      type: 'buttons',
      label: 'Plan',
      options: [{ label: 'All' }, ...PLANS.map((p) => ({ label: p, where: [{ key: 'plan', value: p }] }))],
    },
  ],
  data: NAMES.map((customer, i) => ({ customer, plan: PLANS[(i * 7) % 3], mrr: MRR[i], left: `2026-09-${String(1 + i).padStart(2, '0')}` })),
});

/** What the pointer does (the table lands at about 5 s). */
const ACTS: readonly Act[] = [
  { at: 6000, find: (r) => byText(r, 'th button', 'MRR'), then: 'click' },
  { at: 7800, find: (r) => r.querySelector<HTMLElement>('button[aria-label="Next Page"]'), then: 'click' },
  { at: 9600, find: (r) => byText(r, '[role="radio"]', 'Team'), then: 'click' },
  { at: 11_400, find: (r) => r.querySelector<HTMLElement>('input[aria-label="Search the rows"]'), then: { type: 'nak' } },
];
export function TablesTour() {
  return (
    <Tables
      view={VIEW}
      extra={<Pointer acts={ACTS} from={{ x: 520, y: 520 }} />}
      tip={
        <>
          <Icon name="hand" size={11} /> Sort, filter, search and page through it, right in the chat.
        </>
      }
    />
  );
}
