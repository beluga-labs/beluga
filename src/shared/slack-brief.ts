/**
 * A Slack brief read back for the screen (src/core/slack/brief.ts writes it). The brief is the
 * agent's prompt, with tags and a safety note for the agent; people see it as a card instead: who
 * asked and where, their words, the thread, the files and a link. Pure and browser-safe.
 */

export interface SlackBriefLine {
  /** Who wrote it. Absent: a note such as "(3 earlier messages left out)". */
  readonly who?: string;
  readonly text: string;
}

export interface SlackBriefFile {
  readonly who: string;
  readonly name: string;
  readonly kind: 'image' | 'text' | 'other';
}

export interface SlackBriefView {
  readonly asker: string;
  /** `#bugs`, or a DM. Absent on a follow-up. */
  readonly where?: string;
  readonly ask: string;
  readonly thread: readonly SlackBriefLine[];
  readonly files: readonly SlackBriefFile[];
  readonly link?: string;
  /** A later mention in a thread that already has this chat. */
  readonly followUp: boolean;
}

const FIRST = /^(.{1,80}?) asked you in Slack \(([^)\n]{1,120})\): ([^\n]*)$/;
const FOLLOW = /^(.{1,80}?) in Slack: ([^\n]*)$/;
/** A thread line's author: a short name before ": ". Anything else continues the message above. */
const AUTHOR = /^([^:\n]{1,60}): (.*)$/;
const IMAGE = /^(.+?)'s image (.+?): \[/;
const TEXT_FILE = /^--- (.+?)'s file (.+?) ---$/;
const OTHER_FILE = /^(.+?)'s file (.+?): not read \(/;

/** The lines between `<tag ...>` and `</tag>`, or none. */
function section(lines: readonly string[], tag: string): string[] {
  const start = lines.findIndex((l) => l === `<${tag}>` || l.startsWith(`<${tag}> `));
  if (start < 0) return [];
  const end = lines.indexOf(`</${tag}>`, start + 1);
  return end < 0 ? [] : lines.slice(start + 1, end);
}

function threadLines(raw: readonly string[]): SlackBriefLine[] {
  const seen = new Set<string>();
  return raw.reduce<SlackBriefLine[]>((out, line) => {
    if (/^\(\d+ earlier messages? left out\)$/.test(line)) return [...out, { text: line.slice(1, -1) }];
    const m = AUTHOR.exec(line);
    // "see: the log" inside a message isn't an author: one is the first line, a name already seen, or a capitalised name.
    if (m && (!out.length || seen.has(m[1]!) || /^[\p{Lu}\d]/u.test(m[1]!))) {
      seen.add(m[1]!);
      return [...out, { who: m[1]!, text: m[2]! }];
    }
    const last = out[out.length - 1];
    // A message that runs over more than one line.
    return last?.who ? [...out.slice(0, -1), { ...last, text: `${last.text}\n${line}` }] : out;
  }, []);
}

function fileLines(raw: readonly string[]): SlackBriefFile[] {
  const files: SlackBriefFile[] = [];
  let inText = '';
  for (const line of raw) {
    if (inText) {
      if (line === `--- end of ${inText} ---`) inText = '';
      continue;
    }
    const text = TEXT_FILE.exec(line);
    if (text) {
      files.push({ who: text[1]!, name: text[2]!, kind: 'text' });
      inText = text[2]!;
      continue;
    }
    const image = IMAGE.exec(line);
    if (image) files.push({ who: image[1]!, name: image[2]!, kind: 'image' });
    else {
      const other = OTHER_FILE.exec(line);
      if (other) files.push({ who: other[1]!, name: other[2]!, kind: 'other' });
    }
  }
  return files;
}

/** The brief as a card, or undefined when `text` isn't one. */
export function parseSlackBrief(text: string): SlackBriefView | undefined {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const head = lines[0] ?? '';
  const first = FIRST.exec(head);
  const follow = first ? undefined : FOLLOW.exec(head);
  if (!first && !follow) return undefined;
  const thread = threadLines(section(lines, 'slack_thread'));
  const files = fileLines(section(lines, 'slack_files'));
  // A follow-up of words alone is one line; one with more carries the note for the agent.
  if (follow && lines.length > 1 && !thread.length && !files.length) return undefined;
  const link = lines.find((l) => l.startsWith('Thread: https://'))?.slice('Thread: '.length).trim();
  const ask = first ? first[3]! : follow![2]!;
  return {
    asker: (first ?? follow)![1]!,
    ...(first ? { where: first[2]! } : {}),
    ask: ask.startsWith('(no words:') ? '' : ask,
    thread,
    files,
    ...(link ? { link } : {}),
    followUp: !first,
  };
}
