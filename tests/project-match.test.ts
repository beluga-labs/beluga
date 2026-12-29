import { describe, expect, it } from 'vitest';
import { matchProject } from '../src/machines/project-match.js';

/** Which project on another computer is this one. */
describe('matchProject', () => {
  const none = async (): Promise<null> => null;

  it('takes the same repository whatever it is called, and never another one with the same name', async () => {
    const there = [{ id: 'a', name: 'app', origin: 'git@github.com:other/app.git' }, { id: 'b', name: 'my-app', origin: 'https://github.com/me/app' }];
    expect((await matchProject(there, { name: 'app', origin: 'git@github.com:me/app.git' }, none))?.id).toBe('b');
    expect(await matchProject(there.slice(0, 1), { name: 'app', origin: 'git@github.com:me/app.git' }, none)).toBeUndefined();
    expect(await matchProject([{ id: 'a', name: 'app' }], { name: 'app', origin: 'git@github.com:me/app.git' }, async () => 'git@github.com:other/app.git')).toBeUndefined();
  });

  it('goes by the name when one side has no address to tell', async () => {
    expect((await matchProject([{ id: 'a', name: 'app' }], { name: 'app', origin: 'git@github.com:me/app.git' }, none))?.id).toBe('a');
    expect((await matchProject([{ id: 'a', name: 'app', origin: 'git@github.com:me/app.git' }], { name: 'app' }, none))?.id).toBe('a');
  });
});
