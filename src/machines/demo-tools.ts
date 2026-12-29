import type { SignInTarget } from '../shared/factory.js';
import type { FactoryTools, ToolAdd, ToolOffer, ToolRow } from '../shared/factory-tools.js';

/** The demo factory's tools: yours and its own, with a sign-in that ends by itself a moment after its page opened. */

const SIGN_IN_MS = 4_000;
const web = (name: string, label: string, url: string): ToolAdd => ({ name, label, config: { kind: 'web', url, headers: [] } });

export class DemoTools {
  private n = 10;
  private mine: ToolRow[] = [
    { id: 'tool-000000000001', name: 'supabase', label: 'Supabase', kind: 'web', state: 'ready', signedIn: true },
    { id: 'tool-000000000002', name: 'slack', label: 'Slack', kind: 'web', state: 'sign-in' },
    { id: 'tool-000000000003', name: 'sentry', label: 'Sentry', kind: 'program', state: 'values', missing: ['SENTRY_AUTH_TOKEN'] },
  ];
  private factory: ToolRow[] = [
    { id: 'tool-000000000004', name: 'linear', label: 'Linear', kind: 'web', state: 'ready', signedIn: true, forAll: true },
    { id: 'tool-000000000005', name: 'slack', label: 'Slack', kind: 'web', state: 'ready', signedIn: true },
  ];

  constructor(private readonly changed: () => void) {}

  list = (): FactoryTools => ({ v: 1, mine: this.mine, factory: this.factory });

  offers = (): ToolOffer[] => [
    { name: 'slack', label: 'Slack', add: web('slack', 'Slack', 'https://mcp.slack.com/mcp') },
    { name: 'figma', label: 'Figma', add: web('figma', 'Figma', 'https://mcp.figma.com/mcp') },
    { name: 'supabase', label: 'Supabase', add: web('supabase', 'Supabase', 'https://mcp.supabase.com/mcp') },
    { name: 'notes', label: 'Notes', stays: 'It reads files on your computer, so it stays there' },
  ];

  call(method: string, args: readonly unknown[]): unknown {
    const [, target, id] = args as [string, SignInTarget, string];
    const set = (side: SignInTarget, change: (rows: ToolRow[]) => ToolRow[]): { ok: true } => {
      this[side] = change(this[side]);
      this.changed();
      return { ok: true };
    };
    const patch = (side: SignInTarget, tool: string, change: (t: ToolRow) => ToolRow): { ok: true } => set(side, (rows) => rows.map((t) => (t.id === tool ? change(t) : t)));
    const signedOut = ({ signedIn: _s, ...t }: ToolRow): ToolRow => ({ ...t, state: 'sign-in' });
    switch (method.slice('factory.tools.'.length)) {
      case 'list':
        return this.list();
      case 'offers':
        return this.offers();
      case 'add': {
        const add = args[2] as ToolAdd;
        return set(target, (rows) => [...rows, { id: `tool-${String(++this.n).padStart(12, '0')}`, name: add.name, label: add.label, kind: add.config.kind, state: 'sign-in' }]);
      }
      case 'remove':
        return set(target, (rows) => rows.filter((t) => t.id !== id));
      case 'setOn':
        return patch(target, id, (t) => ({ ...t, state: args[3] === true ? (t.signedIn ? 'ready' : 'sign-in') : 'off' }));
      case 'setForAll':
        return patch('factory', String(args[1]), ({ forAll: _f, ...t }) => ({ ...t, ...(args[2] === true ? { forAll: true } : {}) }));
      case 'setValue':
        return patch(target, id, ({ missing: _m, ...t }) => ({ ...t, state: 'ready' }));
      case 'signIn':
        setTimeout(() => patch(target, id, (t) => ({ ...t, state: 'ready', signedIn: true })), SIGN_IN_MS).unref?.();
        return { url: 'https://example.com/authorize' };
      case 'signOut':
        return patch(target, id, signedOut);
      default:
        return { ok: true };
    }
  }
}
