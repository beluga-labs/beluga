/**
 * Jira keeps an issue's description as an Atlassian Document (ADF, JSON), the board as Markdown.
 * This turns one into the other for what briefs hold: paragraphs, headings, bullet and numbered
 * lists, checklists ("- [ ]", Jira's action items), code blocks, quotes and rules, with bold,
 * italic, inline code and links. Anything else in a Jira description comes over as its text.
 * The two need not round-trip to the byte: sync compares each side with how it last saw it.
 */

export interface AdfNode {
  readonly type: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly marks?: ReadonlyArray<{ readonly type: string; readonly attrs?: Readonly<Record<string, unknown>> }>;
  readonly content?: readonly AdfNode[];
}

export interface AdfDoc extends AdfNode {
  readonly type: 'doc';
  readonly version: 1;
  readonly content: readonly AdfNode[];
}

// ---- Markdown → ADF

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^)\s]+\))|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/;

/** One line of Markdown as ADF text nodes, with their marks. */
export function inlineToAdf(text: string): AdfNode[] {
  const out: AdfNode[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) {
      out.push({ type: 'text', text: rest });
      break;
    }
    if (m.index) out.push({ type: 'text', text: rest.slice(0, m.index) });
    const [whole, code, bold, link] = m;
    if (code) out.push({ type: 'text', text: code.slice(1, -1), marks: [{ type: 'code' }] });
    else if (bold) out.push({ type: 'text', text: bold.slice(2, -2), marks: [{ type: 'strong' }] });
    else if (link) {
      const at = link.indexOf('](');
      out.push({ type: 'text', text: link.slice(1, at), marks: [{ type: 'link', attrs: { href: link.slice(at + 2, -1) } }] });
    } else out.push({ type: 'text', text: whole.slice(1, -1), marks: [{ type: 'em' }] });
    rest = rest.slice(m.index + whole.length);
  }
  return out.filter((n) => n.text);
}

const para = (text: string): AdfNode => ({ type: 'paragraph', content: inlineToAdf(text) });

let ids = 0;
const localId = (): string => `b${(++ids).toString(36)}`;

/** Markdown (a brief) as an ADF document. */
export function markdownToAdf(markdown: string): AdfDoc {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const content: AdfNode[] = [];
  let i = 0;
  const take = (re: RegExp): string[] => {
    const got: string[] = [];
    while (i < lines.length && re.test(lines[i]!)) got.push(lines[i++]!);
    return got;
  };
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      i++;
      const code: string[] = [];
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      content.push({ type: 'codeBlock', ...(fence[1] ? { attrs: { language: fence[1] } } : {}), content: code.length ? [{ type: 'text', text: code.join('\n') }] : [] });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      content.push({ type: 'heading', attrs: { level: heading[1]!.length }, content: inlineToAdf(heading[2]!) });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      content.push({ type: 'rule' });
      i++;
      continue;
    }
    if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(line)) {
      const items = take(/^\s*[-*+]\s+\[[ xX]\]\s/).map((l) => {
        const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(l)!;
        return { type: 'taskItem', attrs: { localId: localId(), state: m[1] === ' ' ? 'TODO' : 'DONE' }, content: inlineToAdf(m[2]!) };
      });
      content.push({ type: 'taskList', attrs: { localId: localId() }, content: items });
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = take(/^\s*[-*+]\s+(?!\[[ xX]\]\s)/).map((l) => ({ type: 'listItem', content: [para(l.replace(/^\s*[-*+]\s+/, ''))] }));
      content.push({ type: 'bulletList', content: items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = take(/^\s*\d+[.)]\s+/).map((l) => ({ type: 'listItem', content: [para(l.replace(/^\s*\d+[.)]\s+/, ''))] }));
      content.push({ type: 'orderedList', content: items });
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoted = take(/^>\s?/).map((l) => l.replace(/^>\s?/, ''));
      content.push({ type: 'blockquote', content: [para(quoted.join(' '))] });
      continue;
    }
    // A paragraph: lines up to a blank one or another kind of block.
    const text: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(```|#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>)/.test(lines[i]!)) text.push(lines[i++]!.trim());
    if (!text.length) text.push(lines[i++]!.trim());
    content.push({ type: 'paragraph', content: text.flatMap((t, n) => [...(n ? [{ type: 'hardBreak' }] : []), ...inlineToAdf(t)]) });
  }
  return { type: 'doc', version: 1, content };
}

// ---- ADF → Markdown

/** Text nodes back into one line of Markdown, with their marks. */
export function inlineToMarkdown(nodes: readonly AdfNode[] | undefined): string {
  return (nodes ?? [])
    .map((n) => {
      if (n.type === 'hardBreak') return '\n';
      if (n.type === 'mention') return String(n.attrs?.text ?? '@someone');
      if (n.type === 'emoji') return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
      if (n.type === 'inlineCard') return String(n.attrs?.url ?? '');
      if (n.type !== 'text') return inlineToMarkdown(n.content);
      let text = n.text ?? '';
      const marks = n.marks ?? [];
      if (marks.some((m) => m.type === 'code')) return `\`${text}\``;
      if (marks.some((m) => m.type === 'strong')) text = `**${text}**`;
      if (marks.some((m) => m.type === 'em')) text = `*${text}*`;
      const link = marks.find((m) => m.type === 'link');
      if (link && typeof link.attrs?.href === 'string') text = `[${text}](${link.attrs.href})`;
      return text;
    })
    .join('');
}

function blockToMarkdown(node: AdfNode, depth: number): string {
  const pad = '  '.repeat(depth);
  switch (node.type) {
    case 'paragraph':
      return inlineToMarkdown(node.content);
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 2)))} ${inlineToMarkdown(node.content)}`;
    case 'bulletList':
      return (node.content ?? []).map((item) => `${pad}- ${itemToMarkdown(item, depth)}`).join('\n');
    case 'orderedList':
      return (node.content ?? []).map((item, n) => `${pad}${n + 1}. ${itemToMarkdown(item, depth)}`).join('\n');
    case 'taskList':
      return (node.content ?? []).map((item) => (item.type === 'taskList' ? blockToMarkdown(item, depth + 1) : `${pad}- [${item.attrs?.state === 'DONE' ? 'x' : ' '}] ${inlineToMarkdown(item.content)}`)).join('\n');
    case 'codeBlock':
      return `\`\`\`${typeof node.attrs?.language === 'string' ? node.attrs.language : ''}\n${(node.content ?? []).map((t) => t.text ?? '').join('')}\n\`\`\``;
    case 'blockquote':
      return (node.content ?? []).map((b) => `> ${blockToMarkdown(b, 0)}`).join('\n');
    case 'rule':
      return '---';
    default:
      // A panel, a table, media…: its words.
      return node.content ? docBlocks(node.content, depth) : inlineToMarkdown([node]);
  }
}

/** A list item: its first paragraph on the bullet's line, anything nested under it. */
function itemToMarkdown(item: AdfNode, depth: number): string {
  const [first, ...rest] = item.content ?? [];
  const head = first ? (first.type === 'paragraph' ? inlineToMarkdown(first.content) : blockToMarkdown(first, depth + 1)) : '';
  const nested = rest.map((b) => blockToMarkdown(b, depth + 1)).filter(Boolean);
  return [head, ...nested].join('\n');
}

const docBlocks = (blocks: readonly AdfNode[], depth: number): string =>
  blocks
    .map((b) => blockToMarkdown(b, depth))
    .filter((t) => t.trim())
    .join('\n\n');

/** An ADF document (or nothing, or plain text from an older API) as Markdown. */
export function adfToMarkdown(doc: unknown): string {
  if (typeof doc === 'string') return doc;
  if (!doc || typeof doc !== 'object' || !Array.isArray((doc as AdfNode).content)) return '';
  return docBlocks((doc as AdfNode).content!, 0).trim();
}
