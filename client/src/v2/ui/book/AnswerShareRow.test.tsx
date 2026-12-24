import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AnswerShareRow, shareLead, type ShareTarget } from './AnswerShareRow';
import { LibraryAnswerCard } from './LibraryAnswerCard';
import type { CardAnswer } from './useLibraryAnswer';

const KEY = 'v1:isbn:9788173711466';
const FOUND_LINK = 'https://mybookshelf.cloud/select/anna-centenary-library?book=v1%3Aisbn%3A9788173711466&utm_source=';
const target = (log: string[]): ShareTarget => ({
  title: 'Wings of Fire', bookKey: KEY, libraryName: 'Anna Centenary Library', country: 'IN', selectionPath: '/select/anna-centenary-library',
  onShared: (method, outcome) => log.push(`event ${method} ${outcome}`),
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // jsdom has no share sheet or clipboard of its own.
  delete (navigator as { share?: unknown }).share;
  delete (navigator as { clipboard?: unknown }).clipboard;
});

function withShareSheet(share: (data: ShareData) => Promise<void>) {
  Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
}
function withClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
}

describe('sharing an answer', () => {
  it('opens the phone’s share sheet with the book, the message and the tagged link, and counts it once shared', async () => {
    const log: string[] = [];
    const shared: ShareData[] = [];
    withShareSheet(data => { shared.push(data); log.push('sheet'); return Promise.resolve(); });
    render(<AnswerShareRow target={target(log)} outcome="found" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(log).toEqual(['sheet', 'event share_sheet found']));
    expect(shared).toEqual([{ title: 'Wings of Fire', text: '📚 “Wings of Fire” is in the Anna Centenary Library catalogue. Anyone want to read it too? Check it here:',
      url: FOUND_LINK + 'share_sheet&utm_medium=share&utm_campaign=answer_share&utm_content=found' }]);
  });

  it('counts nothing when the share sheet is closed, and says so only for a real failure', async () => {
    const log: string[] = [];
    withShareSheet(() => Promise.reject(new DOMException('closed', 'AbortError')));
    render(<AnswerShareRow target={target(log)} outcome="not_found" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await act(async () => { await Promise.resolve(); });
    expect(log).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent('');
    withShareSheet(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Couldn’t open sharing here. Copy the link instead.');
    expect(log).toEqual([]);
  });

  it('without a share sheet, opens WhatsApp with the message after the event, from a button and never a wa.me link', () => {
    const log: string[] = [];
    const open = vi.fn((url: string) => { log.push('open ' + url); return null; });
    vi.stubGlobal('open', open);
    const { container } = render(<AnswerShareRow target={target(log)} outcome="found" />);
    expect(container.querySelector('a')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Share on WhatsApp' }));
    expect(log[0]).toBe('event whatsapp found');
    expect(open).toHaveBeenCalledTimes(1);
    const [href, name, features] = open.mock.calls[0] as unknown as [string, string, string];
    expect([name, features]).toEqual(['_blank', 'noopener,noreferrer']);
    expect(href.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(href.slice('https://wa.me/?text='.length))).toBe('📚 “Wings of Fire” is in the Anna Centenary Library catalogue. Anyone want to read it too? Check it here: '
      + FOUND_LINK + 'whatsapp&utm_medium=share&utm_campaign=answer_share&utm_content=found');
  });

  it('a not-found answer shares the book alone, in honest words', () => {
    const log: string[] = [];
    const open = vi.fn((_url: string) => null);
    vi.stubGlobal('open', open);
    render(<AnswerShareRow target={target(log)} outcome="not_found" />);
    expect(screen.getByText('A friend’s library might have it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Share on WhatsApp' }));
    const text = decodeURIComponent(String(open.mock.calls[0][0]).slice('https://wa.me/?text='.length));
    expect(text).toBe('📚 “Wings of Fire” wasn’t found in the Anna Centenary Library catalogue. Does your library have it? Check here: '
      + 'https://mybookshelf.cloud/app/books/v1%3Aisbn%3A9788173711466?utm_source=whatsapp&utm_medium=share&utm_campaign=answer_share&utm_content=not_found');
    expect(log).toEqual(['event whatsapp not_found']);
  });

  it('copies the tagged link and says so to screen readers', async () => {
    const log: string[] = [];
    const copied: string[] = [];
    withClipboard(text => { copied.push(text); return Promise.resolve(); });
    render(<AnswerShareRow target={target(log)} outcome="found" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Link copied');
    expect(copied).toEqual([FOUND_LINK + 'copy_link&utm_medium=share&utm_campaign=answer_share&utm_content=found']);
    expect(log).toEqual(['event copy_link found']);
  });

  it('says when the link could not be copied, and counts nothing', async () => {
    const log: string[] = [];
    withClipboard(() => Promise.reject(new Error('denied')));
    render(<AnswerShareRow target={target(log)} outcome="found" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Couldn’t copy the link.');
    expect(log).toEqual([]);
  });

  it('offers no Copy link where the browser cannot copy', () => {
    render(<AnswerShareRow target={target([])} outcome="found" />);
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
  });

  it('sits under a found or not-found answer only, never under “couldn’t check”', () => {
    const answers: CardAnswer[] = ['found', 'not_found', 'checking', 'unknown', 'unconfirmed', 'unsupported'];
    for (const answer of answers) {
      render(<LibraryAnswerCard model={{ kind: 'library', answer, name: 'Anna Centenary Library', catalogUrl: 'https://catalog.example.test/' }} onFindLibrary={() => {}} share={target([])} />);
      const row = screen.queryByRole('group', { name: 'Share this answer' });
      if (answer === 'found' || answer === 'not_found') {
        expect(row).toBeInTheDocument();
        expect(row).toHaveTextContent(shareLead(answer));
      } else expect(row).not.toBeInTheDocument();
      expect(document.querySelector('a[href*="wa.me"]')).toBeNull();
      cleanup();
    }
    // Without a share target, no row.
    render(<LibraryAnswerCard model={{ kind: 'library', answer: 'found', name: 'Anna Centenary Library' }} onFindLibrary={() => {}} />);
    expect(screen.queryByRole('group', { name: 'Share this answer' })).not.toBeInTheDocument();
  });
});
