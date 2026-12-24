import { describe, expect, it } from 'vitest';
import { promptWords, shouldPromptAccount } from './AnswerAccountPrompt';

describe('the invite under a library answer', () => {
  const base = { guest: true, answer: 'found', emailAccounts: true, dismissed: false };
  it('shows for a guest under a found or not-found answer when accounts exist', () => {
    expect(shouldPromptAccount(base)).toBe(true);
    expect(shouldPromptAccount({ ...base, answer: 'not_found' })).toBe(true);
  });
  it('never shows while checking, when the check could not answer, signed in, turned down or without accounts', () => {
    for (const answer of [null, 'checking', 'unknown', 'unconfirmed', 'unsupported']) expect(shouldPromptAccount({ ...base, answer })).toBe(false);
    expect(shouldPromptAccount({ ...base, guest: false })).toBe(false);
    expect(shouldPromptAccount({ ...base, dismissed: true })).toBe(false);
    expect(shouldPromptAccount({ ...base, emailAccounts: null })).toBe(false);
    expect(shouldPromptAccount({ ...base, emailAccounts: false })).toBe(false);
  });
  it('promises only what an account does today', () => {
    for (const answer of ['found', 'not_found'] as const) {
      const words = promptWords(answer, false);
      expect(words.body).toMatch(/any phone or computer/);
      expect(words.body).not.toMatch(/notif|alert|email you|tell you when/i);
      expect(words.action).toBe('Save it with a free account');
      expect(promptWords(answer, true).action).toBe('Create a free account');
    }
  });
});
