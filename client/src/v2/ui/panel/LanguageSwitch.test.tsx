// @vitest-environment-options {"url":"https://mybookshelf.cloud/"}
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LANGUAGE_STORAGE_KEY, resetLanguageForTests, setCatalogForTests } from '../../i18n';
import { ta } from '../../i18n/ta';
import { hi } from '../../i18n/hi';
import { promptWords } from '../book/AnswerAccountPrompt';
import { LibraryAnswerCard } from '../book/LibraryAnswerCard';
import { LanguageRow, LanguageSection } from './LanguageSwitch';

type Gtag = (...command: unknown[]) => void;
let sent: unknown[][] = [];

beforeEach(() => {
  localStorage.clear();
  resetLanguageForTests(true);
  sent = [];
  (window as unknown as { gtag: Gtag }).gtag = (...command) => { sent.push(command); };
});
afterEach(() => {
  cleanup();
  resetLanguageForTests(false);
  document.documentElement.lang = 'en';
  delete (window as unknown as { gtag?: Gtag }).gtag;
});

describe('language switcher', () => {
  it('names each language in its own script and marks the current one', () => {
    render(<LanguageRow />);
    const group = screen.getByRole('group', { name: 'Language' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual(['English', 'தமிழ்', 'हिन्दी', 'తెలుగు', 'বাংলা', 'मराठी']);
    expect(buttons.map(button => button.getAttribute('lang'))).toEqual(['en', 'ta', 'hi', 'te', 'bn', 'mr']);
    expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false']);
    expect(screen.getByText('Find books at your library, in your language.')).toBeInTheDocument();
  });

  it('a tap changes the words, the page’s lang and the stored choice, and is counted once', async () => {
    render(<LanguageRow />);
    fireEvent.click(screen.getByRole('button', { name: 'தமிழ்' }));
    await waitFor(() => expect(document.documentElement.lang).toBe('ta'));
    expect(screen.getByText(ta.language.valueLine)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'தமிழ்' })).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ta');
    // Pressing the current language again changes nothing and sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'தமிழ்' }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent).toEqual([['event', 'language_change', { language: 'ta', previous_language: 'en', method: 'switcher', ui_language: 'ta' }]]);
  });

  it('draws nothing while English is the only language offered', () => {
    resetLanguageForTests(false, {
      ta: { approved: false },
      hi: { approved: false },
      te: { approved: false },
      bn: { approved: false },
      mr: { approved: false },
    });
    const { container } = render(<><LanguageRow /><LanguageSection /></>);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('library answer card in Tamil', () => {
  it('says “couldn’t check” and why, without saying the book is not there', () => {
    setCatalogForTests('ta', ta);
    render(<LibraryAnswerCard model={{ kind: 'library', answer: 'unknown', reason: 'timeout', name: 'Anna Centenary Library', catalogUrl: 'https://catalog.example.test/', retry: () => {} }} onFindLibrary={() => {}} />);
    const card = screen.getByRole('group');
    expect(within(card).getByRole('heading')).toHaveTextContent(ta.answer.couldntCheck);
    expect(within(card).getByText(ta.answer.reasonTimeout + ta.answer.notMissing)).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: ta.common.tryAgain })).toBeInTheDocument();
    // The library's name stays as the library writes it.
    expect(within(card).getByText('Anna Centenary Library')).toBeInTheDocument();
  });
});

describe('the answer invite in Tamil and Hindi', () => {
  it('opens with free and optional, and keeps the action for a saved book', () => {
    expect(promptWords('found', false, ta)).toEqual({ heading: ta.answerInvite.foundHeading, body: ta.answerInvite.foundBody, action: ta.answerInvite.save });
    expect(promptWords('not_found', true, hi).action).toBe(hi.answerInvite.create);
    for (const body of [ta.answerInvite.foundBody, ta.answerInvite.notFoundBody]) expect(body.split(/[.:]/)[0]).toMatch(/இலவசம்.*கட்டாயமில்லை/);
    for (const body of [hi.answerInvite.foundBody, hi.answerInvite.notFoundBody]) expect(body.split('।')[0]).toMatch(/मुफ़्त.*ज़रूरी नहीं/);
  });
});
