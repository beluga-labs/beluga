/**
 * Text selected in a terminal, for the selection bar (BLG-1236): where it is on screen and how it
 * goes into the chat. xterm keeps its own selection (not the page's), so the terminal reports it.
 */
import type { Box } from './selection-bar.js';

/** The event a terminal sends when its selection settles (detail) or goes away (no detail). */
export const TERM_SELECTION_EVENT = 'beluga:term-selection';

export interface TermSelection {
  readonly text: string;
  readonly box: Box;
  /** Where the pointer let go, across the window. */
  readonly x: number;
}

/** A selection's ends in the buffer (xterm's getSelectionPosition: 0-based columns and rows). */
export interface BufferRange {
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
}

/** The terminal's screen: its box in the window, its size in cells and the first row it shows. */
export interface TermScreen {
  readonly box: Box;
  readonly cols: number;
  readonly rows: number;
  readonly viewportY: number;
}

/** Longer than this is cut, keeping its end (where an error's last lines are). */
const BLOCK_MAX = 4000;

/**
 * The box the selected rows fill on screen, kept inside the terminal (a selection that runs above
 * or below what's shown ends at its edge).
 */
export function selectionBox(range: BufferRange, screen: TermScreen): Box {
  const rowH = (screen.box.bottom - screen.box.top) / Math.max(1, screen.rows);
  const clamp = (row: number): number => Math.min(screen.rows, Math.max(0, row));
  const first = clamp(range.start.y - screen.viewportY);
  const last = clamp(range.end.y - screen.viewportY + 1);
  return { left: screen.box.left, right: screen.box.right, top: screen.box.top + first * rowH, bottom: screen.box.top + Math.max(first + 1, last) * rowH };
}

/** Terminal text as a fenced code block: spacing kept, padding at line ends dropped, a long one cut. */
export function terminalBlock(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  let body = lines.join('\n');
  if (body.length > BLOCK_MAX) body = `…${body.slice(body.length - BLOCK_MAX).replace(/^[^\n]*\n/, '\n')}`;
  // A fence longer than any run of backticks inside, so the block can't end early.
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${body}\n${fence}`;
}

/** Where the agent's own terminal takes pasted text, per worktree (terminal mode has no message box). */
const agentInputs = new Map<string, (text: string) => void>();

export function setAgentInput(wsId: string, paste: (text: string) => void): () => void {
  agentInputs.set(wsId, paste);
  // Only its own: a terminal made again since then keeps its place.
  return () => void (agentInputs.get(wsId) === paste && agentInputs.delete(wsId));
}

export function agentInput(wsId: string): ((text: string) => void) | undefined {
  return agentInputs.get(wsId);
}
