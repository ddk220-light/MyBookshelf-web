export const DEFAULT_ACCOUNT_TIMEOUT_MS = 15_000;

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function publicCredentials(): RequestCredentials {
  return import.meta.env.VITE_DEPLOYMENT_ENV === 'preview' ? 'same-origin' : 'omit';
}

/**
 * Combines an optional caller AbortSignal with an optional timeout budget.
 * Falls back gracefully in test/older browser environments without AbortSignal.any/timeout.
 */
export function composeSignal(signal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
  const timeoutSignal = timeoutMs && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  if (signal && timeoutSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSignal]);
  }
  return signal ?? timeoutSignal;
}

export async function readJson<T>(response: Response, fallback: T): Promise<T> {
  try {
    return await response.json() as T;
  } catch {
    return fallback;
  }
}
