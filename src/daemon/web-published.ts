import { START_PAGE } from '../shared/start-page.js';

/**
 * Whether the start page's site has this Beluga's page (docs/web.md, "The start page"). One built from its source, or a
 * release that isn't up yet, has none there: such a computer shows a Cloudflare link instead, by itself. Asked only when
 * somebody connects a phone, and kept for a while.
 */
const YES_MS = 6 * 60 * 60_000;
const NO_MS = 60_000;
const ASK_MS = 4_000;

export class Published {
  private last?: { readonly build: string; readonly yes: boolean; readonly until: number };
  constructor(
    private readonly site = START_PAGE,
    private readonly get: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async has(build: string | undefined): Promise<boolean> {
    if (!build || !/^[0-9a-f]{16}$/.test(build)) return false;
    if (this.last?.build === build && this.last.until > this.now()) return this.last.yes;
    const yes = await this.look(build);
    this.last = { build, yes, until: this.now() + (yes ? YES_MS : NO_MS) };
    return yes;
  }

  private async look(build: string): Promise<boolean> {
    try {
      const res = await this.get(`${this.site}/v/${build}/files.json`, { signal: AbortSignal.timeout(ASK_MS), redirect: 'error' });
      return res.ok && ((await res.json()) as { build?: unknown }).build === build;
    } catch {
      return false;
    }
  }
}
