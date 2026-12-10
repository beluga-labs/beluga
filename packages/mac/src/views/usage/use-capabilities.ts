import { useCallback, useEffect, useRef, useState } from 'react';
import type { CapabilityReport, ReportDays } from '@beluga/shared/capabilities.js';
import { useApi } from '../../lib/beluga.js';
import { useClock } from '../../lib/window-active.js';

/** While past conversations are read or your agents answer: asked again this soon. */
const SOON_MS = 1_500;
const REFRESH_MS = 60_000;

export interface GotReport {
  readonly report: CapabilityReport | undefined;
  readonly failed: boolean;
  /** Ask your agents again what they have (one was just turned off). */
  readonly again: () => void;
}

/** The daemon's report for a period: asked when the tab opens, each minute, and often while it's still filling. */
export function useCapabilities(days: ReportDays): GotReport {
  const api = useApi();
  const [got, setGot] = useState<{ readonly report?: CapabilityReport; readonly failed: boolean }>({ failed: false });
  /** The last period asked for: an answer about another one comes too late. */
  const asked = useRef(days);
  const load = useCallback(
    (fresh = false) => {
      asked.current = days;
      api.capabilities
        .report({ days, ...(fresh ? { fresh } : {}) })
        .then((r) => {
          if (asked.current === days) setGot({ report: r as CapabilityReport, failed: false });
        })
        .catch(() => setGot((prev) => ({ ...prev, failed: !prev.report })));
    },
    [api, days],
  );
  const tick = useClock(true, REFRESH_MS);
  useEffect(() => load(), [load, tick]);
  const { report, failed } = got;
  useEffect(() => {
    if (!report?.importing && !report?.checking) return;
    const t = setTimeout(load, SOON_MS);
    return () => clearTimeout(t);
  }, [report, load]);
  return { report, failed, again: useCallback(() => load(true), [load]) };
}
