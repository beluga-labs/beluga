import { describe, expect, it } from 'vitest';
import { slackBrief } from '../src/core/slack/brief.js';
import { likelyProjects, nameWords } from '../src/core/slack/likely.js';
import { placeFor } from '../src/core/slack/work.js';

/** A Slack mention starts a chat that picks the project (docs/slack.md, Which project). */

const RATEL = ['ratel', 'ratel-sdk', 'ratel-platform', 'ratel-website', 'beluga'];
const base = { thread: '', channel: 'C1', channels: {}, defaultProject: null, projects: RATEL };

describe('likely projects', () => {
  it('splits names into words', () => {
    expect(nameWords('ratel-sdk')).toEqual(['ratel', 'sdk']);
    expect(nameWords('RatelPlatform')).toEqual(['ratel', 'platform']);
  });

  it('reads “ratel sdk” as ratel-sdk, and a rare word as a hint', () => {
    expect(likelyProjects({ ...base, ask: 'the ratel sdk throws on retry' })[0]).toEqual({ name: 'ratel-sdk', why: 'named in the ask' });
    const got = likelyProjects({ ...base, ask: 'the sdk throws on retry' });
    expect(got[0]).toEqual({ name: 'ratel-sdk', why: 'matches: sdk' });
    expect(got.map((g) => g.name)).not.toContain('beluga');
  });

  it('puts a named project first, then the channel’s, and lists nothing when nothing fits', () => {
    const got = likelyProjects({ ...base, ask: 'fix the docs page in ratel-website', channels: { C1: 'ratel-platform' } });
    expect(got.slice(0, 2).map((g) => g.name)).toEqual(['ratel-website', 'ratel-platform']);
    expect(likelyProjects({ ...base, ask: 'pause my sentinels' })).toEqual([]);
  });

  it('uses words from the thread when the ask has none', () => {
    expect(likelyProjects({ ...base, ask: 'can you fix this?', thread: 'Alert: platform deploy failed' })[0]?.name).toBe('ratel-platform');
  });
});

describe('where a mention goes', () => {
  it('is a chat whenever one can be made, even when a project is named', () => {
    expect(placeFor('fix it in beluga', 'C1', { channels: {}, defaultProject: null }, RATEL, true)).toBe('chat');
    expect(placeFor('fix it in beluga', 'C1', { channels: {}, defaultProject: null }, RATEL, false)).toEqual({ project: 'beluga' });
  });

  it('gives the chat the likely projects and tells it to ask when unsure', () => {
    const brief = slackBrief({ ask: 'sdk bug', asker: 'Mia', where: '#bugs', thread: [], place: 'chat', likely: [{ name: 'ratel-sdk', why: 'matches: sdk' }], projects: RATEL });
    expect(brief).toContain('- ratel-sdk (matches: sdk)');
    expect(brief).toContain('ask Mia which one first');
    expect(brief).toContain('Other projects here: ratel, ratel-platform, ratel-website, beluga.');
  });
});
