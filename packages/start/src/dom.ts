/** The little there is between this page and the DOM. Text goes in as text nodes only, so a computer's name is never markup. */

type Child = Node | string | undefined | false;
interface Props {
  readonly class?: string;
  readonly onclick?: () => void;
  /** Attributes, as they are. */
  readonly [name: string]: unknown;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name === 'onclick') el.addEventListener('click', value as () => void);
    else el.setAttribute(name, value === true ? '' : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== undefined && c !== false));
  return el;
}

const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  computer: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19.500h20"/>',
  more: '<path d="M5.500 12h.01M12 12h.01M18.500 12h.01"/>',
  eye: '<path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="off" d="M4 4l16 16"/>',
} as const;
export type Icon = keyof typeof ICONS;

/** One of the page's own icons, from constant markup. */
export function icon(name: Icon): HTMLElement {
  const el = h('span', { class: `icon ${name}`, 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name]}</svg>`;
  return el;
}

const NAME_MAX = 40;
/** A computer's name as it may be shown: one line, no control or direction marks, not longer than a name is. */
export function clip(name: string): string {
  const line = [...name.slice(0, 400).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu, ' ').replace(/\s+/g, ' ').trim()];
  return line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1).join('').trimEnd()}…` : line.join('');
}
/** Its name, kept from turning the words around it. */
export const nameOf = (computer: { readonly name: string } | undefined, none = 'Your computer'): HTMLElement => h('bdi', { class: 'name' }, (computer && clip(computer.name)) || none);

/** "8 seconds", "3 minutes". */
export function leftWords(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s <= 90) return `${s} second${s === 1 ? '' : 's'}`;
  return `${Math.ceil(s / 60)} minutes`;
}
