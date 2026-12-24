import { describe, expect, it, vi } from 'vitest';
import { openedFrom, outcomeOf, trackEvent } from './googleTag';

describe('key events for the Google tag', () => {
  it('goes to the tag on mybookshelf.cloud, and nowhere without it or under automation/other hosts', () => {
    const gtag = vi.fn();
    vi.stubGlobal('window', { gtag, location: { hostname: 'mybookshelf.cloud' } });
    vi.stubGlobal('navigator', { webdriver: false });
    trackEvent('barcode_scan', { step: 'opened' });
    // Every event says which language the app was shown in.
    expect(gtag.mock.calls).toEqual([['event', 'barcode_scan', { step: 'opened', ui_language: 'en' }]]);

    // Automated browsers (Playwright/headless crawlers) and non-production hostnames never send key events.
    gtag.mockClear();
    vi.stubGlobal('navigator', { webdriver: true });
    trackEvent('book_search', { outcome: 'results' });
    vi.stubGlobal('navigator', { webdriver: false });
    for (const hostname of ['127.0.0.1', 'localhost', 'mybookshelf-abc.vercel.app']) {
      vi.stubGlobal('window', { gtag, location: { hostname } });
      trackEvent('book_search', { outcome: 'results' });
    }
    expect(gtag).not.toHaveBeenCalled();

    vi.stubGlobal('window', {});
    expect(() => trackEvent('problem_report')).not.toThrow();
    vi.unstubAllGlobals();
  });
  it('how a book page was opened', () => {
    for (const [navigation, source] of [
      [null, 'link'], [{ from: 'shelf', source: 'direct' }, 'shelf'], [{ from: 'shelf', source: 'direct', suggested: true }, 'suggestion'], [{ from: 'shelf', source: 'direct', viewed: true }, 'viewed'],
      [{ from: 'search', source: 'search' }, 'search'], [{ from: 'shelf', source: 'isbn' }, 'search'], [{ from: 'shelf', source: 'search' }, 'search'], [{ from: 'shelf', source: 'camera' }, 'scan'], [{ overlay: 'library' }, 'other'],
    ] as Array<[any, string]>) expect(openedFrom(navigation)).toBe(source);
  });
  it('a library’s answer: anything but found and not found is "unknown"', () => {
    expect(['found', 'not_found', 'unconfirmed', 'unknown'].map(outcomeOf)).toEqual(['found', 'not_found', 'unknown', 'unknown']);
  });
});
