import { describe, expect, it } from 'vitest';
import {
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeDraft,
  fakeRecipient,
} from '../../adapters/fakes/fake-records.ts';
import {
  eraseIfDeleted,
  restoreCampaign,
  restoredStatus,
  restoreRecipient,
} from './restore-campaign.ts';

it.each([
  ['draft', 'draft'],
  ['preparing', 'cancelled'],
  ['running', 'cancelled'],
  ['paused', 'cancelled'],
  ['cancelled', 'cancelled'],
  ['finished', 'finished'],
  ['something new', 'cancelled'],
])('EC-035 AC-4: a campaign that was "%s" becomes "%s"', (before, after) => {
  expect(restoredStatus(before)).toBe(after);
  expect(restoreCampaign(fakeCampaign('May', before), [])['status']).toBe(after);
});

describe('EC-035: a recipient', () => {
  const result = (status: string, campaign: string, reason?: string) =>
    restoreRecipient({ email: 'a', status, ...(reason && { reason }) }, campaign);
  const uncertain = { email: 'a', status: 'uncertain', reason: 'run-stopped' };

  it.each(['preparing', 'running', 'paused', 'cancelled'])(
    'can never be sent to again when the campaign was "%s"',
    (campaign) => {
      expect(result('waiting', campaign)).toEqual({ email: 'a', status: 'cancelled' });
      expect(result('cancelled', campaign)).toEqual({ email: 'a', status: 'cancelled' });
      // Nobody knows whether Gmail got it.
      expect(result('sending', campaign)).toEqual(uncertain);
    },
  );

  it.each(['waiting', 'sending', 'cancelled'])(
    'has a result in a finished campaign, also when she was "%s"',
    (status) => {
      expect(result(status, 'finished')).toEqual(uncertain);
    },
  );

  it.each(['sent', 'failed', 'uncertain', 'skipped'])('keeps the result "%s"', (status) => {
    for (const campaign of ['running', 'finished']) {
      expect(result(status, campaign, 'x')).toEqual({ email: 'a', status, reason: 'x' });
    }
  });
});

it('EC-046 AC-2: only the name and address of a deleted customer go, known by her link code', () => {
  const change = { neutralGreeting: true, reason: 'refused-by-gmail' };
  const ana = fakeRecipient('ana', 'failed', change);
  const nobody = { email: '', firstName: '', lastName: '', isErased: true };
  expect(eraseIfDeleted(ana, new Set([fakeCode('ana')]))).toStrictEqual({ ...ana, ...nobody });
  expect(eraseIfDeleted(ana, new Set([fakeCode('bea')]))).toBe(ana);
});

describe('EC-035: a campaign', () => {
  const people = (...all: string[]) => all.map((status) => ({ status }));

  it('counts its recipients, because the saved numbers can be older', () => {
    const saved = fakeCampaign('May', 'running', { counts: fakeCounts(9, { sent: 1 }) });
    const recipients = people(
      ...['sent', 'sent', 'sent', 'failed', 'uncertain', 'uncertain'],
      ...['skipped', 'skipped', 'skipped', 'skipped', 'cancelled'],
    );
    expect(restoreCampaign(saved, recipients)).toEqual({
      ...saved,
      status: 'cancelled',
      counts: { total: 11, sent: 3, failed: 1, uncertain: 2, skipped: 4 },
    });
  });

  it('keeps the saved numbers when its recipients are not in the backup', () => {
    const counts = fakeCounts(9, { sent: 8, skipped: 1 });
    const saved = fakeCampaign('May', 'finished', { counts, finishedAt: new Date(5) });
    expect(restoreCampaign(saved, [])).toEqual(saved);
  });

  it('has no numbers yet when it was "preparing"', () => {
    const draft = { ...fakeDraft('May'), attemptId: 'a' };
    const saved = { ...draft, status: 'preparing', progressAt: new Date(5) };
    const after = { ...draft, status: 'cancelled' };
    expect(restoreCampaign(saved, [])).toStrictEqual({ ...after, counts: fakeCounts(0) });
    expect(restoreCampaign(saved, people('cancelled'))).toStrictEqual({
      ...{ ...after, counts: fakeCounts(1) },
    });
  });

  it('forgets a problem with sending, because nothing is sent any more', () => {
    const saved = fakeCampaign('May', 'cancelled');
    expect(restoreCampaign({ ...saved, problem: 'damaged-pictures' }, [])).toStrictEqual(saved);
  });

  it('a draft stays as it is', () => {
    const draft = fakeDraft('May');
    expect(restoreCampaign(draft, [])).toStrictEqual(draft);
  });
});
