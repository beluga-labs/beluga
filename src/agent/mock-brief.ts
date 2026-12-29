import type { RequestBrief } from '../shared/request-brief.js';
import { onlyLooks } from './only-looks.js';
import type { BriefAsk } from './request-brief.js';

/** What the demo's Claude says a friend's request comes down to, by what it asks for. */
const SCRIPTS: ReadonlyArray<{ readonly match: RegExp; readonly brief: (from: string) => RequestBrief }> = [
  {
    match: /screenshot/i,
    brief: (from) => ({ what: 'see a picture of your screen', effects: ['Your agent takes one picture of your screen, as it is then.', `${from} gets that picture.`], changes: false, steps: ['Take one screenshot of the desktop', `Send it to ${from}`] }),
  },
  {
    match: /auth|session/i,
    brief: (from) => ({ what: 'know what your sign-in code answers when a session has expired', effects: ['Nothing on your computer changes.', `${from} gets the status code and one line about it.`], changes: false, steps: ['Read the sign-in code', 'Find what it answers for an expired session', `Tell ${from}`] }),
  },
  {
    match: /test/i,
    brief: (from) => ({ what: 'run your project’s tests', effects: ['The tests run on your computer and can write files as they go.', `${from} gets the results.`], changes: true, steps: ['Run the tests', `Send the results to ${from}`] }),
  },
];

export function mockBrief(ask: BriefAsk): RequestBrief {
  const script = SCRIPTS.find((s) => s.match.test(ask.text));
  if (script) return script.brief(ask.from);
  const looks = ask.kind === 'run' && onlyLooks(ask.text);
  return looks
    ? { what: 'look something up on your computer', effects: ['Nothing on your computer changes.', `${ask.from} gets what it finds.`], changes: false, steps: ['Look it up', `Send it to ${ask.from}`] }
    : { what: ask.kind === 'run' ? 'run a command on your computer' : 'have your agent do some work', effects: ['It can change files on your computer.', `${ask.from} gets a summary of what was done.`], changes: true, steps: ['Do the work', `Tell ${ask.from} how it went`] };
}
