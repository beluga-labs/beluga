import { describe, expect, it } from 'vitest';
import { RunSlots, inTurn, whileWaiting } from '../src/core/low-bandwidth/run-slots.js';
import { waitFor } from './helpers.js';

describe('run slots', () => {
  it('counts only the turns in line, and lends no slot, when the mode is off', async () => {
    const slots = new RunSlots(() => 1, () => false);
    slots.take(true);
    expect(slots.full).toBe(false);
    const turn = slots.take();
    expect(slots.full).toBe(true);
    await turn.whileWaiting(async () => expect(slots.full).toBe(true));
    turn.release();
    turn.release();
    expect(slots.running).toBe(0);
  });

  it('one at a time: a turn that waits for another lets it run, and is back before anything new', async () => {
    const slots = new RunSlots(() => 10, () => true);
    const parent = slots.take(true);
    expect(slots.full).toBe(true);
    let answered = (): void => undefined;
    const tool = inTurn(parent, () => whileWaiting(() => new Promise<void>((resolve) => (answered = resolve))));
    expect(slots.full).toBe(false);
    const child = slots.take();
    answered();
    let back = false;
    void tool.then(() => (back = true));
    await Promise.resolve();
    child.release();
    // The child is gone, but the parent's place is kept.
    await waitFor(() => back || slots.full);
    expect(slots.full).toBe(true);
    await tool;
    expect(slots.running).toBe(1);
    parent.release();
    expect(slots.full).toBe(false);
  });

  it('two waits of one turn give back and take one slot; a stopped turn takes none', async () => {
    const slots = new RunSlots(() => 10, () => true);
    const turn = slots.take();
    const ends: Array<() => void> = [];
    const wait = (): Promise<void> => turn.whileWaiting(() => new Promise<void>((resolve) => ends.push(resolve)));
    const both = [wait(), wait()];
    expect(slots.running).toBe(0);
    ends[0]!();
    await both[0];
    expect(slots.running).toBe(0);
    ends[1]!();
    await both[1];
    expect(slots.running).toBe(1);
    const last = wait();
    turn.release();
    ends[2]!();
    await last;
    expect(slots.running).toBe(0);
  });

  it('a turn that waited already when the mode came on holds no slot, and none is left behind', async () => {
    let single = false;
    const slots = new RunSlots(() => 10, () => single);
    const asks = slots.take();
    let answer = (): void => undefined;
    const waits = asks.whileWaiting(() => new Promise<void>((resolve) => (answer = resolve)));
    single = true;
    expect(slots.full).toBe(false);
    const other = slots.take();
    answer();
    other.release();
    await waits;
    expect(slots.running).toBe(1);
    const again = asks.whileWaiting(() => new Promise<void>((resolve) => (answer = resolve)));
    asks.release();
    answer();
    await again;
    single = false;
    expect(slots.running).toBe(0);
  });

  it('a chat that asks while its slot is given back does not hold the only slot when the mode comes on', async () => {
    let single = false;
    const slots = new RunSlots(() => 10, () => single);
    // It answered, and its background agents still work: its slot went back. Then one of them asks.
    const open = slots.take();
    open.release();
    let answer = (): void => undefined;
    const asks = open.whileWaiting(() => new Promise<void>((resolve) => (answer = resolve)));
    single = true;
    open.again();
    expect(slots.full).toBe(false);
    answer();
    await asks;
    expect(slots.running).toBe(1);
    open.release();
    expect(slots.running).toBe(0);
  });

  it('two waits of one turn that both come back while another works go on together', async () => {
    const slots = new RunSlots(() => 10, () => true, 60_000);
    const turn = slots.take();
    const first = turn.whileWaiting(async () => undefined);
    const other = slots.take();
    await waitFor(() => slots.full);
    let answer = (): void => undefined;
    const second = turn.whileWaiting(() => new Promise<void>((resolve) => (answer = resolve)));
    answer();
    // Both are on their way back before the other is done.
    await new Promise((resolve) => setImmediate(resolve));
    other.release();
    await Promise.all([first, second]);
    expect(slots.running).toBe(1);
    turn.release();
    expect(slots.full).toBe(false);
  });
});
