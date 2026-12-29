import { describe, expect, it } from 'vitest';
import { newCounts } from '../campaigns/counts.ts';
import { readCampaign, readRecipient } from './job-campaign.ts';

const HELD = { path: 'campaigns/one', updateTime: '2026-01-05T09:00:00.123456Z' };
const FALLBACKS = { firstName: 'there', lastName: '', fullName: 'there' };
const TEMPLATE = {
  subject: 'Hello',
  heading: '',
  text: 'Hi',
  buttonLabel: '',
  buttonUrl: '',
  fallbacks: FALLBACKS,
};
const DETAILS = { name: 'Shop', address: '1 Main Street', email: '', phone: '555-0100' };
const confirmedAt = new Date('2026-01-05T09:00:00.000Z');
const CAMPAIGN = {
  status: 'running',
  template: TEMPLATE,
  details: DETAILS,
  counts: { ...newCounts(3), sent: 2 },
  confirmedAt,
  pictureCount: 0,
};
const read = (data: Record<string, unknown>) => readCampaign({ ...HELD, data });
const without = (data: object, name: string) =>
  Object.fromEntries(Object.entries(data).filter(([key]) => key !== name));

describe('EC-027: readCampaign', () => {
  it('reads what the job needs', () => {
    expect(read({ ...CAMPAIGN, name: 'Spring' })).toEqual({
      ...HELD,
      ...CAMPAIGN,
      problem: null,
    });
  });

  it('EC-044: reads how many pictures there are, and the problem of an earlier run', () => {
    const saved = { pictureCount: 3, problem: 'damaged-pictures' };
    expect(read({ ...CAMPAIGN, ...saved })).toEqual({ ...HELD, ...CAMPAIGN, ...saved });
  });

  it.each<[string, Record<string, unknown>]>([
    ['nothing at all', {}],
    // The job finds campaigns by their status, so that is never missing.
    ...Object.keys(without(CAMPAIGN, 'status')).map((name): [string, Record<string, unknown>] => [
      `no ${name}`,
      without(CAMPAIGN, name),
    ]),
    ...Object.keys(TEMPLATE).map((name): [string, Record<string, unknown>] => [
      `no ${name} in the template`,
      { ...CAMPAIGN, template: without(TEMPLATE, name) },
    ]),
    ...Object.keys(FALLBACKS).map((name): [string, Record<string, unknown>] => [
      `no fallback for ${name}`,
      { ...CAMPAIGN, template: { ...TEMPLATE, fallbacks: without(FALLBACKS, name) } },
    ]),
    ...Object.keys(DETAILS).map((name): [string, Record<string, unknown>] => [
      `no ${name} in the details`,
      { ...CAMPAIGN, details: without(DETAILS, name) },
    ]),
    ...Object.keys(CAMPAIGN.counts).map((name): [string, Record<string, unknown>] => [
      `no ${name} in the counts`,
      { ...CAMPAIGN, counts: without(CAMPAIGN.counts, name) },
    ]),
    ['a template that is a text', { ...CAMPAIGN, template: 'Hello' }],
    ['a date that is a text', { ...CAMPAIGN, confirmedAt: '2026-01-05' }],
    ['a count that is a text', { ...CAMPAIGN, counts: { ...CAMPAIGN.counts, sent: '2' } }],
    ['nobody who is waiting', { ...CAMPAIGN, counts: { ...CAMPAIGN.counts, sent: 3 } }],
    ['too many results', { ...CAMPAIGN, counts: { ...CAMPAIGN.counts, sent: 4 } }],
    ['a number of pictures that is a text', { ...CAMPAIGN, pictureCount: '1' }],
    ['half a picture', { ...CAMPAIGN, pictureCount: 0.5 }],
    ['fewer than 0 pictures', { ...CAMPAIGN, pictureCount: -1 }],
    ['more than 3 pictures', { ...CAMPAIGN, pictureCount: 4 }],
  ])('refuses a campaign with %s', (_name, data) => {
    expect(() => read(data)).toThrow(expect.objectContaining({ problem: 'damaged-campaign' }));
  });
});

describe('EC-027: readRecipient', () => {
  const ANA = {
    email: 'ana@example.com',
    firstName: 'Ana',
    lastName: '',
    linkCode: 'code1',
    neutralGreeting: true,
    attempts: 2,
  };
  const person = (data: Record<string, unknown>) => readRecipient({ ...HELD, data });

  it('reads the customer and the attempts', () => {
    expect(person(ANA)).toEqual({ customer: ANA, attempts: 2 });
  });

  it.each(['email', 'firstName', 'lastName', 'linkCode', 'attempts'])(
    'finds a missing or strange %s',
    (name) => {
      expect(person(without(ANA, name))).toBeUndefined();
      expect(person({ ...ANA, [name]: 0.5 })).toBeUndefined();
    },
  );
});
