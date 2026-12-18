import { describe, expect, it } from 'vitest';
import { slackBrief } from '../src/core/slack/brief.js';
import { parseSlackBrief } from '../src/shared/slack-brief.js';

describe('parseSlackBrief', () => {
  it('reads back what slackBrief writes', () => {
    const text = slackBrief({
      ask: 'fix the login',
      asker: 'Kayra',
      where: '#beluga',
      thread: [
        { who: 'Kayra', text: 'login is broken', ts: '1' },
        { who: 'Beluga', text: 'Starting…', ts: '2', bot: true },
        { who: 'Mia', text: 'same here\nsee: the log', ts: '3' },
      ],
      link: 'https://x.slack.com/archives/C1/p1',
    });
    expect(parseSlackBrief(text)).toEqual({
      asker: 'Kayra',
      where: '#beluga',
      ask: 'fix the login',
      thread: [
        { who: 'Kayra', text: 'login is broken' },
        { who: 'Mia', text: 'same here\nsee: the log' },
      ],
      files: [],
      link: 'https://x.slack.com/archives/C1/p1',
      followUp: false,
    });
  });

  it('reads files and a left-out gap', () => {
    const text = [
      'Kayra asked you in Slack (a DM): (no words: look at the thread and do what it needs)',
      '',
      'note',
      '',
      '<slack_thread>',
      'Kayra: first',
      '(2 earlier messages left out)',
      'Mia: last',
      '</slack_thread>',
      '',
      '<slack_files>',
      "Mia's image shot.png: [shot.png](/tmp/shot.png)",
      "--- Kayra's file a.txt ---",
      'Bob: not a message',
      '--- end of a.txt ---',
      "Mia's file b.zip: not read (too big)",
      '</slack_files>',
    ].join('\n');
    const view = parseSlackBrief(text)!;
    expect(view.ask).toBe('');
    expect(view.thread).toEqual([{ who: 'Kayra', text: 'first' }, { text: '2 earlier messages left out' }, { who: 'Mia', text: 'last' }]);
    expect(view.files.map((f) => `${f.kind}:${f.name}`)).toEqual(['image:shot.png', 'text:a.txt', 'other:b.zip']);
  });

  it('leaves ordinary messages alone', () => {
    expect(parseSlackBrief('fix the login bug')).toBeUndefined();
    expect(parseSlackBrief('Mia in Slack: hi\nand more words')).toBeUndefined();
    expect(parseSlackBrief('Mia in Slack: hi')?.followUp).toBe(true);
  });
});
