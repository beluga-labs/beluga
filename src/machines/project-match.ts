import { sameRepo } from '../shared/repo-key.js';

/**
 * Which of a computer's projects is the one that work comes from: the same repository by its address,
 * else the same name. Two that have an address each, and not the same one, only share a name.
 * `originOf`: the address of one whose own record says none. Browser-safe.
 */
export async function matchProject<P extends { readonly id: string; readonly name: string; readonly origin?: string }>(projects: readonly P[], want: { readonly name: string; readonly origin?: string }, originOf: (id: string) => Promise<string | null | undefined>): Promise<P | undefined> {
  const { origin } = want;
  const known = origin ? projects.find((p) => p.origin && sameRepo(p.origin, origin)) : undefined;
  if (known) return known;
  for (const p of projects) {
    if (p.name !== want.name) continue;
    if (!origin) return p;
    const theirs = p.origin ?? (await originOf(p.id).catch(() => null)) ?? undefined;
    if (!theirs || sameRepo(theirs, origin)) return p;
  }
  return undefined;
}
