import { useCallback, useEffect, useState } from 'react';
import type { ComparisonView } from '@beluga/shared/capability-compare.js';
import { useApi } from './beluga.js';

/** While it compares or the search files download; else now and then, as your agents work on. */
const SOON_MS = 1_000;
const REFRESH_MS = 30_000;

export interface GotComparison {
  readonly view: ComparisonView | undefined;
  readonly failed: boolean;
  readonly load: () => void;
}

/** How well a search would have found what your agents used, kept up to date while it's open. */
export function useComparison(): GotComparison {
  const api = useApi();
  const [got, setGot] = useState<{ readonly view?: ComparisonView; readonly failed: boolean }>({ failed: false });
  const load = useCallback(() => {
    api.capabilities
      .comparison()
      .then((view) => setGot({ view: view as ComparisonView, failed: false }))
      .catch(() => setGot((prev) => ({ ...prev, failed: !prev.view })));
  }, [api]);
  useEffect(() => load(), [load]);
  useEffect(() => {
    const soon = got.view?.busy || got.view?.meaning.state === 'preparing';
    const t = setTimeout(load, soon ? SOON_MS : REFRESH_MS);
    return () => clearTimeout(t);
  }, [got, load]);
  return { view: got.view, failed: got.failed, load };
}
