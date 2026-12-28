import { describe, expect, it, vi } from 'vitest';
import { showUndo, undoMark, undoNow } from '../packages/mac/src/lib/undo.js';

describe('which action Undo takes back', () => {
  it('the last you did, not the last to finish', () => {
    const [archive, settle] = [vi.fn(), vi.fn()];
    const archiving = undoMark();
    showUndo('Settled B', settle);
    showUndo('Archived A', archive, { since: archiving });
    undoNow();
    undoNow();
    expect([settle, archive].map((f) => f.mock.calls.length)).toEqual([1, 0]);
    const [first, second] = [undoMark(), undoMark()];
    const [a, b] = [vi.fn(), vi.fn()];
    showUndo('Archived A', a, { since: first });
    showUndo('Archived B', b, { since: second });
    undoNow();
    expect([a, b].map((f) => f.mock.calls.length)).toEqual([0, 1]);
  });
});
