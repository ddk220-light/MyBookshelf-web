import { describe, expect, it } from 'vitest';
import { selectionTarget } from './ui/library/SelectLibraryLink';
import { shareCampaign, shareLink, shareMessage, shareText, whatsappHref } from './share';

const KEY = 'v1:isbn:9788173711466';
const PATH = '/select/anna-centenary-library';
const tags = (method: string, outcome: string) => `utm_source=${method}&utm_medium=share&utm_campaign=answer_share&utm_content=${outcome}`;

describe('sharing a library’s answer', () => {
  it('tags each way of sharing, and says which answer was shared', () => {
    for (const method of ['whatsapp', 'share_sheet', 'copy_link'] as const)
      for (const outcome of ['found', 'not_found'] as const)
        expect(shareCampaign(method, outcome)).toEqual({ utm_source: method, utm_medium: 'share', utm_campaign: 'answer_share', utm_content: outcome });
  });

  it('a found answer links the same book at the same library, with only the book key and the campaign values', () => {
    const link = shareLink({ selectionPath: PATH, bookKey: KEY, method: 'whatsapp', outcome: 'found' });
    expect(link).toBe('https://mybookshelf.cloud/select/anna-centenary-library?book=v1%3Aisbn%3A9788173711466&' + tags('whatsapp', 'found'));
    const url = new URL(link);
    expect([...url.searchParams.keys()]).toEqual(['book', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content']);
    expect(url.searchParams.get('book')).toBe(KEY);
  });

  it('a not-found answer links the book alone, so a friend checks the library they use', () => {
    const link = shareLink({ selectionPath: PATH, bookKey: KEY, method: 'share_sheet', outcome: 'not_found' });
    expect(link).toBe('https://mybookshelf.cloud/app/books/v1%3Aisbn%3A9788173711466?' + tags('share_sheet', 'not_found'));
    expect(shareLink({ bookKey: KEY, method: 'copy_link', outcome: 'not_found' })).toBe('https://mybookshelf.cloud/app/books/v1%3Aisbn%3A9788173711466?' + tags('copy_link', 'not_found'));
  });

  it('opens the book in the app, keeping the four campaign values and nothing else', () => {
    const link = new URL(shareLink({ selectionPath: PATH, bookKey: KEY, method: 'copy_link', outcome: 'found' }) + '&q=wings');
    expect(selectionTarget(link.search, null)).toBe('/app/books/' + encodeURIComponent(KEY) + '?' + tags('copy_link', 'found'));
    // Odd campaign values are dropped; the book still opens.
    expect(selectionTarget('?book=' + encodeURIComponent(KEY) + '&utm_source=' + encodeURIComponent('<script>'), null)).toBe('/app/books/' + encodeURIComponent(KEY));
  });

  it('says the book is in the catalogue, warmly and briefly, and claims nothing more', () => {
    const link = shareLink({ selectionPath: PATH, bookKey: KEY, method: 'whatsapp', outcome: 'found' });
    const text = shareText('Wings of Fire', 'Anna Centenary Library', link, 'found', 'IN');
    expect(text).toBe('📚 “Wings of Fire” is in the Anna Centenary Library catalogue. Anyone want to read it too? Check it here: ' + link);
    expect(text.slice(0, text.indexOf(link)).length).toBeLessThan(110);
    expect(text).not.toMatch(/available|cop(y|ies)|due|shelf number/i);
    expect(shareText('Beloved', 'The Example Public Library', link, 'found', 'US')).toContain('in the Example Public Library catalog.');
  });

  it('says a book wasn’t found in the catalogue, never that the library doesn’t have it', () => {
    const message = shareMessage('Wings of Fire', 'Anna Centenary Library', 'not_found', 'IN');
    expect(message).toBe('📚 “Wings of Fire” wasn’t found in the Anna Centenary Library catalogue. Does your library have it? Check here:');
    expect(message).not.toMatch(/isn[’']t in|not in|doesn[’']t have|missing|available/i);
    expect(message.length).toBeLessThan(120);
    expect(shareMessage('Beloved', 'The Example Public Library', 'not_found', 'US')).toContain('wasn’t found in the Example Public Library catalog.');
  });

  it('opens WhatsApp with the message', () => {
    const href = whatsappHref('📚 “Wings of Fire” & more');
    expect(href.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(href.slice('https://wa.me/?text='.length))).toBe('📚 “Wings of Fire” & more');
  });
});
