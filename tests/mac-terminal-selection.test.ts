import { describe, expect, it } from 'vitest';
import { agentInput, selectionBox, setAgentInput, terminalBlock } from '../packages/mac/src/lib/terminal-selection.js';

const screen = { box: { left: 100, top: 50, right: 900, bottom: 450 }, cols: 80, rows: 20, viewportY: 100 };

describe('selectionBox', () => {
  it('covers the selected rows on screen', () => {
    const box = selectionBox({ start: { x: 3, y: 102 }, end: { x: 10, y: 104 } }, screen);
    expect(box).toEqual({ left: 100, right: 900, top: 90, bottom: 150 });
  });

  it('is one row tall for a word', () => {
    const box = selectionBox({ start: { x: 0, y: 100 }, end: { x: 5, y: 100 } }, screen);
    expect(box.bottom - box.top).toBe(20);
  });

  it('stays inside the terminal when the selection runs off screen', () => {
    const box = selectionBox({ start: { x: 0, y: 40 }, end: { x: 5, y: 500 } }, screen);
    expect(box.top).toBe(50);
    expect(box.bottom).toBe(450);
  });
});

describe('terminalBlock', () => {
  it('fences the text and keeps its spacing', () => {
    expect(terminalBlock('  a   b\nc')).toBe('```\n  a   b\nc\n```');
  });

  it('drops padding at line ends and blank lines around it', () => {
    expect(terminalBlock('\n\nerror: x    \r\n  at y   \n\n')).toBe('```\nerror: x\n  at y\n```');
  });

  it('uses a longer fence when the text has backticks', () => {
    expect(terminalBlock('see ```js')).toBe('````\nsee ```js\n````');
  });

  it('keeps the end of a long selection', () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n');
    const block = terminalBlock(lines);
    expect(block.length).toBeLessThan(4100);
    expect(block).toContain('line 1999');
    expect(block).not.toContain('line 0\n');
    expect(block.startsWith('```\n…\n')).toBe(true);
  });
});

describe('agent terminal paste target', () => {
  it('only removes its own', () => {
    const first = (): void => undefined;
    const second = (): void => undefined;
    const dropFirst = setAgentInput('ws1', first);
    setAgentInput('ws1', second);
    dropFirst();
    expect(agentInput('ws1')).toBe(second);
  });
});
