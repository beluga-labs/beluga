import { type BringProject, MAX_BRING, projectsTagged } from '../shared/bring.js';
import { publicOrigin } from '../shared/repo-key.js';
import { git } from '../workspaces/git.js';

/**
 * The sender's side of an @mentioned project in a factory chat: this computer knows the project, the
 * factory may not, so the message goes with its git address (door.ts). Only a project the words tag
 * is ever said, and only its address and how much work isn't pushed.
 */

const GIT_MS = 5_000;
/** The counts are a courtesy: a huge repository's message doesn't wait long for them. */
const COUNT_MS = 2_000;

export interface MentionedDeps {
  readonly projects: () => ReadonlyArray<{ readonly name: string; readonly root: string }>;
  /** Friends' tags without the @: "@mia" is Mia, even with a project called mia. */
  readonly friends: () => readonly string[];
}

/** An address the factory may clone: https or ssh, with no password in it (ssh keeps its user). */
function sendable(origin: string): string | undefined {
  if (/^ssh:\/\//i.test(origin)) {
    try {
      const url = new URL(origin);
      url.password = '';
      return url.toString();
    } catch {
      return undefined;
    }
  }
  const clean = publicOrigin(origin);
  return clean && !/^(?:http|git):\/\//i.test(clean) ? clean : undefined;
}

const countOf = async (work: Promise<string>, read: (out: string) => number): Promise<number | undefined> => {
  try {
    return read(await work);
  } catch {
    return undefined;
  }
};

async function describe(p: { readonly name: string; readonly root: string }): Promise<BringProject> {
  const [origin, changed, unpushed] = await Promise.all([
    git(p.root, ['remote', 'get-url', 'origin'], GIT_MS).then((o) => sendable(o.trim()), () => undefined),
    countOf(git(p.root, ['status', '--porcelain'], COUNT_MS), (o) => o.split('\n').filter(Boolean).length),
    countOf(git(p.root, ['rev-list', '--count', 'HEAD', '--not', '--remotes'], COUNT_MS), (o) => Number(o.trim()) || 0),
  ]);
  return { name: p.name, ...(origin ? { origin } : {}), ...(changed ? { changed } : {}), ...(unpushed ? { unpushed } : {}) };
}

/** The projects here that `text` tags. */
export function taggedHere(text: string, deps: MentionedDeps): { readonly name: string; readonly root: string }[] {
  const here = deps.projects().filter((p) => p.root);
  return projectsTagged(text, here.map((p) => p.name), deps.friends()).slice(0, MAX_BRING).map((name) => here.find((p) => p.name === name)!);
}

/** The projects here that `text` tags, ready to go with it; undefined: it tags none. */
export function mentionedProjects(text: string, deps: MentionedDeps): Promise<BringProject[]> | undefined {
  const tagged = taggedHere(text, deps);
  return tagged.length ? Promise.all(tagged.map(describe)) : undefined;
}
