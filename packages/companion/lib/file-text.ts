import { useEffect, useState } from 'react';
import { useComputerWords, useFile, useLink, useOutput } from './hooks';
import { calls } from './link/calls';
import type { FilePageView, OutputView, Topic } from './link/protocol';
import { store } from './store';

/** A file's text on the phone, a piece at a time, wherever it comes from. */
export interface FileText {
  readonly text: string | undefined;
  readonly size: number | undefined;
  readonly got: number;
  readonly loading: boolean;
  readonly error?: string;
  /** There is more: `load` gets the next piece. */
  readonly more: boolean;
  readonly load: () => void;
  /** A worktree's file as an output, once read (1.100): what Save saves, and whether it's text at all. */
  readonly file?: OutputView;
  readonly binary?: boolean;
}

/** An output's text, by its ref. A log still being written grows with the view, no polling. */
export function useOutputText(ref: string | undefined): FileText {
  const file = useFile(ref, 'text');
  const size = useOutput(ref)?.size ?? file?.size;
  const got = file?.got ?? 0;
  return { text: file?.text, size, got, loading: !file || file.status === 'loading', ...(file?.status === 'error' ? { error: file.error ?? 'Couldn’t get it.' } : {}), more: (size ?? 0) > got, load: () => void (ref && store.fetch(ref, 'text', true)) };
}

/** A worktree's file (BLG-42), by its path: read through the computer's file gate, in pages of 512 KB. */
export function useWorktreeText(topic: string | undefined, path: string | undefined): FileText {
  const w = useComputerWords();
  const linked = useLink().phase;
  const [page, setPage] = useState<FilePageView>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const load = (off = 0) => {
    if (!topic || !path) return;
    setLoading(true);
    if (!off) setError(undefined);
    store.call<FilePageView>(calls.filesRead(topic as Topic, path, off), { queue: false }).then(
      (p) => {
        setLoading(false);
        if (p) setPage((was) => (off && was ? { ...was, ...p, text: was.text + p.text } : p));
      },
      (e: Error) => {
        setLoading(false);
        if (!off) setError(e.message);
        else store.toast({ text: e.message, tone: 'error' });
      },
    );
  };
  // Read once the link is open (a cold start dials first); the computer away says so.
  useEffect(() => {
    if (linked === 'open' && !page) load();
    else if (linked === 'asleep' && !page) setError(`${w.Your} is away. The file comes back when it answers.`);
  }, [topic, path, linked]);
  return { text: page?.binary ? undefined : page?.text, size: page?.size, got: page?.next ?? 0, loading, ...(error ? { error } : {}), more: Boolean(page && !page.eof), load: () => void (!loading && page && load(page.next)), ...(page?.file ? { file: page.file } : {}), ...(page?.binary ? { binary: true } : {}) };
}
