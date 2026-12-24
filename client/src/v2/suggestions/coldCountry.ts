import { useEffect, useState } from 'react';
import { publicApi } from '../api';

// Visit-only cache for the one-shot country hint from /api/v2/suggestions/seed.
// Never stored in localStorage/sessionStorage (AGENTS.md: location is used once, never stored).
let memo: string | null | undefined;

export function forgetColdCountry(): void {
  memo = undefined;
}

/**
 * Returns 'US', 'IN', or null from Vercel's edge country header when the reader
 * has not chosen a library yet. Starts as null so first paint is never delayed.
 */
export function useColdOpenCountry(active: boolean): string | null {
  const [country, setCountry] = useState<string | null>(() => (memo === undefined ? null : memo));
  useEffect(() => {
    if (!active || memo !== undefined) return;
    const controller = new AbortController();
    publicApi.suggestionSeed(controller.signal)
      .then(next => {
        if (controller.signal.aborted) return;
        memo = next;
        setCountry(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) memo = null;
      });
    return () => controller.abort();
  }, [active]);
  return country;
}
