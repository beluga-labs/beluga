import { sameRepo } from '../../shared/repo-key.js';
import { type Dashboard, MAX_TILES, type Tile, tileSentinels } from './dashboard-model.js';
import type { StepProject } from './model.js';

/**
 * Which dashboard a whale's numbers go on when you say yes to them without naming one
 * (docs/sentinel-bots.md, Dashboards). Pure.
 */

/** Where a whale with no project goes: the dashboard Beluga makes by itself, or the one made for these. */
export const GENERAL_DASHBOARD = 'Overview';
const GENERAL_NAMES = ['Everything', GENERAL_DASHBOARD];

export interface Fitting {
  readonly whaleId: string;
  /** Its project's name; none: it works in no project. */
  readonly project?: string;
  /** The other whales of that project. */
  readonly siblings: ReadonlySet<string>;
  /** How many tiles it brings: a dashboard without the room is passed over. */
  readonly tiles: number;
}

/**
 * The one that shows this whale already; else the one that shows the most of its project's others;
 * else the one named after the project. None: a new one is made, as any other is about something else.
 */
export function fittingDashboard(dashboards: readonly Dashboard[], f: Fitting): Dashboard | undefined {
  const roomy = dashboards.filter((d) => d.tiles.length + f.tiles <= MAX_TILES);
  const names = (f.project === undefined ? GENERAL_NAMES : [f.project]).map(plainName);
  return (
    mostTiles(roomy, (t) => tileSentinels(t).includes(f.whaleId)) ??
    mostTiles(roomy, (t) => tileSentinels(t).some((id) => f.siblings.has(id))) ??
    roomy.find((d) => plainName(d.name) !== '' && names.includes(plainName(d.name)))
  );
}

/** The dashboard with the most such tiles (the first of equals), when one has any. */
function mostTiles(dashboards: readonly Dashboard[], counts: (t: Tile) => boolean): Dashboard | undefined {
  const scored = dashboards.map((d) => ({ d, n: d.tiles.filter(counts).length })).filter((x) => x.n > 0);
  return scored.reduce<(typeof scored)[number] | undefined>((best, x) => (best && best.n >= x.n ? best : x), undefined)?.d;
}

/** "My-App" and "my app" are the same name. */
const plainName = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether two whales work in one project: one repository however its address is written, else one name. */
export const sameWork = (a: StepProject | undefined, b: StepProject): boolean => a !== undefined && (a.origin && b.origin ? sameRepo(a.origin, b.origin) : a.name === b.name);
